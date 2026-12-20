import { randomUUID } from 'node:crypto';
import type { Clearance, DirectoryEntry, SubjectIdentifier } from '../src/directory/clearance.ts';
import type { Attachment, ClearanceStore } from '../src/directory/store.ts';

// Stands for PostgreSQL: remembers what the service adds, and finds it again.
export class MemoryClearanceStore implements ClearanceStore {
  #entries: DirectoryEntry[] = [];

  get added(): DirectoryEntry[] {
    return this.#entries;
  }

  async prepare(): Promise<void> {}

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
      }
    }
    return added;
  }

  async clearanceOf(person: SubjectIdentifier, policy: string): Promise<DirectoryEntry | null> {
    return this.#entries.find((entry) => entry.issuer === person.issuer && entry.subject === person.subject && entry.policy === policy) ?? null;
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
    return true;
  }

  async close(): Promise<void> {}
}
