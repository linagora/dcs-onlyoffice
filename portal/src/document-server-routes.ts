import { readFile } from 'node:fs/promises';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { BindingSignatures } from './binding-signature.ts';
import { withoutSignature } from './binding.ts';
import type { PortalConfig } from './config.ts';
import { type FileLabels, fileLabelsOf } from './document-labels.ts';
import type { DocumentQueues } from './document-queues.ts';
import { DOCUMENT_FORMATS, findDocument, type SaveKind, saveDocumentContent, type StoredDocument } from './documents.ts';
import type { EditingSessions } from './editing-sessions.ts';
import { INTERNAL_DOCUMENTS_PATH, internalDocumentUrl } from './editor-config.ts';
import type { LabelJournal } from './label-journal.ts';
import {
  CALLBACK_FAILED,
  CALLBACK_RECEIVED,
  CALLBACK_STATUS,
  type CallbackPayload,
  readVerifiedCallback,
  readVerifiedDownloadUrl,
  toInternalUrl,
} from './onlyoffice.ts';
import type { Releases } from './releases.ts';

interface DocumentParams {
  id: string;
}

// What a save needs besides the file: the policy service's signature of its
// binding, the journal that records the labels it lowers, the editing
// sessions that follow it, the releases it ends, and the documents' queues,
// which releases share.
export interface SaveServices {
  signatures: BindingSignatures;
  labelJournal: LabelJournal;
  editingSessions: EditingSessions;
  releases: Releases;
  queues: DocumentQueues;
}

// Routes the Document Server calls to load and save documents.
export function registerDocumentServerRoutes(app: FastifyInstance, config: PortalConfig, services: SaveServices): FastifyInstance {
  const preHandler = onlyFromDocumentServer(config.portalInternalUrl);
  // Only a Document Server download token for this very document's URL.
  app.get<{ Params: DocumentParams }>(`${INTERNAL_DOCUMENTS_PATH}/:id/content`, { preHandler }, async (request, reply) => {
    const url = await readVerifiedDownloadUrl(request.headers.authorization, config.onlyofficeJwtSecret);
    if (url !== internalDocumentUrl(config, request.params.id, 'content')) {
      request.log.warn({ documentId: request.params.id }, 'Rejected a document download without a Document Server token for it');
      return reply.code(401).send({ error: 'No Document Server token for this document' });
    }
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      return reply.code(404).send({ error: 'Document not found' });
    }
    const content = await readFile(document.filePath);
    services.signatures.checkAside(content, document, 'document-server', null);
    return reply.type(DOCUMENT_FORMATS[document.format].contentType).send(content);
  });

  app.post<{ Params: DocumentParams }>(`${INTERNAL_DOCUMENTS_PATH}/:id/callback`, { preHandler }, async (request, reply) => {
    const callback = await readVerifiedCallback(
      request.body,
      request.headers.authorization,
      config.onlyofficeJwtSecret,
    );
    if (callback === null) {
      request.log.warn({ documentId: request.params.id }, 'Rejected an unsigned or invalid callback');
      return reply.code(401).send(CALLBACK_FAILED);
    }
    if (callback.joined.length > 0) {
      admitInBackground(config, services.editingSessions, request.log, request.params.id, callback);
    }
    // The Document Server may call back for a document while an earlier
    // callback is still downloading or writing it. Each document's callbacks
    // run one at a time, in arrival order, in the document's queue, so that an
    // older snapshot never replaces a newer one and a callback from an ended
    // session meets the new key.
    const saved = await services.queues.run(request.params.id, async () => storeCallbackFile(config, services, request.log, request.params.id, callback));
    if (saved === 'failed') {
      request.log.error({ documentId: request.params.id, status: callback.status }, 'Saving the document failed');
      return reply.send(CALLBACK_FAILED);
    }
    return reply.send(CALLBACK_RECEIVED);
  });

  return app;
}

// The Document Server calls these routes by the portal's internal address,
// with no proxy in between. Any other request is answered as an unknown
// route, so that a reverse proxy that passes on the public host or adds
// forwarding headers does not expose them, even without a rule for these
// paths. The headers do not identify the caller: a client at the published
// port, or a proxy that names the internal address and adds no forwarding
// header, gets through, and the Document Server's token is then what the
// routes check. The check runs once the body is parsed, as an unknown route
// parses it, so that a malformed body gets the same answer, and replies
// without calling its callback, which keeps the route's handler from running.
function onlyFromDocumentServer(portalInternalUrl: string): preHandlerHookHandler {
  const internalHost = new URL(portalInternalUrl).host;
  return (request, reply, done) => {
    if (request.headers.host?.toLowerCase() !== internalHost || isForwarded(request)) {
      reply.callNotFound();
      return;
    }
    done();
  };
}

// Whether a proxy forwarded the request: it then carries Forwarded or an
// X-Forwarded header.
function isForwarded(request: FastifyRequest): boolean {
  return Object.keys(request.headers).some((name) => name === 'forwarded' || name.startsWith('x-forwarded-'));
}

type CallbackOutcome = 'saved' | 'ignored' | 'failed';

// Whoever joins a session is decided again, against the stored base label:
// the Document Server waits for the callback's answer, so this runs aside.
function admitInBackground(
  config: PortalConfig,
  editingSessions: EditingSessions,
  log: FastifyBaseLogger,
  documentId: string,
  callback: CallbackPayload,
): void {
  const admit = async (): Promise<void> => {
    const document = await findDocument(config.documentsDirectory, documentId);
    if (document !== null) {
      await editingSessions.admit(document, callback.key, callback.joined);
    }
  };
  admit().catch((error: unknown) => {
    log.error({ documentId, err: error }, 'The people joining an editing session could not be checked');
  });
}

