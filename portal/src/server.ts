import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import path from 'node:path';
import { fastifyCookie } from '@fastify/cookie';
import { fastifyStatic } from '@fastify/static';
import { fastify, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { AccessTokens } from './auth/access-tokens.ts';
import { OidcClient } from './auth/oidc.ts';
import { registerAuth, requireSession } from './auth/routes.ts';
import { SessionStore, type UserIdentity } from './auth/sessions.ts';
import { BindingSignatures } from './binding-signature.ts';
import { registerClearanceAdmin } from './clearance-admin.ts';
import { attachPendingClearances } from './clearance-attachment.ts';
import { DerivedClearanceJournal } from './derived-clearance-journal.ts';
import type { PortalConfig } from './config.ts';
import { Journal } from './journal.ts';
import { registerJournalAdmin } from './journal-admin.ts';
import { registerMissionAdmin } from './mission-admin.ts';
import { createDocumentInSpace, missionOpenTo, missionSpacesOf, openMissionsOf } from './mission-spaces.ts';
import { type CopyPlace, LabelJournal, type PortionState } from './label-journal.ts';
import { type DocumentDecision, DocumentAccessCheck } from './document-access.ts';
import { policyOfCode, StoredLabels, storedPortionPartOf } from './document-labels.ts';
import { DocumentQueues } from './document-queues.ts';
import { registerDocumentServerRoutes } from './document-server-routes.ts';
import { EditingSessions } from './editing-sessions.ts';
import { registerErrorHandler } from './errors.ts';
import {
  createDocumentFromTemplate,
  DOCUMENT_FORMATS,
  fileNameOf,
  findDocument,
  latestSignatureOf,
  listDocuments,
  listTemplates,
  moveDocumentToNewKey,
  type StoredDocument,
} from './documents.ts';
import { buildEditorConfig, type EditorMode, isEditorLanguage, signEditorConfig } from './editor-config.ts';
import { type CommandService, requestForceSave } from './onlyoffice.ts';
import { registerOpentdfRelay } from './opentdf-relay.ts';
import {
  type ListedDocument,
  type ReleasePageView,
  renderDocumentListPage,
  renderEditorPage,
  renderMessagePage,
  renderPortionPage,
  renderReleasePage,
  renderRestrictedDocumentPage,
  renderSavingDocumentPage,
  sendMessagePage,
} from './pages.ts';
import { registerPluginRoutes } from './plugin-routes.ts';
import { registerPolicyRelay } from './policy-relay.ts';
import { PolicyService } from './policy-service.ts';
import { governingAlternativeOf, Releases } from './releases.ts';
import { SealedCopies } from './sealed-copies.ts';
import { registerUploads, UPLOAD_LIMIT_MEGABYTES } from './uploads.ts';

interface DocumentParams {
  id: string;
}

interface PortionParams {
  id: string;
  portion: string;
}

interface EditorRoute {
  Params: DocumentParams;
  // Unchecked input: a repeated parameter arrives as an array.
  Querystring: { lang?: unknown; notice?: unknown };
}

interface PortionPageRoute {
  Params: PortionParams;
  // Unchecked input, as for an editor page.
  Querystring: { lang?: unknown };
}

const SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
// As long as a sign-in waits for the clearances that wait for the person to
// be attached, as for an access decision.
const ATTACHMENT_TIMEOUT_MS = 10_000;
const FORCE_SAVE_ATTEMPTS = 10;
const FORCE_SAVE_RETRY_MS = 500;

export function buildServer(config: PortalConfig): FastifyInstance {
  // Each request is known by a random identifier, which an error's answer
  // gives and the log holds.
  const app = fastify({ logger: true, trustProxy: true, genReqId: () => randomUUID() });
  registerErrorHandler(app);

  app.register(fastifyStatic, {
    root: path.join(import.meta.dirname, '..', 'public'),
    prefix: '/static/',
  });
  const plugin = registerPluginRoutes(app, config);
  app.register(fastifyCookie);
  const oidc = new OidcClient(config.oidc);
  const sessions = new SessionStore(SESSION_LIFETIME_MS);
  const policyService = new PolicyService(config.policyInternalUrl, config.policyClientSecret);
  const journal = new Journal(config.journalDatabase, app.log);
  app.addHook('onClose', async () => journal.close());
  // The changes of the clearances that the policy service derives go into the
  // journal, and apply to the editing sessions of their people.
  const derivedClearances = new DerivedClearanceJournal({
    policyService,
    administrationSecret: config.directoryAdministrationSecret,
    journal,
    applyClearanceChange: async (person) => editingSessions.applyClearanceChange(person),
  });
  // At each sign-in, the clearances granted to the person before their first
  // one are attached to their subject.
  const clearanceAttachment = {
    policyService,
    administrationSecret: config.directoryAdministrationSecret,
    journal,
    derivedClearances,
    timeoutMs: ATTACHMENT_TIMEOUT_MS,
  };
  registerAuth(app, {
    oidc,
    sessions,
    portalPublicUrl: config.portalPublicUrl,
    onSignIn: (signIn, log) => attachPendingClearances(clearanceAttachment, signIn, log),
  });
  // HTML forms: a field sent several times, such as a list of checkboxes,
  // keeps every value.
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_request, body, done) => {
      done(null, new URLSearchParams(String(body)));
    },
  );

  app.get('/healthz', async () => ({ status: 'ok' }));

  const storedLabels = new StoredLabels();
  const documentAccess = new DocumentAccessCheck(policyService, storedLabels, app.log);
  const labelJournal = new LabelJournal(policyService, journal, app.log);
  const bindingSignatures = new BindingSignatures(config.policyInternalUrl, config.bindingSignatureSecret, journal, app.log, async (id) =>
    latestSignatureOf(config.documentsDirectory, id),
  );
  // Saves, releases and their ends run one at a time for each document.
  const documentQueues = new DocumentQueues();
  const releases = new Releases({
    policyInternalUrl: config.policyInternalUrl,
    secret: config.bindingSignatureSecret,
    documentsDirectory: config.documentsDirectory,
    queues: documentQueues,
    journal,
    log: app.log,
  });
  const sealedCopies = new SealedCopies(
    {
      policyInternalUrl: config.policyInternalUrl,
      opentdfInternalUrl: config.opentdfInternalUrl,
      opentdfPublicUrl: config.opentdfPublicUrl,
      secret: config.bindingSignatureSecret,
    },
    journal,
    app.log,
    async (id) => latestSignatureOf(config.documentsDirectory, id),
  );
  const commands: CommandService = { internalUrl: config.onlyofficeInternalUrl, secret: config.onlyofficeJwtSecret };
  const editingSessions = new EditingSessions(
    commands,
    documentAccess,
    {
      find: async (id) => findDocument(config.documentsDirectory, id),
      moveToNewKey: async (id, fromKey) => moveDocumentToNewKey(config.documentsDirectory, id, fromKey),
    },
    journal,
    app.log,
  );
  // Every so often, the portal checks the clearances of the people who hold
  // an editing session's configuration: an expiry, or a change made in the
  // clearance directory itself, applies within the interval; and it journals
  // the changes of derived clearances not journaled yet, as those the policy
  // service makes at its start.
  const clearanceCheck = setInterval(() => {
    editingSessions.checkClearances().catch((error: unknown) => {
      app.log.error({ err: error }, 'The editing sessions could not be checked against the clearances');
    });
    derivedClearances.journalChanges().catch((error: unknown) => {
      app.log.error({ err: error }, 'The changes of derived clearances could not be journaled');
    });
  }, config.clearanceCheckSeconds * 1_000);
  app.addHook('onClose', async () => {
    clearInterval(clearanceCheck);
  });
  // A document the person may not open is shown by the marking of its base
  // label, which is that of the alternative label under the policy that
  // governs the document's place that stands for it, when its stored file
  // holds one, as the panel would show it (ADR 0026).
  const governingCodeOf = async (document: StoredDocument, decision: DocumentDecision): Promise<string | null> => {
    if (decision.open || decision.reason !== 'clearance') {
      return null;
    }
    const labels = await storedLabels.of(document);
    return labels.alternatives ? governingAlternativeOf(await releases.of(document), labels.base) : null;
  };
  // A document the person may not open answers every address the same way,
  // without its name.
  const refuse = async (reply: FastifyReply, user: UserIdentity, document: StoredDocument, decision: Exclude<DocumentDecision, { open: true }>): Promise<FastifyReply> => {
    const code = await governingCodeOf(document, decision);
    const marking = code === null ? null : ((await documentAccess.markingsOf(user, [code]))[0] ?? null);
    return reply
      .code(decision.reason === 'clearance' ? 403 : 503)
      .type('text/html; charset=utf-8')
      .send(renderRestrictedDocumentPage(user, marking === null || decision.reason !== 'clearance' ? decision : { ...decision, marking }));
  };
  const withGoverningMarkings = async (user: UserIdentity, listed: ListedDocument[]): Promise<ListedDocument[]> => {
    const alternatives = await Promise.all(listed.map(async ({ document, decision }) => governingCodeOf(document, decision)));
    const codes = alternatives.filter((code): code is string => code !== null);
    const markings = codes.length === 0 ? [] : await documentAccess.markingsOf(user, codes);
    return listed.map((entry, index) => {
      const code = alternatives[index] ?? null;
      const marking = code === null ? null : (markings[codes.indexOf(code)] ?? null);
      return marking === null || entry.decision.open || entry.decision.reason !== 'clearance' ? entry : { ...entry, decision: { ...entry.decision, marking } };
    });
  };
  // Only someone who may modify a document releases it, or ends a release:
  // someone who may open it, in its editor, outside any mission or in the
  // space of a mission open to them (ADR 0022); the label authority then
  // decides on their clearance.
  const modifiable = async (request: FastifyRequest<{ Params: DocumentParams }>, reply: FastifyReply): Promise<{ user: UserIdentity; document: StoredDocument } | null> => {
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      await reply.code(404).send({ error: 'Document not found' });
      return null;
    }
    const { user } = requireSession(request);
    const decision = await documentAccess.decideOne(user, document);
    if (!decision.open) {
      await refuse(reply, user, document, decision);
      return null;
    }
    const open = document.mission === null ? null : await missionOpenTo(policyService, user, request.log, document.mission);
    if (open !== null && !open.ok) {
      await sendMessagePage(reply, 503, 'Release unavailable', 'The policy service cannot tell which missions are open to you. Try again later.');
      return null;
    }
    if (open !== null && open.mission === null) {
      await sendMessagePage(reply, 403, 'Release refused', 'The mission of this document is no longer open: it is read only.');
      return null;
    }
    return { user, document };
  };

  app.get('/', async (request, reply) => {
    const session = requireSession(request);
    const [documents, templates, missions] = await Promise.all([
      listDocuments(config.documentsDirectory),
      listTemplates(config.templatesDirectory),
      openMissionsOf(policyService, session.user, request.log),
    ]);
    const ids = new Set(documents.map((document) => document.id));
    storedLabels.retain(ids);
    releases.retain(ids);
    const decisions = await documentAccess.decide(session.user, documents);
    const listed = await withGoverningMarkings(
      session.user,
      documents.map((document, index) => ({ document, decision: decisions[index] ?? { open: false, reason: 'unavailable' } as const })),
    );
    return reply
      .type('text/html; charset=utf-8')
      .send(
        renderDocumentListPage(
          session.user,
          listed,
          templates,
          { limitMegabytes: UPLOAD_LIMIT_MEGABYTES, opentdfUrl: config.opentdfPublicUrl },
          missionSpacesOf(missions),
          { sealedCopyExport: config.sealedCopyExport },
        ),
      );
  });

  app.get('/api/me', async (request) => requireSession(request).user);
  registerPolicyRelay(app, { policyService, documentsDirectory: config.documentsDirectory, documentAccess });
  registerClearanceAdmin(app, {
    policyService,
    portalPublicUrl: config.portalPublicUrl,
    administrationSecret: config.directoryAdministrationSecret,
    journal,
    editingSessions,
    derivedClearances,
  });
  registerMissionAdmin(app, {
    policyService,
    portalPublicUrl: config.portalPublicUrl,
    administrationSecret: config.directoryAdministrationSecret,
    journal,
  });
  registerJournalAdmin(app, journal);
  registerOpentdfRelay(app, { opentdfInternalUrl: config.opentdfInternalUrl, accessTokens: new AccessTokens(oidc, sessions) });

  // A new document from a template, outside any mission, or in the space of
  // a mission open to the person, where it gets a base label (ADR 0022).
  app.post('/documents', async (request, reply) => {
    const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
    const templateId = form.get('template') ?? '';
    const missionId = form.get('mission');
    if (missionId === null) {
      const document = await createDocumentFromTemplate(config.documentsDirectory, config.templatesDirectory, templateId);
      if (document === null) {
        return reply.code(400).send({ error: 'Unknown template' });
      }
      return reply.redirect(`/documents/${document.id}/edit`, 303);
    }
    const { user } = requireSession(request);
    const open = await missionOpenTo(policyService, user, request.log, missionId);
    if (!open.ok) {
      return sendMessagePage(reply, 503, 'Document not created', 'The policy service cannot tell which missions are open to you. Try again later.');
    }
    const { mission } = open;
    if (mission === null) {
      return sendMessagePage(reply, 403, 'Document not created', `The mission ${missionId} is not open to you.`);
    }
    const created = await createDocumentInSpace(
      { policyService, signatures: bindingSignatures, labelJournal, documentsDirectory: config.documentsDirectory, templatesDirectory: config.templatesDirectory },
      templateId,
      mission,
      user,
      request.log,
    );
    if (created === null) {
      return reply.code(400).send({ error: 'Unknown template' });
    }
    if (!created.ok) {
      return sendMessagePage(reply, created.status, 'Document not created', created.message);
    }
    return reply.redirect(`/documents/${created.document.id}/edit`, 303);
  });
  registerUploads(app, {
    policyService,
    documentsDirectory: config.documentsDirectory,
    signatures: bindingSignatures,
    labelJournal,
  });

  const openEditor = (mode: EditorMode) => async (request: FastifyRequest<EditorRoute>, reply: FastifyReply): Promise<FastifyReply> => {
    // A language in the address applies to this editing session only.
    const language = request.query.lang ?? config.editorLanguage;
    if (!isEditorLanguage(language)) {
      return reply.code(400).send({ error: 'Unsupported language' });
    }
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      return reply.code(404).send({ error: 'Document not found' });
    }
    const { user } = requireSession(request);
    const decision = await documentAccess.decideOne(user, document);
    if (!decision.open) {
      return refuse(reply, user, document, decision);
    }
    // A document of a mission that is no longer open opens to be read only,
    // without an editing session (ADR 0022), as when the policy service
    // cannot tell. The panel works with the policy that governs an open
    // mission, or else with that of the document's base label (ADR 0025).
    const open = document.mission === null ? null : await missionOpenTo(policyService, user, request.log, document.mission);
    const mission = open !== null && open.ok ? open.mission : null;
    if (mode === 'edit' && open !== null && mission === null) {
      return reply.redirect(`/documents/${document.id}/view${request.query.lang === undefined ? '' : `?lang=${encodeURIComponent(language)}`}`, 303);
    }
    // A session the portal ended may still send its last save: a newer
    // session would start without it.
    if (editingSessions.isRetiring(document.id)) {
      return reply.code(503).header('Retry-After', '2').type('text/html; charset=utf-8').send(renderSavingDocumentPage(user));
    }
    const storedFileLabels = await storedLabels.of(document);
    const held = storedFileLabels.alternatives ? await releases.of(document) : null;
    const governing = held?.alternatives.find(({ kind }) => kind === 'governing') ?? null;
    const editorConfig = await signEditorConfig(
      buildEditorConfig(document, { id: user.id, name: user.name }, plugin, mode, language, config, mission?.policy ?? policyOfCode(storedFileLabels.base), {
        releases: document.releases,
        governingAlternatives: governing === null ? null : { policy: governing.policy, labels: governing.labels },
      }),
      config.onlyofficeJwtSecret,
    );
    editingSessions.remember(document, user);
    // The document label shows as its alternative label under the policy that
    // governs the place, as the panel shows it (ADR 0026).
    const shownDocumentLabel = governingAlternativeOf(held, storedFileLabels.label);
    const screenMarking = DOCUMENT_FORMATS[document.format].screenMarked
      ? {
          initial:
            shownDocumentLabel === null ? await documentAccess.documentLabelMarkingOf(user, document) : ((await documentAccess.markingsOf(user, [shownDocumentLabel]))[0] ?? null),
        }
      : null;
    return reply.type('text/html; charset=utf-8').send(
      renderEditorPage({
        title: document.fileName,
        apiScriptUrl: `${config.docsPublicUrl}/web-apps/apps/api/documents/api.js`,
        editorConfig,
        screenMarking,
        // The upload that leads here names what to tell its uploader.
        notice: request.query.notice === 'signed-by-another-tool' ? 'signed-by-another-tool' : null,
        language,
      }),
    );
  };
  app.get<EditorRoute>('/documents/:id/edit', openEditor('edit'));
  app.get<EditorRoute>('/documents/:id/view', openEditor('view'));

  app.get<{ Params: DocumentParams }>('/documents/:id/download', async (request, reply) => {
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      return reply.code(404).send({ error: 'Document not found' });
    }
    const { user } = requireSession(request);
    const decision = await documentAccess.decideOne(user, document);
    if (!decision.open) {
      return refuse(reply, user, document, decision);
    }
    const content = await readFile(document.filePath);
    bindingSignatures.checkAside(content, document, 'download', user);
    return reply
      .type(DOCUMENT_FORMATS[document.format].contentType)
      .header('Content-Disposition', attachment(document.fileName, fileNameOf(document.id, document.format)))
      .send(content);
  });

  // A sealed copy of the stored file, for whoever may download the document:
  // the same decision, and a copy only if the stored file's signature
  // verifies. Where the setting turns the export off, this address is not
  // there at all.
  if (config.sealedCopyExport) {
    app.get<{ Params: DocumentParams }>('/documents/:id/export', async (request, reply) => {
      const document = await findDocument(config.documentsDirectory, request.params.id);
      if (document === null) {
        return reply.code(404).send({ error: 'Document not found' });
      }
      const { user } = requireSession(request);
      const decision = await documentAccess.decideOne(user, document);
      if (!decision.open) {
        return refuse(reply, user, document, decision);
      }
      const sealed = await sealedCopies.seal(document, user);
      if (sealed.status === 'refused') {
        return reply.code(422).type('text/html; charset=utf-8').send(renderMessagePage('Export refused', sealed.message));
      }
      if (sealed.status === 'unavailable') {
        return reply
          .code(503)
          .type('text/html; charset=utf-8')
          .send(renderMessagePage('Export unavailable', 'The sealed copy could not be made right now. Try again later.'));
      }
      // Neither a media type that a browser would unpack, nor one that a
      // viewer would try to open: a sealed copy is read with the platform.
      return reply
        .type('application/octet-stream')
        .header('Content-Disposition', attachment(`${document.fileName}.tdf`, `${fileNameOf(document.id, document.format)}.tdf`))
        .send(sealed.content);
    });
  }

  // The releases of a document under other policies (ADR 0026): the page that
  // lists them and offers another, and the forms that release the document,
  // or end a release, which come back to it with what became of them.
  const releasePage = async (reply: FastifyReply, user: UserIdentity, document: StoredDocument, status: number, notice: ReleasePageView['notice']): Promise<FastifyReply> =>
    reply
      .code(status)
      .type('text/html; charset=utf-8')
      .send(renderReleasePage(user, { document, targets: (await releases.of(document))?.releaseTargets ?? null, notice }));
  app.get<{ Params: DocumentParams; Querystring: { released?: unknown; ended?: unknown } }>('/documents/:id/release', async (request, reply) => {
    const allowed = await modifiable(request, reply);
    if (allowed === null) {
      return reply;
    }
    const { released, ended } = request.query;
    const done =
      typeof released === 'string' ? `Released under ${released}.` : typeof ended === 'string' ? `The release under ${ended} has ended.` : null;
    return releasePage(reply, allowed.user, allowed.document, 200, done === null ? null : { kind: 'done', text: done });
  });
  const releaseRoute = (change: 'release' | 'end') => async (request: FastifyRequest<{ Params: DocumentParams }>, reply: FastifyReply): Promise<FastifyReply> => {
    const allowed = await modifiable(request, reply);
    if (allowed === null) {
      return reply;
    }
    const { user, document } = allowed;
    const policy = request.body instanceof URLSearchParams ? (request.body.get('policy') ?? '') : '';
    if (policy === '') {
      return releasePage(reply, user, document, 400, { kind: 'error', text: 'Choose a policy.' });
    }
    const outcome = change === 'release' ? await releases.release(document.id, policy, user) : await releases.end(document.id, policy, user);
    const current = (await findDocument(config.documentsDirectory, document.id)) ?? document;
    switch (outcome.status) {
      case 'done':
        return reply.redirect(`/documents/${document.id}/release?${new URLSearchParams({ [change === 'release' ? 'released' : 'ended']: policy }).toString()}`, 303);
      case 'refused':
        return releasePage(reply, user, current, 409, { kind: 'error', text: outcome.message });
      case 'unavailable':
        return releasePage(reply, user, current, 503, { kind: 'error', text: 'The label authority could not be reached. Try again later.' });
    }
  };
  app.post<{ Params: DocumentParams }>('/documents/:id/releases', releaseRoute('release'));
  app.post<{ Params: DocumentParams }>('/documents/:id/releases/end', releaseRoute('end'));

  // A protected portion read outside the editor, on its portion page. The
  // portal decides on the document as it does to open it, and hands the page
  // the portion's part as stored, envelope and all: the reader's browser
  // opens the envelope, and OpenTDF decides on the portion at each opening.
  app.get<PortionPageRoute>('/documents/:id/portions/:portion', async (request, reply) => {
    // The page speaks the editor's language, or the one its address names,
    // as an editor page does.
    const language = request.query.lang ?? config.editorLanguage;
    if (!isEditorLanguage(language)) {
      return reply.code(400).send({ error: 'Unsupported language' });
    }
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      return reply.code(404).send({ error: 'Document not found' });
    }
    const { user } = requireSession(request);
    const decision = await documentAccess.decideOne(user, document);
    if (!decision.open) {
      return refuse(reply, user, document, decision);
    }
    return reply.type('text/html; charset=utf-8').send(
      renderPortionPage(user, {
        document,
        portionId: request.params.portion,
        opentdfUrl: config.opentdfPublicUrl,
        copyGuard: config.copyGuard,
        language,
      }),
    );
  });

  app.get<{ Params: PortionParams }>('/documents/:id/portions/:portion/part', async (request, reply) => {
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      return reply.code(404).send({ error: 'Document not found' });
    }
    const { user } = requireSession(request);
    const decision = await documentAccess.decideOne(user, document);
    if (!decision.open) {
      return reply.code(decision.reason === 'clearance' ? 403 : 503).send({ error: 'Access denied' });
    }
    const stored = await storedPortionPartOf(await readFile(document.filePath), request.params.portion);
    if (stored === null) {
      return reply.code(404).send({ error: 'The stored document holds no such portion' });
    }
    // The page shows the portion's label as the alternative label the stored
    // file holds under the policy that governs the document's place, if any
    // (ADR 0026).
    const held = (await storedLabels.of(document)).alternatives ? await releases.of(document) : null;
    const governing = held?.alternatives.find(({ kind }) => kind === 'governing') ?? null;
    return { ...stored, governingAlternatives: governing === null ? null : { policy: governing.policy, labels: governing.labels } };
  });

  app.post<{ Params: DocumentParams }>('/documents/:id/forcesave', async (request, reply) => {
    const document = await findDocument(config.documentsDirectory, request.params.id);
    if (document === null) {
      return reply.code(404).send({ error: 'Document not found' });
    }
    const decision = await documentAccess.decideOne(requireSession(request).user, document);
    if (!decision.open) {
      return reply.code(decision.reason === 'clearance' ? 403 : 503).send({ error: 'Access denied' });
    }
    const outcome = await requestForceSave(commands, document.key);
    return reply.code(outcome === 'failed' ? 502 : 202).send({ outcome });
  });

  // The panel reports what it does to portions, and the copies in clear of
  // their texts that it finds in the document, which the portal logs with the
  // person whose panel it is, from a person who may open the document.
  const reportRoute = <Report extends object>(
    report: string,
    read: (body: unknown) => Report | null,
    expected: string,
    record: (entry: Report & { documentId: string }, user: UserIdentity) => Promise<void> | void,
  ): void => {
    app.post<{ Params: DocumentParams }>(`/documents/:id/${report}`, async (request, reply) => {
      const document = await findDocument(config.documentsDirectory, request.params.id);
      const body = read(request.body);
      if (document === null || body === null) {
        return reply.code(document === null ? 404 : 400).send({ error: document === null ? 'Document not found' : `Expected ${expected}` });
      }
      const { user } = requireSession(request);
      const decision = await documentAccess.decideOne(user, document);
      if (!decision.open) {
        return reply.code(decision.reason === 'clearance' ? 403 : 503).send({ error: 'Access denied' });
      }
      await record({ documentId: document.id, ...body }, user);
      return reply.code(204).send();
    });
  };
  // Each change of a portion, of its text, its label or both.
  reportRoute('portion-change', readPortionChange, '{ portion, before, after }', async (change, user) => labelJournal.recordPortionReport(change, user));
  // Each portion deleted.
  reportRoute('portion-deletion', readPortionDeletion, '{ portion, before }', (deletion, user) => {
    labelJournal.recordPortionDeletion(deletion, user);
  });
  // Each protection of content already in the document, as a new portion.
  reportRoute('existing-content-protection', readExistingContentProtection, '{ portion, after }', (protection, user) => {
    labelJournal.recordExistingContentProtection(protection, user);
  });
  // Each copy in clear of a portion's text that a panel finds in the
  // document's own content, which names the portion, its label and the
  // paragraph of a text document or the row of a workbook's sheet that holds
  // it, never the text.
  reportRoute('copy-in-clear', readCopyInClear, '{ portion, label, paragraph } or { portion, label, row }', (copy, user) => {
    labelJournal.recordCopyInClear(copy, user);
  });

  // The panel reports the base label changes it makes, which the portal logs
  // with the person who made them, and saves the document at once: until
  // then, whoever opens it would still be checked against the stored label.
  app.post<{ Params: DocumentParams }>('/documents/:id/base-label', async (request, reply) => {
    const document = await findDocument(config.documentsDirectory, request.params.id);
    const change = readBaseLabelChange(request.body);
    if (document === null || change === null) {
      return reply.code(document === null ? 404 : 400).send({ error: document === null ? 'Document not found' : 'Expected { before, after }' });
    }
    const { user } = requireSession(request);
    const decision = await documentAccess.decideOne(user, document);
    if (!decision.open) {
      return reply.code(decision.reason === 'clearance' ? 403 : 503).send({ error: 'Access denied' });
    }
    await labelJournal.recordBaseLabelReport({ documentId: document.id, ...change }, user);
    // The change reaches the Document Server through the editor's websocket,
    // which may come after this request: until then, it has nothing to save.
    let outcome = await requestForceSave(commands, document.key);
    for (let attempt = 1; outcome === 'no-changes' && attempt < FORCE_SAVE_ATTEMPTS; attempt += 1) {
      await setTimeout(FORCE_SAVE_RETRY_MS);
      outcome = await requestForceSave(commands, document.key);
    }
    return reply.code(outcome === 'failed' ? 502 : 202).send({ outcome });
  });

  registerDocumentServerRoutes(app, config, { signatures: bindingSignatures, labelJournal, editingSessions, releases, queues: documentQueues });

  return app;
}

