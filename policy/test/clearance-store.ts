import { randomUUID } from 'node:crypto';
import type { Clearance, DirectoryEntry, SubjectIdentifier } from '../src/directory/clearance.ts';
import { type ClearanceDerivation, type DerivedChange, type DerivedChangeCause, type DerivedClearance, derivedChangesBetween } from '../src/directory/derived-clearance.ts';
import type { Attachment, ClearanceStore } from '../src/directory/store.ts';

// Stands for PostgreSQL: remembers what the service adds, and finds it again;
// derives a person's clearances anew at every change of an entry attached to
// them, and keeps the changes for the journal.
export class MemoryClearanceStore implements ClearanceStore {
  #entries: DirectoryEntry[] = [];
  #derived: { person: SubjectIdentifier; clearance: DerivedClearance }[] = [];
  #changes: DerivedChange[] = [];
  #lastChange = 0;
  #derive: ClearanceDerivation | null = null;

  get added(): DirectoryEntry[] {
    return this.#entries;
  }

  async prepare(_issuer: string, derive: ClearanceDerivation): Promise<void> {
    this.#derive = derive;
    const people = [
      ...this.#entries.flatMap(({ issuer, subject }) => (subject === null ? [] : [{ issuer, subject }])),
      ...this.#derived.map(({ person }) => person),
    ];
    for (const person of people.filter((one, index) => people.findIndex((other) => samePerson(one, other)) === index)) {
      this.#deriveAnew(person, 'policies');
    }
  }

  // As the PostgreSQL store does, a person holds one entry per policy, by
  // issuer and subject, or by issuer and address while it waits; an entry
  // that names no subject belongs to whoever has the address.
  async addMissing(clearances: Clearance[]): Promise<number> {
    let added = 0;
    for (const clearance of clearances) {
      const held = this.#entries.some(
        (entry) =>
          entry.issuer === clearance.issuer &&
          entry.policy === clearance.policy &&
          ((clearance.subject !== null && entry.subject === clearance.subject) ||
            (entry.email === clearance.email && (clearance.subject === null || entry.subject === null))),
      );
      if (!held) {
        this.#entries.push({ ...clearance, id: randomUUID() });
        added += 1;
        if (clearance.subject !== null) {
          this.#deriveAnew({ issuer: clearance.issuer, subject: clearance.subject }, 'held-clearance');
        }
      }
    }
    return added;
  }

  async clearanceOf(person: SubjectIdentifier, policy: string): Promise<DirectoryEntry | null> {
    return this.#entries.find((entry) => entry.issuer === person.issuer && entry.subject === person.subject && entry.policy === policy) ?? null;
  }

  async derivedOf(person: SubjectIdentifier, policy: string): Promise<DerivedClearance[]> {
    return this.#derived.filter((derived) => samePerson(derived.person, person) && derived.clearance.policy === policy).map(({ clearance }) => clearance);
  }

  async entry(id: string): Promise<DirectoryEntry | null> {
    return this.#entries.find((entry) => entry.id === id) ?? null;
  }

  async pendingOf(issuer: string, email: string): Promise<DirectoryEntry[]> {
    return this.#entries.filter((entry) => entry.issuer === issuer && entry.subject === null && entry.email === email);
  }

  async attach(person: SubjectIdentifier, email: string): Promise<Attachment> {
    const attachment: Attachment = { attached: [], alreadyHeld: [] };
    for (const pending of await this.pendingOf(person.issuer, email)) {
      if ((await this.clearanceOf(person, pending.policy)) !== null) {
        attachment.alreadyHeld.push(pending);
        continue;
      }
      const attached = { ...pending, subject: person.subject };
      this.#entries[this.#entries.indexOf(pending)] = attached;
      attachment.attached.push(attached);
    }
    if (attachment.attached.length > 0) {
      this.#deriveAnew(person, 'held-clearance');
    }
    return attachment;
  }

  async list(search: string | null): Promise<DirectoryEntry[]> {
    const searched = search?.toLowerCase() ?? '';
    return this.#entries.filter((entry) => entry.name.toLowerCase().includes(searched) || entry.email.includes(searched));
  }

  async update(entry: DirectoryEntry): Promise<boolean> {
    const index = this.#entries.findIndex((held) => held.id === entry.id);
    if (index === -1) {
      return false;
    }
    this.#entries[index] = entry;
    if (entry.subject !== null) {
      this.#deriveAnew({ issuer: entry.issuer, subject: entry.subject }, 'held-clearance');
    }
    return true;
  }

  async derivedChanges(limit: number): Promise<DerivedChange[]> {
    return this.#changes.slice(0, limit);
  }

  async forgetDerivedChanges(ids: readonly string[]): Promise<void> {
    this.#changes = this.#changes.filter(({ id }) => !ids.includes(id));
  }

  async close(): Promise<void> {}

  #deriveAnew(person: SubjectIdentifier, cause: DerivedChangeCause): void {
    if (this.#derive === null) {
      throw new Error('The clearance store derives nothing before it is prepared');
    }
    const held = this.#entries.filter((entry) => entry.issuer === person.issuer && entry.subject === person.subject);
    const before = this.#derived.filter((derived) => samePerson(derived.person, person)).map(({ clearance }) => clearance);
    const after = this.#derive(held);
    const changes = derivedChangesBetween(before, after);
    if (changes.length === 0) {
      return;
    }
    this.#derived = [...this.#derived.filter((derived) => !samePerson(derived.person, person)), ...after.map((clearance) => ({ person, clearance }))];
    const [holder] = held;
    for (const change of changes) {
      this.#lastChange += 1;
      this.#changes.push({ id: String(this.#lastChange), ...person, email: holder?.email ?? null, name: holder?.name ?? null, cause, ...change });
    }
  }
}

function samePerson(one: SubjectIdentifier, other: SubjectIdentifier): boolean {
  return one.issuer === other.issuer && one.subject === other.subject;
}
