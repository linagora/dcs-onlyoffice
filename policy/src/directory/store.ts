import pg from 'pg';
import {
  CLEARANCE_SOURCES,
  type Clearance,
  type ClearanceSource,
  categoryText,
  type DirectoryEntry,
  type HeldCategory,
  heldCategoryOf,
  type SubjectIdentifier,
} from './clearance.ts';
import {
  type ClearanceDerivation,
  type DerivedChange,
  type DerivedChangeCause,
  type DerivedClearance,
  type DerivedEntry,
  derivedChangesBetween,
  derivedOfView,
  derivedView,
  isDerivedChangeCause,
} from './derived-clearance.ts';
import { fieldOf } from './record.ts';

// Where the clearance directory keeps its entries, and the clearances derived
// from them (ADR 0025): every change of an entry attached to a person derives
// their clearances anew, in the same transaction, and keeps each change of
// them until the portal has journaled it.
export interface ClearanceStore {
  // Creates what the store needs, when it is missing, and derives anew, with
  // `derive`, the clearances of everyone it holds entries attached to, as
  // every later change does. The entries a store kept from before it knew
  // issuers, by e-mail address alone, belong to the deployment's issuer, and
  // wait for their person's next sign-in.
  prepare(issuer: string, derive: ClearanceDerivation): Promise<void>;
  // Adds the clearances the store does not hold yet. A person holds an entry
  // under a policy by issuer and subject, or by issuer and e-mail address
  // while it waits; an entry that names no subject belongs to whoever has the
  // address. An entry that exists, possibly changed since by an
  // administrator, stays as it is, and one an administrator removed is not
  // added again.
  addMissing(clearances: Clearance[]): Promise<number>;
  // Adds a clearance that an administrator grants, unless its person holds
  // one under its policy already: null then.
  add(clearance: Clearance): Promise<DirectoryEntry | null>;
  // Removes an entry, by its identifier, unless it is the last of its
  // person, by which the directory knows them.
  remove(id: string): Promise<Removal>;
  // The entry of one person, by the issuer and subject of their identity,
  // under one policy, whatever its validity period.
  clearanceOf(person: SubjectIdentifier, policy: string): Promise<DirectoryEntry | null>;
  // The clearances derived for one person under one policy, whatever their
  // validity period.
  derivedOf(person: SubjectIdentifier, policy: string): Promise<DerivedClearance[]>;
  // The entry the directory gives this identifier, if it holds it.
  entry(id: string): Promise<DirectoryEntry | null>;
  // The pending entries of a person, by issuer and lower-case e-mail address.
  pendingOf(issuer: string, email: string): Promise<DirectoryEntry[]>;
  // Attaches a person's pending entries to their subject, each under a policy
  // they hold no entry under yet; those under a policy they do hold one under
  // keep waiting.
  attach(person: SubjectIdentifier, email: string): Promise<Attachment>;
  // Every entry, or those whose person's name or e-mail address holds the
  // text searched, whatever its case.
  list(search: string | null): Promise<DirectoryEntry[]>;
  // The clearances derived for the people of the entries that `list` gives
  // for the same search.
  listDerived(search: string | null): Promise<DerivedEntry[]>;
  // Replaces the terms, the validity period and the source of an entry, by
  // its identifier; false when the directory no longer holds it.
  update(entry: DirectoryEntry): Promise<boolean>;
  // The changes of derived clearances not journaled yet, oldest first, at
  // most `limit` of them.
  derivedChanges(limit: number): Promise<DerivedChange[]>;
  // Forgets the changes, by their identifiers, that the portal has journaled.
  // Derivations of different people do not wait for each other, so a change
  // may come after a later one the portal has read: it stays.
  forgetDerivedChanges(ids: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

// The entries an attachment attached, as they now are, and those it left
// waiting because their person already holds an entry under their policy.
export interface Attachment {
  attached: DirectoryEntry[];
  alreadyHeld: DirectoryEntry[];
}

// The entry a removal removed, or why it removed none.
export type Removal = { removed: DirectoryEntry } | { refused: 'missing' } | { refused: 'last'; entry: DirectoryEntry };

export interface DatabaseSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

// The stack's setup job creates the schema, owned by the policy service, and
// this role, which OpenTDF's entity resolution logs in with.
const READER_ROLE = 'dcs_directory_reader';

// A person holds one entry per policy: by issuer and subject once attached,
// and, while it waits, by issuer and e-mail address, which an issuer may
// give to more than one of its people.
const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS directory.clearances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text,
  email text NOT NULL,
  policy text NOT NULL,
  name text NOT NULL,
  nationality text,
  classification text NOT NULL,
  categories text[] NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  source text NOT NULL,
  CONSTRAINT clearances_by_subject UNIQUE (issuer, subject, policy)
)`;

const INDEX_PENDING = `
CREATE UNIQUE INDEX IF NOT EXISTS clearances_pending_by_email
ON directory.clearances (issuer, email, policy) WHERE subject IS NULL`;

// Whether the table is the one of a service that knew people by their e-mail
// address alone.
const KNOWS_ISSUERS = `
SELECT FROM pg_attribute
WHERE attrelid = 'directory.clearances'::regclass AND attname = 'issuer' AND NOT attisdropped`;

// Its entries were all read from the seed, which alone created them.
const ADD_ISSUERS = `
ALTER TABLE directory.clearances
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN issuer text,
  ADD COLUMN subject text,
  ADD COLUMN source text NOT NULL DEFAULT 'seed'`;

const GIVE_ISSUER = 'UPDATE directory.clearances SET issuer = $1';

const KEY_BY_ISSUER = `
ALTER TABLE directory.clearances
  ALTER COLUMN issuer SET NOT NULL,
  ALTER COLUMN source DROP DEFAULT,
  DROP CONSTRAINT clearances_pkey,
  ADD PRIMARY KEY (id),
  ADD CONSTRAINT clearances_by_subject UNIQUE (issuer, subject, policy)`;

// A person's derived clearances, one under a policy for each policy of a
// clearance they hold that derives one: those that the person holds no
// clearance under.
const CREATE_DERIVED = `
CREATE TABLE IF NOT EXISTS directory.derived_clearances (
  issuer text NOT NULL,
  subject text NOT NULL,
  policy text NOT NULL,
  derived_from text NOT NULL,
  classification text NOT NULL,
  categories text[] NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  PRIMARY KEY (issuer, subject, policy, derived_from)
)`;

// The changes of derived clearances that the portal has not journaled yet,
// in the order they came.
const CREATE_DERIVED_CHANGES = `
CREATE TABLE IF NOT EXISTS directory.derived_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  email text,
  name text,
  policy text NOT NULL,
  cause text NOT NULL,
  before jsonb NOT NULL,
  after jsonb NOT NULL
)`;

// The entries administrators removed, which the seed does not add again.
const CREATE_REMOVED = `
CREATE TABLE IF NOT EXISTS directory.removed_clearances (
  issuer text NOT NULL,
  subject text,
  email text NOT NULL,
  policy text NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now()
)`;

// OpenTDF only reads the columns an access decision needs, never a person's
// e-mail address, name or nationality, nor where a derived clearance comes
// from. Granting on every start also repairs a changed grant: revoking the
// table's privileges revokes its columns' too.
const GRANT_READER = `
REVOKE ALL ON directory.clearances FROM ${READER_ROLE};
GRANT SELECT (issuer, subject, policy, classification, categories, valid_from, valid_until) ON directory.clearances TO ${READER_ROLE};
REVOKE ALL ON directory.derived_clearances FROM ${READER_ROLE};
GRANT SELECT (issuer, subject, policy, classification, categories, valid_from, valid_until) ON directory.derived_clearances TO ${READER_ROLE}`;

const COLUMNS = 'id, issuer, subject, email, policy, name, nationality, classification, categories, valid_from, valid_until, source';

const ORDER = 'ORDER BY email, policy, issuer';

const SELECT_BY_SUBJECT = `SELECT ${COLUMNS} FROM directory.clearances WHERE issuer = $1 AND subject = $2 AND policy = $3`;

const SELECT_BY_ID = `SELECT ${COLUMNS} FROM directory.clearances WHERE id = $1`;

const SELECT_PENDING = `SELECT ${COLUMNS} FROM directory.clearances WHERE issuer = $1 AND email = $2 AND subject IS NULL ${ORDER}`;

// The text searched holds no wildcard: the backslash, LIKE's escape
// character, escapes any it has.
const SELECT_LIST = `
SELECT ${COLUMNS} FROM directory.clearances
WHERE $1::text IS NULL OR name ILIKE $1 OR email ILIKE $1
${ORDER}`;

// A pending entry under a policy its person holds an entry under keeps
// waiting.
const ATTACH = `
UPDATE directory.clearances AS pending
SET subject = $3
WHERE pending.issuer = $1 AND pending.email = $2 AND pending.subject IS NULL
  AND NOT EXISTS (
    SELECT FROM directory.clearances AS held
    WHERE held.issuer = $1 AND held.subject = $3 AND held.policy = pending.policy)