function readPortionChange(body: unknown): { portion: string; before: PortionState; after: PortionState } | null {
  if (typeof body !== 'object' || body === null || !('portion' in body) || !('before' in body) || !('after' in body)) {
    return null;
  }
  const { portion, before, after } = body;
  const [stateBefore, stateAfter] = [readPortionState(before), readPortionState(after)];
  return typeof portion === 'string' && stateBefore !== null && stateAfter !== null ? { portion, before: stateBefore, after: stateAfter } : null;
}

function readPortionDeletion(body: unknown): { portion: string; before: PortionState } | null {
  if (typeof body !== 'object' || body === null || !('portion' in body) || !('before' in body)) {
    return null;
  }
  const { portion } = body;
  const before = readPortionState(body.before);
  return typeof portion === 'string' && before !== null ? { portion, before } : null;
}

function readExistingContentProtection(body: unknown): { portion: string; after: PortionState } | null {
  if (typeof body !== 'object' || body === null || !('portion' in body) || !('after' in body)) {
    return null;
  }
  const { portion } = body;
  const after = readPortionState(body.after);
  return typeof portion === 'string' && after !== null ? { portion, after } : null;
}

// A report of a copy in clear holds identifiers and nothing else, whatever a
// client sends, since the journal never holds a document's text: each field
// has the shape of what the panel puts in it, and a length too short to carry
// a sentence. The portion is named by the UUID the panel gave it, the label by
// its code as the policy service writes it, the policy's name, the
// classification's number and the numbers of the categories ("DEMO-FR:2/1.1"),
// and the place of the copy by one of two identifiers, never both: the
// editor's identifier of a text document's paragraph, a counter alone for a
// paragraph read from the file ("713"), and the number of the editing session
// and a counter for one written since ("1_713"); or a workbook's row, by the
// position of its sheet in the workbook and its own number, both counted from
// 1 ("2:14"). A sheet is never named by its name, a text its author chose.
const PORTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}:\d{1,4}(?:\/\d{1,9}\.\d{1,4}(?:\+\d{1,4})*)*$/;
const LABEL_CODE_MAXIMUM_LENGTH = 200;
const PARAGRAPH_ID = /^(?:[A-Za-z0-9]{1,16}_)?\d{1,12}$/;
const ROW_ID = /^[1-9]\d{0,3}:[1-9]\d{0,6}$/;

