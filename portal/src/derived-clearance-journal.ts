import type { SubjectIdentifier } from './auth/sessions.ts';
import type { Journal } from './journal.ts';
import type { PolicyService } from './policy-service.ts';

export interface DerivedClearanceJournalDeps {
  policyService: PolicyService;
  // Shared with the policy service, which serves the directory's
  // administration to the portal only.
  administrationSecret: string;
  journal: Pick<Journal, 'record'>;
  // Ends the editing sessions that a clearance letting its person read less
  // excludes them from.
  applyClearanceChange(person: SubjectIdentifier): Promise<void>;
}

// What a derived clearance lets its person read, as the journal keeps it.
interface DerivedTerms {
  // The policy of the clearance it derives from.
  derivedFrom: string;
  classification: string;
  categories: string[];
  validFrom: string;
  validUntil: string;
}

// A change of the clearances derived for a person under one policy, as the
// policy service keeps it until the portal has journaled it.
interface DerivedChange {
  id: string;
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
  policy: string;
  cause: string;
  before: DerivedTerms[];
  after: DerivedTerms[];
}

// The changes of the clearances that the policy service derives through the
// equivalences of SPIFs (ADR 0025) go into the journal, each with its cause,
// a change of a clearance the person holds or of the policies the service
// loads, and apply as a change of a clearance the person holds does: one that
// lets them read less ends the editing sessions it excludes them from. The
// service keeps each change until the portal says it has journaled it.
export class DerivedClearanceJournal {
  readonly #deps: DerivedClearanceJournalDeps;
  #journaling: Promise<void> | null = null;
  #again = false;

  constructor(deps: DerivedClearanceJournalDeps) {
    this.#deps = deps;
  }

  // Journals the changes the service keeps. Asked while it journals, it
  // reads them once more when it is done, for a change made meanwhile.
  async journalChanges(): Promise<void> {
    if (this.#journaling !== null) {
      this.#again = true;
      return this.#journaling;
    }
    this.#journaling = this.#journalAllOnce();
    return this.#journaling;
  }

  // The next request may journal again once this one ends, failed or not.
  async #journalAllOnce(): Promise<void> {
    try {
      await this.#journalAll();
    } finally {
      this.#journaling = null;
    }
  }

  async #journalAll(): Promise<void> {
    do {
      this.#again = false;
      while (await this.#journalSome()) {
        // Each round journals the changes the service gives at once.
      }
    } while (this.#again);
  }

  // Journals the changes the service gives at once, then says so; false
  // when it gives none.
  async #journalSome(): Promise<boolean> {
    const { policyService, administrationSecret, journal } = this.#deps;
    const changes = changesOf(await policyService.json('/directory/derived-changes', { routeSecret: administrationSecret }));
    if (changes.length === 0) {
      return false;
    }
    for (const change of changes) {
      journal.record({
        category: 'clearance',
        level: 'info',
        message: 'Derived clearance changed',
        documentId: null,
        fields: { policy: change.policy, issuer: change.issuer, subject: change.subject, cause: change.cause, before: change.before, after: change.after },
        people: [{ role: 'holder', id: change.subject, name: change.name, email: change.email }],
      });
    }
    // The changes journaled, by their identifiers: one that another person's
    // derivation commits meanwhile may come before them, and stays.
    const journaled = changes.map(({ id }) => encodeURIComponent(id)).join(',');
    const acknowledged = await policyService.call(`/directory/derived-changes?ids=${journaled}`, {
      method: 'DELETE',
      routeSecret: administrationSecret,
    });
    if (!acknowledged.ok) {
      throw new Error(`The policy service answered ${acknowledged.status} when told which changes of derived clearances were journaled`);
    }
    const people = new Map(changes.map(({ issuer, subject }) => [JSON.stringify([issuer, subject]), { issuer, subject }]));
    for (const person of people.values()) {
      await this.#deps.applyClearanceChange(person);
    }
    return true;
  }
}

function changesOf(body: unknown): DerivedChange[] {
  const changes = typeof body === 'object' && body !== null && 'changes' in body ? body.changes : null;
  if (!Array.isArray(changes)) {
    throw new Error('Unexpected changes of derived clearances');
  }
  return changes.map(changeOf);
}

function changeOf(value: unknown): DerivedChange {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Unexpected change of derived clearances');
  }
  const change = value as Record<string, unknown>; // SAFETY: object checked above
  const { id, issuer, subject, email, name, policy, cause, before, after } = change;
  if (
    typeof id !== 'string' ||
    typeof issuer !== 'string' ||
    typeof subject !== 'string' ||
    typeof policy !== 'string' ||
    typeof cause !== 'string' ||
    (email !== null && typeof email !== 'string') ||
    (name !== null && typeof name !== 'string') ||
    !Array.isArray(before) ||
    !Array.isArray(after)
  ) {
    throw new Error('Unexpected change of derived clearances');
  }
  return { id, issuer, subject, email, name, policy, cause, before: before.map(termsOf), after: after.map(termsOf) };
}

function termsOf(value: unknown): DerivedTerms {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Unexpected derived clearance');
  }
  const { derivedFrom, classification, categories, validFrom, validUntil } = value as Record<string, unknown>; // SAFETY: object checked above
  if (
    typeof derivedFrom !== 'string' ||
    typeof classification !== 'string' ||
    typeof validFrom !== 'string' ||
    typeof validUntil !== 'string' ||
    !Array.isArray(categories) ||
    !categories.every((category: unknown) => typeof category === 'string')
  ) {
    throw new Error('Unexpected derived clearance');
  }
  return { derivedFrom, classification, categories, validFrom, validUntil };
}