RETURNING ${COLUMNS}`;

const UPDATE_TERMS = `
UPDATE directory.clearances
SET classification = $2, categories = $3, valid_from = $4, valid_until = $5, source = $6
WHERE id = $1`;

// A seed entry's person holds an entry under its policy when one has their
// issuer and subject, or waits under their issuer and address; an entry that
// names no subject belongs to whoever has the address, attached or not. The
// removal of an entry names its person the same way.
const SAME_PERSON = (table: string): string => `
  ${table}.issuer = $1 AND ${table}.policy = $4
  AND (${table}.subject = $2 OR (${table}.email = $3 AND ($2 IS NULL OR ${table}.subject IS NULL)))`;

const INSERT_ENTRY = `
INSERT INTO directory.clearances (issuer, subject, email, policy, name, nationality, classification, categories, valid_from, valid_until, source)
SELECT $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text[], $9::timestamptz, $10::timestamptz, $11::text
WHERE NOT EXISTS (SELECT FROM directory.clearances AS held WHERE ${SAME_PERSON('held')})`;

const INSERT_MISSING = `
${INSERT_ENTRY}
  AND NOT EXISTS (SELECT FROM directory.removed_clearances AS removed WHERE ${SAME_PERSON('removed')})
ON CONFLICT DO NOTHING`;

const INSERT_ADDED = `
${INSERT_ENTRY}
ON CONFLICT DO NOTHING
RETURNING ${COLUMNS}`;

const SELECT_FOR_REMOVAL = `SELECT ${COLUMNS} FROM directory.clearances WHERE id = $1 FOR UPDATE`;

// The other entries of the person of an entry: under their issuer and
// subject once attached, under their issuer and address while it waits.
const COUNT_OTHERS = `
SELECT count(*) AS others FROM directory.clearances
WHERE issuer = $1 AND id <> $4 AND ((subject = $2) OR ($2 IS NULL AND subject IS NULL AND email = $3))`;

const DELETE_ENTRY = 'DELETE FROM directory.clearances WHERE id = $1';

const INSERT_REMOVED = 'INSERT INTO directory.removed_clearances (issuer, subject, email, policy) VALUES ($1, $2, $3, $4)';

// The identifiers the store gives, which PostgreSQL writes in lower case; it
// refuses to compare a uuid with anything else.
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SELECT_ATTACHED = `SELECT ${COLUMNS} FROM directory.clearances WHERE issuer = $1 AND subject = $2 ${ORDER}`;

const DERIVED_COLUMNS = 'policy, derived_from, classification, categories, valid_from, valid_until';

const SELECT_DERIVED = `SELECT ${DERIVED_COLUMNS} FROM directory.derived_clearances WHERE issuer = $1 AND subject = $2 ORDER BY policy, derived_from`;

const SELECT_DERIVED_UNDER = `SELECT ${DERIVED_COLUMNS} FROM directory.derived_clearances WHERE issuer = $1 AND subject = $2 AND policy = $3 ORDER BY derived_from`;

const DELETE_DERIVED = 'DELETE FROM directory.derived_clearances WHERE issuer = $1 AND subject = $2';

const INSERT_DERIVED = `
INSERT INTO directory.derived_clearances (issuer, subject, policy, derived_from, classification, categories, valid_from, valid_until)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

