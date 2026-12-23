import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import { forbidden, NO_FRAMING } from './administration.ts';
import { isAdministrator } from './auth/administrators.ts';
import { requireSession } from './auth/routes.ts';
import type { UserIdentity } from './auth/sessions.ts';
import type { DerivedClearanceJournal } from './derived-clearance-journal.ts';
import type { EditingSessions } from './editing-sessions.ts';
import { type Journal, type JournalPerson, journalPerson } from './journal.ts';
import {
  type ClearanceChoice,
  type ClearanceChoices,
  type ClearanceEntry,
  type ClearanceNotice,
  type DerivedClearanceEntry,
  isClearanceSource,
  renderClearancesPage,
} from './pages.ts';
import type { PolicyService } from './policy-service.ts';
import { firstInstant, instantAfter } from './validity-period.ts';

export interface ClearanceAdminDeps {
  policyService: PolicyService;
  portalPublicUrl: string;
  // Shared with the policy service, which serves the directory's
  // administration to the portal only.
  administrationSecret: string;
  journal: Journal;
  editingSessions: EditingSessions;
  derivedClearances: Pick<DerivedClearanceJournal, 'journalChanges'>;
}

// What a clearance lets its holder read, and when.
type ClearanceTerms = Pick<ClearanceEntry, 'classification' | 'categories' | 'validFrom' | 'validUntil'>;

// A clearance change, as the policy service answers it.
interface ClearanceChange {
  before: ClearanceEntry;
  after: ClearanceEntry;
}

// Administrators see every clearance of the directory, which the policy
// service keeps, with the clearances it derives (ADR 0025); they edit,
// grant and remove the clearances people hold. A change goes into the
// journal, with the changes of derived clearances it brings, and applies at
// once: OpenTDF reads it at the next key request, and the portal ends the
// editing sessions that a change letting someone read less excludes them
// from.
export function registerClearanceAdmin(app: FastifyInstance, deps: ClearanceAdminDeps): FastifyInstance {
  app.get<{ Querystring: { saved?: unknown; removed?: unknown; search?: unknown } }>('/admin/clearances', async (request, reply) => {
    const { user } = requireSession(request);
    if (!isAdministrator(user)) {
      return forbidden(reply);
    }
    const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);
    const search = typeof request.query.search === 'string' ? request.query.search.trim() : '';
    return sendPage(reply, user, deps, { saved: textOf(request.query.saved), removed: textOf(request.query.removed), error: null }, search, 200);
  });

  app.post('/admin/clearances', async (request, reply) => {
    const { user } = requireSession(request);
    // The session cookie is SameSite=Lax, which a sibling host of the same
    // domain still receives with a form: only the portal's own page may write.
    if (request.headers.origin !== deps.portalPublicUrl || !isAdministrator(user)) {
      return forbidden(reply);
    }
    const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
    const entry = form.get('entry') ?? '';
    const terms: ClearanceTerms = {
      classification: form.get('classification') ?? '',
      categories: form.getAll('category'),
      validFrom: firstInstant(form.get('validFrom'), form.get('validFromWas')),
      validUntil: instantAfter(form.get('validThrough'), form.get('validUntilWas')),
    };
    const response = await deps.policyService.call(`/directory/clearances/${encodeURIComponent(entry)}`, {
      method: 'PUT',
      body: terms,
      user,
      routeSecret: deps.administrationSecret,
    });
    if (response.ok) {
      const { before, after } = clearanceChangeOf(await response.json());
      deps.journal.record({
        category: 'clearance',
        level: 'info',
        message: 'Clearance changed',
        documentId: null,
        fields: { entry: after.id, policy: after.policy, issuer: after.issuer, before: termsOf(before), after: termsOf(after) },
        people: [journalPerson('author', user), holderOf(after)],
      });
      applyInBackground(request.log, deps, after);
      return reply.redirect(`/admin/clearances?saved=${encodeURIComponent(after.email)}`, 303);
    }
    return sendRefusal(reply, user, deps, 'The clearance was not saved', response);
  });

  // Grants the person of an entry a clearance under another policy.
  app.post('/admin/clearances/new', async (request, reply) => {
    const { user } = requireSession(request);
    if (request.headers.origin !== deps.portalPublicUrl || !isAdministrator(user)) {
      return forbidden(reply);
    }
    const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
    const response = await deps.policyService.call('/directory/clearances', {
      method: 'POST',
      body: {
        entry: form.get('entry') ?? '',
        policy: form.get('policy') ?? '',
        classification: form.get('classification') ?? '',
        categories: form.getAll('category'),
        validFrom: firstInstant(form.get('validFrom'), null),
        validUntil: instantAfter(form.get('validThrough'), null),
      },
      user,
      routeSecret: deps.administrationSecret,
    });
    if (response.ok) {
      const added = entryIn(await response.json(), 'added');
      deps.journal.record({
        category: 'clearance',
        level: 'info',
        message: 'Clearance added',
        documentId: null,
        fields: { entry: added.id, policy: added.policy, issuer: added.issuer, after: termsOf(added) },
        people: [journalPerson('author', user), holderOf(added)],
      });
      applyInBackground(request.log, deps, added);
      return reply.redirect(`/admin/clearances?saved=${encodeURIComponent(added.email)}`, 303);
    }
    return sendRefusal(reply, user, deps, 'The clearance was not added', response);
  });

  // Removes an entry of a person who holds others.
  app.post('/admin/clearances/removal', async (request, reply) => {
    const { user } = requireSession(request);
    if (request.headers.origin !== deps.portalPublicUrl || !isAdministrator(user)) {
      return forbidden(reply);
    }
    const form = request.body instanceof URLSearchParams ? request.body : new URLSearchParams();
    const response = await deps.policyService.call(`/directory/clearances/${encodeURIComponent(form.get('entry') ?? '')}`, {
      method: 'DELETE',
      user,
      routeSecret: deps.administrationSecret,
    });
    if (response.ok) {
      const removed = entryIn(await response.json(), 'removed');
      deps.journal.record({
        category: 'clearance',
        level: 'info',
        message: 'Clearance removed',
        documentId: null,
        fields: { entry: removed.id, policy: removed.policy, issuer: removed.issuer, before: termsOf(removed) },
        people: [journalPerson('author', user), holderOf(removed)],
      });
      applyInBackground(request.log, deps, removed);
      return reply.redirect(`/admin/clearances?removed=${encodeURIComponent(removed.email)}`, 303);
    }
    return sendRefusal(reply, user, deps, 'The clearance was not removed', response);
  });
  return app;
}

