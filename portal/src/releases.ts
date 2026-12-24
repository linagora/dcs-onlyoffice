import { readFile, stat } from 'node:fs/promises';
import type { FastifyBaseLogger } from 'fastify';
import JSZip from 'jszip';
import type { UserIdentity } from './auth/sessions.ts';
import { type AlternativeKind, type AlternativeOutcome, DOCUMENT_MISSION_HEADER, servedHeaders } from './binding-signature.ts';
import type { DocumentQueues } from './document-queues.ts';
import { DOCUMENT_FORMATS, findDocument, recordReleases, saveDocumentContent, type StoredDocument } from './documents.ts';
import { type Journal, journalPerson, type JournalPerson } from './journal.ts';
import { identityHeaders } from './policy-service.ts';

const POLICY_TIMEOUT_MS = 30_000;

// The alternative labels a stored file holds under a policy, each with the
// originator label it was generated from, for which it stands while that
// label stays the document's.
export interface HeldAlternatives {
  policy: string;
  kind: AlternativeKind;
  labels: { from: string; code: string }[];
}

// What a stored file holds of its releases: the policies its place lets it
// be released under, and its alternative labels.
export interface StoredReleases {
  releaseTargets: string[];
  alternatives: HeldAlternatives[];
}

// What became of a release, or of its end: done; refused, with the policy
// service's reason, which the person reads, and its refusal, which the
// journal keeps; or not done, since the policy service could not answer.
export type ReleaseOutcome = { status: 'done' } | { status: 'refused'; message: string } | { status: 'unavailable' };

export interface ReleaseOptions {
  policyInternalUrl: string;
  // The secret of the routes that take a package.
  secret: string;
  documentsDirectory: string;
  // The documents' queues, which saves share, so that a release, its end and
  // a save never overlap.
  queues: DocumentQueues;
  journal: Journal;
  log: FastifyBaseLogger;
}

// A person releases a document under another policy, or ends its release
// there (ADR 0026), from the document list. The label authority adds to the
// stored file, or takes from it, a container of the document's alternative
// labels under that policy, signed apart, and decides who may: someone whose
// clearance, held or derived, allows the document's labels; the portal lets
// only who may modify the document ask. The portal keeps the policies the
// document is released under beside it; a save gives it alternative labels
// under each again, and ends the release whose labels have none any more.
// The journal records each release, each refusal and each end.
export class Releases {
  #options: ReleaseOptions;
  #held = new Map<string, { version: string; releases: StoredReleases }>();

  constructor(options: ReleaseOptions) {
    this.#options = options;
  }

  // What the document's stored file holds of its releases, read once for
  // each version of the file; null when the policy service cannot tell.
  async of(document: StoredDocument): Promise<StoredReleases | null> {
    const { mtimeMs, size } = await stat(document.filePath);
    const version = `${mtimeMs}:${size}:${document.mission ?? ''}`;
    const known = this.#held.get(document.id);
    if (known?.version === version) {
      return known.releases;
    }
    try {
      const response = await this.#post('/bindings/alternatives', await readFile(document.filePath), document, {});
      const releases = response.ok ? readStoredReleases(await response.json()) : null;
      if (releases === null) {
        throw new Error(`The policy service answered ${response.status}`);
      }
      this.#held.set(document.id, { version, releases });
      return releases;
    } catch (error: unknown) {
      this.#options.log.error({ documentId: document.id, err: error }, 'The releases of a stored document could not be read');
      return null;
    }
  }

  // Forgets the documents that are no longer stored.
  retain(ids: ReadonlySet<string>): void {
    for (const id of this.#held.keys()) {
      if (!ids.has(id)) {
        this.#held.delete(id);
      }
    }
  }

  async release(documentId: string, policy: string, user: UserIdentity): Promise<ReleaseOutcome> {
    return this.#change('release', documentId, policy, user);
  }