const INSERT_CHANGE = `
INSERT INTO directory.derived_changes (issuer, subject, email, name, policy, cause, before, after)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

// Everyone the directory holds entries attached to, or derived clearances of.
const SELECT_PEOPLE = `
SELECT issuer, subject FROM directory.clearances WHERE subject IS NOT NULL
UNION SELECT issuer, subject FROM directory.derived_clearances
ORDER BY issuer, subject`;

// The derived clearances of the people whose entries SELECT_LIST gives.
const SELECT_LIST_DERIVED = `
SELECT derived.issuer, derived.subject, ${DERIVED_COLUMNS.split(', ')
  .map((column) => `derived.${column}`)
  .join(', ')}
FROM directory.derived_clearances AS derived
WHERE EXISTS (
  SELECT FROM directory.clearances AS held
  WHERE held.issuer = derived.issuer AND held.subject = derived.subject
    AND ($1::text IS NULL OR held.name ILIKE $1 OR held.email ILIKE $1))
ORDER BY derived.issuer, derived.subject, derived.policy, derived.derived_from`;

const SELECT_CHANGES = `
SELECT id, issuer, subject, email, name, policy, cause, before, after
FROM directory.derived_changes ORDER BY id LIMIT $1`;

const DELETE_CHANGES = 'DELETE FROM directory.derived_changes WHERE id = ANY($1::bigint[])';

// The identifiers of changes, which the driver gives as text.
const CHANGE_ID_PATTERN = /^\d{1,18}$/;

// Derivations of one person's clearances come one at a time: each reads the
// entries that those before it left.
const LOCK_PERSON = "SELECT pg_advisory_xact_lock(hashtextextended($1::text || ' ' || $2::text, 0))";

export class PostgresClearanceStore implements ClearanceStore {
  #pool: pg.Pool;
  #derive: ClearanceDerivation | null = null;

  constructor(settings: DatabaseSettings) {
    this.#pool = new pg.Pool(settings);
  }

  // The table of a service that knew people by e-mail address alone changes
  // at once, whole or not at all.
  async prepare(issuer: string, derive: ClearanceDerivation): Promise<void> {
    this.#derive = derive;
    await this.#transaction(async (client) => {
      await client.query(CREATE_TABLE);
      if ((await client.query(KNOWS_ISSUERS)).rowCount === 0) {
        await client.query(ADD_ISSUERS);
        await client.query(GIVE_ISSUER, [issuer]);
        await client.query(KEY_BY_ISSUER);
      }
      await client.query(INDEX_PENDING);
      await client.query(CREATE_DERIVED);
      await client.query(CREATE_DERIVED_CHANGES);
      await client.query(CREATE_REMOVED);
    });
    await this.#pool.query(GRANT_READER);
    const people: unknown[] = (await this.#pool.query(SELECT_PEOPLE)).rows;
    for (const person of people.map(personOfRow)) {
      await this.#transaction(async (client) => this.#derivedAnew(client, person, 'policies'));
    }
  }

  // The clearances of a seed come at once, each person's derived anew once.
  async addMissing(clearances: Clearance[]): Promise<number> {
    return this.#transaction(async (client) => {
      let added = 0;
      const people: SubjectIdentifier[] = [];
      for (const clearance of clearances) {
        const inserted = (await client.query(INSERT_MISSING, entryValues(clearance))).rowCount ?? 0;
        added += inserted;
        if (inserted > 0 && clearance.subject !== null) {
          people.push({ issuer: clearance.issuer, subject: clearance.subject });
        }
      }
      for (const person of distinctPeople(people)) {
        await this.#derivedAnew(client, person, 'held-clearance');
      }
      return added;
    });
  }

  async add(clearance: Clearance): Promise<DirectoryEntry | null> {
    return this.#transaction(async (client) => {
      const rows: unknown[] = (await client.query(INSERT_ADDED, entryValues(clearance))).rows;
      const [added] = rows.map(entryOfRow);
      if (added === undefined) {
        return null;
      }
      if (added.subject !== null) {
        await this.#derivedAnew(client, { issuer: added.issuer, subject: added.subject }, 'held-clearance');
      }
      return added;
    });
  }

  async remove(id: string): Promise<Removal> {
    if (!ID_PATTERN.test(id)) {
      return { refused: 'missing' };
    }
    return this.#transaction(async (client): Promise<Removal> => {
      const rows: unknown[] = (await client.query(SELECT_FOR_REMOVAL, [id])).rows;
      const [entry] = rows.map(entryOfRow);
      if (entry === undefined) {
        return { refused: 'missing' };
      }
      if (entry.subject !== null) {
        await client.query(LOCK_PERSON, [entry.issuer, entry.subject]);
      }
      const others = fieldOf((await client.query(COUNT_OTHERS, [entry.issuer, entry.subject, entry.email, entry.id])).rows[0], 'others');
      // The driver gives a bigint as text.
      if (others === '0') {
        return { refused: 'last', entry };
      }
      await client.query(DELETE_ENTRY, [entry.id]);
      await client.query(INSERT_REMOVED, [entry.issuer, entry.subject, entry.email, entry.policy]);
      if (entry.subject !== null) {
        await this.#derivedAnew(client, { issuer: entry.issuer, subject: entry.subject }, 'held-clearance');
      }
      return { removed: entry };
    });
  }

  async clearanceOf(person: SubjectIdentifier, policy: string): Promise<DirectoryEntry | null> {
    return this.#one(SELECT_BY_SUBJECT, [person.issuer, person.subject, policy]);
  }

  async derivedOf(person: SubjectIdentifier, policy: string): Promise<DerivedClearance[]> {
    const rows: unknown[] = (await this.#pool.query(SELECT_DERIVED_UNDER, [person.issuer, person.subject, policy])).rows;
    return rows.map(derivedOfRow);
  }

  async entry(id: string): Promise<DirectoryEntry | null> {
    return ID_PATTERN.test(id) ? this.#one(SELECT_BY_ID, [id]) : null;
  }

  async pendingOf(issuer: string, email: string): Promise<DirectoryEntry[]> {
    return this.#all(SELECT_PENDING, [issuer, email]);
  }

  async attach(person: SubjectIdentifier, email: string): Promise<Attachment> {
    return this.#transaction(async (client) => {
      const attached = await client.query(ATTACH, [person.issuer, email, person.subject]);
      const waiting = await client.query(SELECT_PENDING, [person.issuer, email]);
      const rows = (result: pg.QueryResult): unknown[] => result.rows;
      if ((attached.rowCount ?? 0) > 0) {
        await this.#derivedAnew(client, person, 'held-clearance');
      }
      return { attached: rows(attached).map(entryOfRow), alreadyHeld: rows(waiting).map(entryOfRow) };
    });
  }

  async list(search: string | null): Promise<DirectoryEntry[]> {
    return this.#all(SELECT_LIST, [searchPattern(search)]);
  }

  async listDerived(search: string | null): Promise<DerivedEntry[]> {
    const rows: unknown[] = (await this.#pool.query(SELECT_LIST_DERIVED, [searchPattern(search)])).rows;
    return rows.map((row) => ({ ...personOfRow(row), ...derivedOfRow(row) }));
  }

  async update(entry: DirectoryEntry): Promise<boolean> {
    if (!ID_PATTERN.test(entry.id)) {
      return false;
    }
    return this.#transaction(async (client) => {
      const result = await client.query(UPDATE_TERMS, [
        entry.id,
        entry.classification,
        entry.categories.map(categoryText),
        entry.validFrom,
        entry.validUntil,
        entry.source,
      ]);
      const updated = (result.rowCount ?? 0) > 0;
      if (updated && entry.subject !== null) {
        await this.#derivedAnew(client, { issuer: entry.issuer, subject: entry.subject }, 'held-clearance');
      }
      return updated;
    });
  }

  async derivedChanges(limit: number): Promise<DerivedChange[]> {
    const rows: unknown[] = (await this.#pool.query(SELECT_CHANGES, [limit])).rows;
    return rows.map(changeOfRow);
  }

  async forgetDerivedChanges(ids: readonly string[]): Promise<void> {
    const known = ids.filter((id) => CHANGE_ID_PATTERN.test(id));
    if (known.length > 0) {
      await this.#pool.query(DELETE_CHANGES, [known]);
    }
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }

  async #one(sql: string, values: unknown[]): Promise<DirectoryEntry | null> {
    const [entry] = await this.#all(sql, values);
    return entry ?? null;
  }

  async #all(sql: string, values: unknown[]): Promise<DirectoryEntry[]> {
    const result = await this.#pool.query(sql, values);
    const rows: unknown[] = result.rows;
    return rows.map(entryOfRow);
  }

  // Derives the person's clearances anew from the entries attached to them,
  // and keeps the changes, under each policy, for the journal.
  async #derivedAnew(client: pg.PoolClient, person: SubjectIdentifier, cause: DerivedChangeCause): Promise<void> {
    if (this.#derive === null) {
      throw new Error('The clearance store derives nothing before it is prepared');
    }
    await client.query(LOCK_PERSON, [person.issuer, person.subject]);
    const heldRows: unknown[] = (await client.query(SELECT_ATTACHED, [person.issuer, person.subject])).rows;
    const derivedRows: unknown[] = (await client.query(SELECT_DERIVED, [person.issuer, person.subject])).rows;
    const held = heldRows.map(entryOfRow);
    const after = this.#derive(held);
    const changes = derivedChangesBetween(derivedRows.map(derivedOfRow), after);
    if (changes.length === 0) {
      return;
    }
    await client.query(DELETE_DERIVED, [person.issuer, person.subject]);
    for (const derived of after) {
      await client.query(INSERT_DERIVED, [
        person.issuer,
        person.subject,
        derived.policy,
        derived.derivedFrom,
        derived.classification,
        derived.categories.map(categoryText),
        derived.validFrom,
        derived.validUntil,
      ]);
    }
    const [holder] = held;
    for (const change of changes) {
      await client.query(INSERT_CHANGE, [
        person.issuer,
        person.subject,
        holder?.email ?? null,
        holder?.name ?? null,
        change.policy,
        cause,
        JSON.stringify(change.before.map(derivedView)),
        JSON.stringify(change.after.map(derivedView)),
      ]);
    }
  }

  async #transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

// The values of INSERT_ENTRY.
function entryValues(clearance: Clearance): unknown[] {
  return [
    clearance.issuer,
    clearance.subject,
    clearance.email,
    clearance.policy,
    clearance.name,
    clearance.nationality,
    clearance.classification,
    clearance.categories.map(categoryText),
    clearance.validFrom,
    clearance.validUntil,
    clearance.source,
  ];
}

// Each person once, in the order in which their derivations take their locks.
export function distinctPeople(people: readonly SubjectIdentifier[]): SubjectIdentifier[] {
  const byKey = new Map(people.map((person) => [JSON.stringify([person.issuer, person.subject]), person]));
  return [...byKey.keys()].sort().map((key) => byKey.get(key)).filter((person): person is SubjectIdentifier => person !== undefined);
}

// The pattern of SELECT_LIST and SELECT_LIST_DERIVED for the text searched.
function searchPattern(search: string | null): string | null {
  return search === null ? null : `%${search.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

// The driver gives identifiers as text, timestamps as dates and arrays as
// arrays; anything else means the table is not the one the service created.
function entryOfRow(row: unknown): DirectoryEntry {
  const column = (name: string): unknown => fieldOf(row, name);
  const text = (name: string): string => {
    const value = column(name);
    if (typeof value !== 'string') {
      throw new Error(`directory.clearances has no text in ${name}`);
    }
    return value;
  };
  const optionalText = (name: string): string | null => {
    const value = column(name);
    return typeof value === 'string' ? value : null;
  };
  const date = (name: string): Date => {
    const value = column(name);
    if (!(value instanceof Date)) {
      throw new Error(`directory.clearances has no timestamp in ${name}`);
    }
    return value;
  };
  const categoryTexts = column('categories');
  const categories = Array.isArray(categoryTexts)
    ? categoryTexts.map((category: unknown) => (typeof category === 'string' ? heldCategoryOf(category) : null))
    : null;
  if (categories === null || categories.some((category) => category === null)) {
    throw new Error('directory.clearances holds categories it cannot read');
  }
  return {
    id: text('id'),
    issuer: text('issuer'),
    subject: optionalText('subject'),
    email: text('email'),
    name: text('name'),
    nationality: optionalText('nationality'),
    policy: text('policy'),
    classification: text('classification'),
    categories: categories.filter((category): category is HeldCategory => category !== null),
    validFrom: date('valid_from'),
    validUntil: date('valid_until'),
    source: sourceOf(text('source')),
  };
}

function personOfRow(row: unknown): SubjectIdentifier {
  const issuer = fieldOf(row, 'issuer');
  const subject = fieldOf(row, 'subject');
  if (typeof issuer !== 'string' || typeof subject !== 'string') {
    throw new Error('directory.derived_clearances names no issuer and subject');
  }
  return { issuer, subject };
}

function derivedOfRow(row: unknown): DerivedClearance {
  const text = (name: string): string => {
    const value = fieldOf(row, name);
    if (typeof value !== 'string') {
      throw new Error(`directory.derived_clearances has no text in ${name}`);
    }
    return value;
  };
  const date = (name: string): Date => {
    const value = fieldOf(row, name);
    if (!(value instanceof Date)) {
      throw new Error(`directory.derived_clearances has no timestamp in ${name}`);
    }
    return value;
  };
  const categoryTexts = fieldOf(row, 'categories');
  const categories = Array.isArray(categoryTexts) ? categoryTexts.map((category: unknown) => (typeof category === 'string' ? heldCategoryOf(category) : null)) : null;
  if (categories === null || categories.some((category) => category === null)) {
    throw new Error('directory.derived_clearances holds categories it cannot read');
  }
  return {
    policy: text('policy'),
    derivedFrom: text('derived_from'),
    classification: text('classification'),
    categories: categories.filter((category): category is HeldCategory => category !== null),
    validFrom: date('valid_from'),
    validUntil: date('valid_until'),
  };
}

function changeOfRow(row: unknown): DerivedChange {
  const field = (name: string): unknown => fieldOf(row, name);
  const [id, issuer, subject, policy, cause] = ['id', 'issuer', 'subject', 'policy', 'cause'].map(field);
  const optionalText = (name: string): string | null => {
    const value = field(name);
    return typeof value === 'string' ? value : null;
  };
  const clearancesIn = (name: string): DerivedClearance[] => {
    const value = field(name);
    if (!Array.isArray(value)) {
      throw new Error(`directory.derived_changes holds no list in ${name}`);
    }
    return value.map(derivedOfView);
  };
  if (typeof id !== 'string' || typeof issuer !== 'string' || typeof subject !== 'string' || typeof policy !== 'string' || typeof cause !== 'string' || !isDerivedChangeCause(cause)) {
    throw new Error('directory.derived_changes holds a change it cannot read');
  }
  return { id, issuer, subject, email: optionalText('email'), name: optionalText('name'), policy, cause, before: clearancesIn('before'), after: clearancesIn('after') };
}

function sourceOf(text: string): ClearanceSource {
  const source = CLEARANCE_SOURCES.find((known) => known === text);
  if (source === undefined) {
    throw new Error(`directory.clearances holds an entry of an unknown source, ${text}`);
  }
  return source;
}