async function storeCallbackFile(
  config: PortalConfig,
  services: SaveServices,
  log: FastifyBaseLogger,
  documentId: string,
  callback: CallbackPayload,
): Promise<CallbackOutcome> {
  const { editingSessions } = services;
  // The last save of a session the portal ended comes under its old key, and
  // no newer session has started without it.
  const lastOfEnded = editingSessions.retiringKey(documentId) === callback.key;
  if (lastOfEnded && callback.status === CALLBACK_STATUS.closedWithoutChanges) {
    editingSessions.retired(documentId);
    return 'ignored';
  }
  const kind = saveKindOf(callback);
  if (kind === null) {
    return 'ignored';
  }
  if (callback.url === null) {
    return 'failed';
  }
  // A callback for another key belongs to an earlier session: saving it would
  // overwrite a newer version.
  const document = await findDocument(config.documentsDirectory, documentId);
  if (document === null || (document.key !== callback.key && !lastOfEnded)) {
    return 'ignored';
  }
  const response = await fetch(toInternalUrl(callback.url, config.onlyofficeInternalUrl));
  if (!response.ok) {
    return 'failed';
  }
  // The file as stored before this save, whose labels the journal compares
  // and whose sensitivity label keeps its date across the session's saves.
  const stored = await readFile(document.filePath).then(
    (bytes) => ({ ok: true as const, bytes }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const signing = await services.signatures.signed(
    await withoutSignature(new Uint8Array(await response.arrayBuffer())),
    document,
    stored.ok ? stored.bytes : null,
  );
  // The Document Server names only the last editor of a save: the people
  // who held a configuration for the session may have made the change too.
  const sessionUsers = [...new Set([...callback.users, ...editingSessions.holdersOf(callback.key)])];
  // A save whose labels take the document out of its mission's space, or
  // into one outside any mission, is not stored (ADR 0022), nor one of a
  // mission's space whose labels the policy service could not check: the
  // Document Server keeps the change, and the editor says that it was not
  // saved.
  if (!signing.ok) {
    services.labelJournal.recordRefusedSave(documentId, document.mission, signing.refused, editingSessions.people('session', sessionUsers));
    return 'failed';
  }
  const { content, signatureValue } = signing.file;
  // Reading the labels must not cost the save: unreadable ones skip the log.
  const [before, after] = await Promise.all([
    readLabels(log, documentId, async () => {
      if (!stored.ok) {
        throw stored.error;
      }
      return fileLabelsOf(stored.bytes);
    }),
    readLabels(log, documentId, async () => fileLabelsOf(content)),
  ]);
  // The document already moved to a new key when its session was ended.
  const saved = await saveDocumentContent(config.documentsDirectory, documentId, content, lastOfEnded ? 'forced' : kind, signatureValue);
  if (saved === null) {
    return 'failed';
  }
  await services.releases.endUnissued(documentId, signing.file.alternatives, editingSessions.people('session', sessionUsers));
  if (before !== null && after !== null) {
    // Logged in the background: the Document Server waits for this answer.
    services.labelJournal.recordSave(documentId, before, after, editingSessions.people('session', sessionUsers)).catch((error: unknown) => {
      log.error({ documentId, err: error }, 'The lowering of a label could not be checked');
    });
  }
  const labelChanged = before === null || after === null ? before !== after : before.base !== after.base;
  followEditingSession(config, editingSessions, log, callback, { kind, lastOfEnded, labelChanged, saved });
  return 'saved';
}

interface StoredSave {
  kind: SaveKind;
  lastOfEnded: boolean;
  labelChanged: boolean;
  saved: StoredDocument;
}

// Keeps the editing sessions in step with what was stored: a session that
// ended frees its key, and a session going on under a new base label ends
// when that label excludes someone who may join it.
function followEditingSession(
  config: PortalConfig,
  editingSessions: EditingSessions,
  log: FastifyBaseLogger,
  callback: CallbackPayload,
  { kind, lastOfEnded, labelChanged, saved }: StoredSave,
): void {
  if (lastOfEnded && kind === 'session-ended') {
    editingSessions.retired(saved.id);
  } else if (kind === 'session-ended') {
    editingSessions.forget(callback.key);
  } else if (labelChanged && !lastOfEnded) {
    // Checked in the background: the Document Server waits for this answer.
    editingSessions
      .endIfExcluded(saved.id, callback.key, 'base-label')
      .catch((error: unknown) => {
        log.error({ documentId: saved.id, err: error }, 'An editing session could not be checked against a new base label');
      });
  }
}

// Null when the labels cannot be read.
async function readLabels(log: FastifyBaseLogger, documentId: string, read: () => Promise<FileLabels>): Promise<FileLabels | null> {
  try {
    return await read();
  } catch (error: unknown) {
    log.error({ documentId, err: error }, 'The labels of a document could not be read');
    return null;
  }
}

function saveKindOf(callback: CallbackPayload): SaveKind | null {
  switch (callback.status) {
    case CALLBACK_STATUS.readyForSaving:
      return 'session-ended';
    case CALLBACK_STATUS.forceSaved:
      return 'forced';
    default:
      return null;
  }
}