  async end(documentId: string, policy: string, user: UserIdentity): Promise<ReleaseOutcome> {
    return this.#change('end', documentId, policy, user);
  }

  // A save signed for the document ends each of its releases whose
  // alternative labels it did not get, as when a value of its labels has no
  // equivalent under that policy any more: the save is stored all the same.
  // The caller runs in the document's queue.
  async endUnissued(documentId: string, outcomes: readonly AlternativeOutcome[], session: JournalPerson[]): Promise<void> {
    const document = await findDocument(this.#options.documentsDirectory, documentId);
    const ended = outcomes.filter((outcome) => outcome.kind === 'release' && !outcome.issued);
    if (document === null || ended.length === 0) {
      return;
    }
    const endedPolicies = new Set(ended.map(({ policy }) => policy));
    await recordReleases(this.#options.documentsDirectory, documentId, document.releases.filter((policy) => !endedPolicies.has(policy)));
    const sessionUsers = session.map((person) => person.id);
    for (const outcome of ended) {
      this.#options.journal.record({
        category: 'release',
        level: 'warn',
        message: 'Release ended at a save',
        documentId,
        fields: { policy: outcome.policy, refusal: outcome.issued ? null : outcome.refusal, sessionUsers },
        people: session,
      });
    }
  }

  // A release, or its end, in the document's queue, on the document as it
  // stands once the tasks before it have run.
  async #change(change: 'release' | 'end', documentId: string, policy: string, user: UserIdentity): Promise<ReleaseOutcome> {
    const { documentsDirectory, queues, journal, log } = this.#options;
    return queues.run(documentId, async () => {
      const document = await findDocument(documentsDirectory, documentId);
      if (document === null) {
        return { status: 'unavailable' };
      }
      const record = (level: 'info' | 'warn', message: string, fields: Record<string, unknown>): void => {
        journal.record({ category: 'release', level, message, documentId, fields: { policy, ...fields, user: user.id }, people: [journalPerson('author', user)] });
      };
      let answer: Response;
      try {
        answer = await this.#post(change === 'release' ? '/bindings/releases' : '/bindings/releases/end', await readFile(document.filePath), document, identityHeaders(user), policy);
      } catch (error: unknown) {
        log.error({ documentId, policy, err: error }, `A ${change === 'release' ? 'release' : 'release end'} could not be asked of the policy service`);
        return { status: 'unavailable' };
      }
      const body: unknown = await answer.json().catch(() => null);
      const refused = answer.status === 409 ? readRefusal(body) : null;
      if (refused !== null) {
        record('warn', change === 'release' ? 'Release refused' : 'Release end refused', { refusal: refused.refusal });
        return { status: 'refused', message: refused.message };
      }
      const binding = answer.ok ? readWrittenPart(body) : null;
      if (binding === null) {
        log.error({ documentId, policy, status: answer.status }, `The policy service gave no binding for a ${change === 'release' ? 'release' : 'release end'}`);
        return { status: 'unavailable' };
      }
      // The originator's binding and its signature stay as they are: the
      // document keeps its version and its latest signature.
      const zip = await JSZip.loadAsync(await readFile(document.filePath));
      zip.file(binding.part, binding.xml);
      const content = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      const others = document.releases.filter((released) => released !== policy);
      // A file read outside the queue then never holds the alternative labels
      // of a release that is not recorded yet, or no longer (supersededSince):
      // a release is recorded before its alternative labels are stored, and
      // the alternative labels of a release that ends are removed before it
      // is.
      if (change === 'release') {
        await recordReleases(documentsDirectory, documentId, [...others, policy]);
        try {
          await saveDocumentContent(documentsDirectory, documentId, content, 'forced', null);
        } catch (error: unknown) {
          // Not released after all: no later save gives it alternative labels
          // that the journal does not account for.
          await recordReleases(documentsDirectory, documentId, document.releases);
          throw error;
        }
      } else {
        await saveDocumentContent(documentsDirectory, documentId, content, 'forced', null);
        await recordReleases(documentsDirectory, documentId, others);
      }
      record('info', change === 'release' ? 'Document released under a policy' : 'Release ended', {});
      return { status: 'done' };
    });
  }

  // Sends the stored file, with its format's media type, to a route of the
  // policy service that only the portal may call, with the document it is
  // stored as, its place and its releases.
  async #post(route: string, file: Uint8Array, document: StoredDocument, headers: Record<string, string>, policy: string | null = null): Promise<Response> {
    const url = new URL(route, this.#options.policyInternalUrl);
    if (policy !== null) {
      url.searchParams.set('policy', policy);
    }
    return fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        ...servedHeaders(document),
        ...(document.mission === null ? {} : { [DOCUMENT_MISSION_HEADER]: encodeURIComponent(document.mission) }),
        authorization: `Bearer ${this.#options.secret}`,
        'content-type': DOCUMENT_FORMATS[document.format].contentType,
      },
      body: file,
      signal: AbortSignal.timeout(POLICY_TIMEOUT_MS),
    });
  }
}