function readCopyInClear(body: unknown): ({ portion: string; label: string } & CopyPlace) | null {
  if (typeof body !== 'object' || body === null || !('portion' in body) || !('label' in body)) {
    return null;
  }
  const { portion, label } = body;
  if (
    typeof portion !== 'string' ||
    !PORTION_ID.test(portion) ||
    typeof label !== 'string' ||
    label.length > LABEL_CODE_MAXIMUM_LENGTH ||
    !LABEL_CODE.test(label)
  ) {
    return null;
  }
  const place = readCopyPlace(body);
  // Only these fields go on: what else a client adds is dropped.
  return place === null ? null : { portion, label, ...place };
}

// The paragraph or the row that holds a copy, exactly one of the two: a
// report that names both, or neither, or one that is not an identifier, is
// refused.
function readCopyPlace(body: object): CopyPlace | null {
  const paragraph: unknown = 'paragraph' in body ? body.paragraph : undefined;
  const row: unknown = 'row' in body ? body.row : undefined;
  if (row === undefined && paragraph !== undefined) {
    return typeof paragraph === 'string' && PARAGRAPH_ID.test(paragraph) ? { paragraph } : null;
  }
  if (paragraph === undefined && row !== undefined) {
    return typeof row === 'string' && ROW_ID.test(row) ? { row } : null;
  }
  return null;
}

function readPortionState(value: unknown): PortionState | null {
  if (typeof value !== 'object' || value === null || !('label' in value) || typeof value.label !== 'string' || !('version' in value)) {
    return null;
  }
  const { version } = value;
  return version === null || Number.isInteger(version) ? { label: value.label, version: version === null ? null : Number(version) } : null;
}

function readBaseLabelChange(body: unknown): { before: string | null; after: string | null } | null {
  if (typeof body !== 'object' || body === null || !('before' in body) || !('after' in body)) {
    return null;
  }
  const { before, after } = body;
  const isCode = (value: unknown): value is string | null => value === null || typeof value === 'string';
  return isCode(before) && isCode(after) ? { before, after } : null;
}

// A download's Content-Disposition (RFC 6266): the name in ASCII for older
// clients, then in UTF-8 (RFC 8187), since an uploaded file keeps its own.
function attachment(fileName: string, asciiName: string): string {
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encoded}`;
}