// The directory knows its people by the subject of their identity, and those
// whose clearance waits by their e-mail address.
function holderOf(entry: ClearanceEntry): JournalPerson {
  return { role: 'holder', id: entry.subject ?? entry.email, name: entry.name, email: entry.email };
}

// Journals the changes of derived clearances that a change brings, and ends
// the editing sessions it excludes its holder from: in the background, since
// the administrator's page does not wait for the Document Server. A
// clearance that waits applies to nobody yet.
function applyInBackground(log: FastifyBaseLogger, deps: ClearanceAdminDeps, entry: ClearanceEntry): void {
  deps.derivedClearances.journalChanges().catch((error: unknown) => {
    log.error({ err: error }, 'The changes of derived clearances could not be journaled');
  });
  if (entry.subject !== null) {
    const holder = { issuer: entry.issuer, subject: entry.subject };
    deps.editingSessions.applyClearanceChange(holder).catch((error: unknown) => {
      log.error({ err: error, ...holder }, 'The editing sessions could not be checked after a clearance change');
    });
  }
}

async function sendRefusal(reply: FastifyReply, user: UserIdentity, deps: ClearanceAdminDeps, what: string, response: Response): Promise<FastifyReply> {
  const body: unknown = await response.json();
  const reason = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' ? body.error : `${response.status}`;
  return sendPage(reply, user, deps, { saved: null, removed: null, error: `${what}: ${reason}` }, '', 422);
}

