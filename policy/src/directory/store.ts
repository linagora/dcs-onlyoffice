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
import { fieldOf } from './record.ts';

// Where the clearance directory keeps its entries.
export interface ClearanceStore {
  // Creates what the store needs, when it is missing. The entries a store
  // kept from before it knew issuers, by e-mail address alone, belong to the
  // deployment's issuer, and wait for their person's next sign-in.
  prepare(issuer: string): Promise<void>;
  // Adds the clearances the store does not hold yet. A person holds an entry
  // under a policy by issuer and subject, or by issuer and e-mail address
  // while it waits; an entry that names no subject belongs to whoever has the
  // address. An entry that exists, possibly changed since by an
  // administrator, stays as it is.
  addMissing(clearances: Clearance[]): Promise<number>;
  // The entry of one person, by the issuer and subject of their identity,
  // under one policy, whatever its validity period.
  clearanceOf(person: SubjectIdentifier, policy: string): Promise<DirectoryEntry | null>;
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
  // Replaces the terms, the validity period and the source of an entry, by
  // its identifier; false when the directory no longer holds it.
  update(entry: DirectoryEntry): Promise<boolean>;
  close(): Promise<void>;
}

// The entries an attachment attached, as they now are, and those it left
// waiting because their person already holds an entry under their policy.
export interface Attachment {
  attached: DirectoryEntry[];
  alreadyHeld: DirectoryEntry[];
}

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

// OpenTDF only reads the columns an access decision needs, never a person's
// e-mail address, name or nationality. Granting on every start also repairs a
// changed grant: revoking the table's privileges revokes its columns' too.
const GRANT_READER = `
REVOKE ALL ON directory.clearances FROM ${READER_ROLE};
GRANT SELECT (issuer, subject, policy, classification, categories, valid_from, valid_until) ON directory.clearances TO ${READER_ROLE}`;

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
// names no subject belongs to whoever has the address, attached or not.
const INSERT_MISSING = `
INSERT INTO directory.clearances (issuer, subject, email, policy, name, nationality, classification, categories, valid_from, valid_until, source)
SELECT $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text[], $9::timestamptz, $10::timestamptz, $11::text
WHERE NOT EXISTS (
  SELECT FROM directory.clearances AS held
  WHERE held.issuer = $1 AND held.policy = $4
    AND (held.subject = $2 OR (held.email = $3 AND ($2 IS NULL OR held.subject IS NULL))))
ON CONFLICT DO NOTHING`;

// The identifiers the store gives, which PostgreSQL writes in lower case; it
// refuses to compare a uuid with anything else.
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class PostgresClearanceStore implements ClearanceStore {
  #pool: pg.Pool;

  constructor(settings: DatabaseSettings) {
    this.#pool = new pg.Pool(settings);
  }

  // The table of a service that knew people by e-mail address alone changes
  // at once, whole or not at all.
  async prepare(issuer: string): Promise<void> {
    await this.#transaction(async (client) => {
      await client.query(CREATE_TABLE);
      if ((await client.query(KNOWS_ISSUERS)).rowCount === 0) {
        await client.query(ADD_ISSUERS);
        await client.query(GIVE_ISSUER, [issuer]);
        await client.query(KEY_BY_ISSUER);
      }
      await client.query(INDEX_PENDING);
    });
    await this.#pool.query(GRANT_READER);
  }

  async addMissing(clearances: Clearance[]): Promise<number> {
    let added = 0;
    for (const clearance of clearances) {
      const result = await this.#pool.query(INSERT_MISSING, [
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
      ]);
      added += result.rowCount ?? 0;
    }
    return added;
  }

  async clearanceOf(person: SubjectIdentifier, policy: string): Promise<DirectoryEntry | null> {
    return this.#one(SELECT_BY_SUBJECT, [person.issuer, person.subject, policy]);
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
      return { attached: rows(attached).map(entryOfRow), alreadyHeld: rows(waiting).map(entryOfRow) };
    });
  }

  async list(search: string | null): Promise<DirectoryEntry[]> {
    const pattern = search === null ? null : `%${search.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    return this.#all(SELECT_LIST, [pattern]);
  }

  async update(entry: DirectoryEntry): Promise<boolean> {
    if (!ID_PATTERN.test(entry.id)) {
      return false;
    }
    const result = await this.#pool.query(UPDATE_TERMS, [
      entry.id,
      entry.classification,
      entry.categories.map(categoryText),
      entry.validFrom,
      entry.validUntil,
      entry.source,
    ]);
    return (result.rowCount ?? 0) > 0;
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

function sourceOf(text: string): ClearanceSource {
  const source = CLEARANCE_SOURCES.find((known) => known === text);
  if (source === undefined) {
    throw new Error(`directory.clearances holds an entry of an unknown source, ${text}`);
  }
  return source;
}