// The alternative labels a stored file holds under the policy that governs
// the document's place, null without them.
export function governingAlternativesOf(releases: StoredReleases | null): HeldAlternatives | null {
  return releases?.alternatives.find(({ kind }) => kind === 'governing') ?? null;
}

// The code of the alternative label under the policy that governs the
// document's place that stands for a label of the document, null without
// one.
export function governingAlternativeOf(releases: StoredReleases | null, code: string | null): string | null {
  return governingAlternativesOf(releases)?.labels.find(({ from }) => from === code)?.code ?? null;
}

function readStoredReleases(body: unknown): StoredReleases | null {
  if (typeof body !== 'object' || body === null || !('releaseTargets' in body) || !('alternatives' in body)) {
    return null;
  }
  const { releaseTargets, alternatives } = body;
  if (!isStringList(releaseTargets) || !Array.isArray(alternatives)) {
    return null;
  }
  const held: HeldAlternatives[] = [];
  // SAFETY: Array.isArray found an array; its elements are read as unknown.
  for (const alternative of alternatives as unknown[]) {
    const read = readHeldAlternatives(alternative);
    if (read === null) {
      return null;
    }
    held.push(read);
  }
  return { releaseTargets, alternatives: held };
}

function readHeldAlternatives(value: unknown): HeldAlternatives | null {
  if (typeof value !== 'object' || value === null || !('policy' in value) || !('kind' in value) || !('labels' in value) || !Array.isArray(value.labels)) {
    return null;
  }
  const { policy, kind } = value;
  // SAFETY: Array.isArray found an array; its elements are read as unknown.
  const labels = (value.labels as unknown[]).flatMap((label) =>
    typeof label === 'object' && label !== null && 'from' in label && typeof label.from === 'string' && 'code' in label && typeof label.code === 'string'
      ? [{ from: label.from, code: label.code }]
      : [],
  );
  return typeof policy === 'string' && (kind === 'release' || kind === 'governing') && labels.length === value.labels.length ? { policy, kind, labels } : null;
}

function readRefusal(body: unknown): { message: string; refusal: Record<string, unknown> } | null {
  if (typeof body !== 'object' || body === null || !('error' in body) || typeof body.error !== 'string' || !('refusal' in body)) {
    return null;
  }
  const { refusal } = body;
  // SAFETY: a non-null object, which the journal keeps as it is.
  return typeof refusal === 'object' && refusal !== null ? { message: `${body.error}.`, refusal: refusal as Record<string, unknown> } : null;
}

function readWrittenPart(body: unknown): { part: string; xml: string } | null {
  return typeof body === 'object' && body !== null && 'part' in body && typeof body.part === 'string' && 'xml' in body && typeof body.xml === 'string'
    ? { part: body.part, xml: body.xml }
    : null;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