async function sendPage(reply: FastifyReply, user: UserIdentity, deps: ClearanceAdminDeps, notice: ClearanceNotice, search: string, status: number): Promise<FastifyReply> {
  const listed = search === '' ? '/directory/clearances' : `/directory/clearances?search=${encodeURIComponent(search)}`;
  const { entries, derived } = directoryOf(await deps.policyService.json(listed, { user, routeSecret: deps.administrationSecret }));
  const policies = policyNamesOf(await deps.policyService.json('/policies', { user }));
  const choices = new Map<string, ClearanceChoices>();
  for (const policy of new Set([...policies, ...entries.map((entry) => entry.policy)])) {
    // A policy the service no longer holds leaves its entries' own terms.
    const offered = await deps.policyService.json(`/policies/${encodeURIComponent(policy)}/clearance-choices`, { user, absentIfUnknown: true });
    if (offered !== null) {
      choices.set(policy, choicesOf(offered));
    }
  }
  return reply
    .code(status)
    .header('Content-Security-Policy', NO_FRAMING)
    .type('text/html; charset=utf-8')
    .send(renderClearancesPage(user, { entries, derived, policies }, choices, notice, search));
}

function directoryOf(body: unknown): { entries: ClearanceEntry[]; derived: DerivedClearanceEntry[] } {
  const field = (name: string): unknown => (typeof body === 'object' && body !== null && name in body ? (body as Record<string, unknown>)[name] : null); // SAFETY: object checked
  const entries = field('clearances');
  const derived = field('derived');
  if (!Array.isArray(entries) || !entries.every(isClearanceEntry) || !Array.isArray(derived) || !derived.every(isDerivedClearanceEntry)) {
    throw new Error('Unexpected clearance list');
  }
  return { entries, derived };
}

function policyNamesOf(body: unknown): string[] {
  if (!Array.isArray(body)) {
    throw new Error('Unexpected policy list');
  }
  return body.map((policy: unknown) => {
    const name = typeof policy === 'object' && policy !== null && 'name' in policy ? policy.name : null;
    if (typeof name !== 'string') {
      throw new Error('Unexpected policy list');
    }
    return name;
  });
}

// The entry the policy service answers a change with, under that field.
function entryIn(body: unknown, field: 'added' | 'removed'): ClearanceEntry {
  const entry = typeof body === 'object' && body !== null && field in body ? (body as Record<string, unknown>)[field] : null; // SAFETY: object checked
  if (!isClearanceEntry(entry)) {
    throw new Error(`Unexpected clearance ${field}`);
  }
  return entry;
}

function isDerivedClearanceEntry(value: unknown): value is DerivedClearanceEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>; // SAFETY: object checked above
  return (
    ['issuer', 'subject', 'policy', 'derivedFrom', 'classification', 'validFrom', 'validUntil'].every((field) => typeof entry[field] === 'string') && isStringList(entry.categories)
  );
}

function clearanceChangeOf(body: unknown): ClearanceChange {
  if (typeof body !== 'object' || body === null || !('before' in body) || !('after' in body) || !isClearanceEntry(body.before) || !isClearanceEntry(body.after)) {
    throw new Error('Unexpected clearance change');
  }
  return { before: body.before, after: body.after };
}

function termsOf(entry: ClearanceEntry): ClearanceTerms {
  return { classification: entry.classification, categories: entry.categories, validFrom: entry.validFrom, validUntil: entry.validUntil };
}

function isClearanceEntry(value: unknown): value is ClearanceEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>; // SAFETY: object checked above
  return (
    ['id', 'issuer', 'email', 'name', 'policy', 'classification', 'validFrom', 'validUntil'].every((field) => typeof entry[field] === 'string') &&
    (entry.subject === null || typeof entry.subject === 'string') &&
    (entry.nationality === null || typeof entry.nationality === 'string') &&
    isClearanceSource(entry.source) &&
    isStringList(entry.categories)
  );
}

function choicesOf(body: unknown): ClearanceChoices {
  if (typeof body !== 'object' || body === null || !('classifications' in body) || !('categories' in body)) {
    throw new Error('Unexpected clearance choices');
  }
  const { classifications, categories } = body;
  if (!isChoiceList(classifications) || !isChoiceList(categories)) {
    throw new Error('Unexpected clearance choices');
  }
  return { classifications, categories };
}

function isChoiceList(value: unknown): value is ClearanceChoice[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' && item !== null && 'name' in item && typeof item.name === 'string' && 'marking' in item && typeof item.marking === 'string',
    )
  );
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string');
}
