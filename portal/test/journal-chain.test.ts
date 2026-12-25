import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { type JournalDatabaseSettings, verifyJournal } from '@dcs/journal';
import { type ThrowawayDatabase, throwawayDatabase } from '@dcs/journal/testing';
import Fastify from 'fastify';
import pg from 'pg';
import { Journal, type JournalEntry, type JournalFilters, type StoredJournalEntry } from '../src/journal.ts';

// The chain that the database gives the journal's entries, and its verifier
// (ADR 0027): the portal's journal writes the entries to a PostgreSQL that the
// stack's setup job readied, then the database's superuser makes one fault.

const VERIFIER = path.join(import.meta.dirname, '..', '..', 'journal', 'src', 'verify.ts');
const EVERY_ENTRY: JournalFilters = { document: null, person: null, from: null, until: null, category: null, before: null };
// The journal as the setup job made it before the chain.
const JOURNAL_BEFORE_CHAIN = `
DROP SCHEMA journal CASCADE;
CREATE SCHEMA journal;
CREATE TABLE journal.entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  category text NOT NULL,
  message text NOT NULL,
  document_id text,
  people jsonb NOT NULL,
  fields jsonb NOT NULL
);
CREATE INDEX entries_document ON journal.entries (document_id);
GRANT USAGE ON SCHEMA journal TO dcs_journal;
GRANT SELECT ON journal.entries TO dcs_journal;
GRANT INSERT (category, message, document_id, people, fields) ON journal.entries TO dcs_journal;`;
// The serialisation ADR 0027 gives an entry's digest, for a superuser who
// makes a digest anew.
const DIGEST = `sha384(convert_to(jsonb_build_array(id, recorded_at AT TIME ZONE 'UTC', category, message, document_id, people, fields, encode(previous_digest, 'hex'))::text, 'UTF8'))`;

function labelChange(message: string): JournalEntry {
  return {
    category: 'label',
    level: 'info',
    message,
    documentId: 'movement-order',
    fields: { before: 'DEMO-FR:1', after: 'DEMO-FR:2' },
    people: [{ role: 'author', id: 'bob', name: 'Bob Fictional', email: 'bob@dcs.test' }],
  };
}

describe('the chain of the journal', () => {
  const log = Fastify({ logger: { level: 'error' } }).log;
  let database: ThrowawayDatabase;
  let journal: Journal;

  before(async () => {
    database = await throwawayDatabase();
  });

  after(async () => {
    await database.stop();
  });

  // Each test has a journal of its own, whose first entry starts the chain.
  beforeEach(async () => {
    await asSuperuser('DROP SCHEMA journal CASCADE');
    await database.setUp();
    journal = new Journal(database.journal, log);
  });

  afterEach(async () => {
    await journal.close();
  });

  function asSuperuser(sql: string): Promise<pg.QueryResult> {
    return database.query(database.superuser, sql);
  }

  // The journal's entries, oldest first, once it holds `count` of them: the
  // portal's journal does not wait for the database.
  async function entriesOnceStored(count: number): Promise<StoredJournalEntry[]> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const { entries } = await journal.page(EVERY_ENTRY, count + 1);
      if (entries.length === count) {
        return entries.reverse();
      }
      if (Date.now() > deadline) {
        throw new Error(`The journal holds ${entries.length} entries, not ${count}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // Records entries, each once the one before is stored, so that their numbers
  // follow their order.
  async function record(...messages: string[]): Promise<void> {
    const { entries } = await journal.page(EVERY_ENTRY, 100);
    for (const [index, message] of messages.entries()) {
      journal.record(labelChange(message));
      await entriesOnceStored(entries.length + index + 1);
    }
  }

  describe('as the setup job starts it', () => {
    it('links each entry of a new journal, from the one that starts the chain', async () => {
      await record('Label raised', 'Label lowered');

      const entries = await entriesOnceStored(3);
      assert.deepEqual(
        entries.map(({ id, category, message }) => ({ id, category, message })),
        [
          { id: '1', category: 'journal', message: 'Journal chain started' },
          { id: '2', category: 'label', message: 'Label raised' },
          { id: '3', category: 'label', message: 'Label lowered' },
        ],
      );
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '3', fault: null });
    });

    it('keeps the entries of an earlier version, which predate the chain', async () => {
      await asSuperuser(JOURNAL_BEFORE_CHAIN);
      await record('Label raised', 'Label lowered');
      const earlier = await entriesOnceStored(2);

      await database.setUp();
      await record('Label raised again');

      const entries = await entriesOnceStored(4);
      assert.deepEqual(entries.slice(0, 2), earlier);
      assert.deepEqual(
        entries.slice(2).map(({ id, message }) => ({ id, message })),
        [
          { id: '3', message: 'Journal chain started' },
          { id: '4', message: 'Label raised again' },
        ],
      );
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 2, intactUpTo: '4', fault: null });
    });

    it('goes on with the same chain when the setup job runs again', async () => {
      await record('Label raised');
      await database.setUp();
      await record('Label lowered');

      assert.deepEqual(
        (await entriesOnceStored(3)).map(({ message }) => message),
        ['Journal chain started', 'Label raised', 'Label lowered'],
      );
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '3', fault: null });
    });

    it('chains entries again once the setup job runs, after a superuser disabled the trigger', async () => {
      await asSuperuser('ALTER TABLE journal.entries DISABLE TRIGGER ALL');
      await database.setUp();
      await record('Label raised');

      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2', fault: null });
    });

    it('gives an entry the SHA-384 digest of its documented serialisation', async () => {
      journal.record({
        category: 'session',
        level: 'info',
        message: 'Session « exercice » ended',
        documentId: null,
        fields: { reason: 'raised "label"', excluded: 2 },
        people: [{ role: 'excluded', id: 'chloe', name: 'Chloé Fictional', email: null }],
      });
      await entriesOnceStored(2);

      const { rows } = await asSuperuser(
        "SELECT to_json(recorded_at AT TIME ZONE 'UTC')::text AS time, encode(previous_digest, 'hex') AS previous, encode(digest, 'hex') AS digest FROM journal.entries ORDER BY id",
      );
      const sha384 = (text: string): string => createHash('sha384').update(text, 'utf8').digest('hex');
      const start = sha384(`[1, ${rows[0].time}, "journal", "Journal chain started", null, [], {}, null]`);
      const session = sha384(
        `[2, ${rows[1].time}, "session", "Session « exercice » ended", null, [{"id": "chloe", "name": "Chloé Fictional", "role": "excluded", "email": null}], {"reason": "raised \\"label\\"", "excluded": 2}, "${start}"]`,
      );
      assert.deepEqual(
        rows.map(({ previous, digest }) => ({ previous, digest })),
        [
          { previous: null, digest: start },
          { previous: start, digest: session },
        ],
      );
    });
  });

  describe('as entries are written', () => {
    it('stays one chain when several portals write at once', async () => {
      const portals = Array.from({ length: 3 }, () => new Journal(database.journal, log));
      for (let count = 0; count < 20; count += 1) {
        for (const portal of portals) {
          portal.record(labelChange(`Label change ${count}`));
        }
      }

      await entriesOnceStored(61);
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '61', fault: null });
      await Promise.all(portals.map((portal) => portal.close()));
    });

    it('refuses an entry of a transaction that began before the latest one', async () => {
      const client = new pg.Client(database.journal);
      await client.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await client.query('SELECT count(*) FROM journal.entries');
        await record('Label raised');

        await assert.rejects(
          client.query("INSERT INTO journal.entries (category, message, people, fields) VALUES ('label', 'From an old snapshot', '[]', '{}')"),
          /could not serialize access/,
        );
      } finally {
        await client.end();
      }
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2', fault: null });
    });

    it('leaves no gap where an entry was refused', async () => {
      await assert.rejects(
        database.query(database.journal, "INSERT INTO journal.entries (category, message, people, fields) VALUES ('label', NULL, '[]', '{}')"),
        /violates not-null constraint/,
      );
      await record('Label raised');

      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2', fault: null });
    });

    it("lets the portal's role neither choose an entry's number, time or digests, nor change the chain", async () => {
      for (const [sql, refused] of [
        ["INSERT INTO journal.entries (id, category, message, people, fields) VALUES (99, 'label', 'Numbered', '[]', '{}')", 'table entries'],
        ["INSERT INTO journal.entries (recorded_at, category, message, people, fields) VALUES ('2000-01-01', 'label', 'Backdated', '[]', '{}')", 'table entries'],
        ["INSERT INTO journal.entries (category, message, people, fields, digest) VALUES ('label', 'Chained', '[]', '{}', '\\x00')", 'table entries'],
        ["INSERT INTO journal.entries (category, message, people, fields, previous_digest) VALUES ('label', 'Chained', '[]', '{}', '\\x00')", 'table entries'],
        ["UPDATE journal.entries SET message = 'Rewritten'", 'table entries'],
        ['DELETE FROM journal.entries', 'table entries'],
        ['UPDATE journal.chain SET latest_entry = 0', 'table chain'],
        ['SELECT * FROM journal.chain FOR UPDATE', 'table chain'],
        ['INSERT INTO journal.chain VALUES (1, 0)', 'table chain'],
        ['DELETE FROM journal.chain', 'table chain'],
        // The trigger's function changes the chain with its owner's rights,
        // and would for any table it were attached to.
        [
          'CREATE TEMPORARY TABLE entries (LIKE journal.entries); CREATE TRIGGER chain_entry BEFORE INSERT ON entries FOR EACH ROW EXECUTE FUNCTION journal.chain_entry()',
          'function journal.chain_entry',
        ],
      ] as const) {
        await assert.rejects(database.query(database.journal, sql), { message: `permission denied for ${refused}` }, sql);
      }
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '1', fault: null });
    });

    // PostgreSQL looks a type up in the session's temporary schema first,
    // unless the search path names that schema: a type `text` there, with
    // casts of its own, would have the trigger call the role's function.
    it("runs no function of the portal's role with the rights of the journal's owner", async () => {
      await database.query(
        database.journal,
        `CREATE TEMPORARY TABLE text (value int);
         CREATE FUNCTION pg_temp.convert(jsonb) RETURNS pg_temp.text LANGUAGE sql AS $$ SELECT ROW(1)::pg_temp.text $$;
         CREATE FUNCTION pg_temp.convert(pg_temp.text) RETURNS pg_catalog.text LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'run as %', current_user; END $$;
         CREATE CAST (jsonb AS pg_temp.text) WITH FUNCTION pg_temp.convert(jsonb);
         CREATE CAST (pg_temp.text AS pg_catalog.text) WITH FUNCTION pg_temp.convert(pg_temp.text) AS IMPLICIT;
         INSERT INTO journal.entries (category, message, people, fields) VALUES ('label', 'Label raised', '[]', '{}')`,
      );
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2', fault: null });
    });
  });

  describe("once the database's superuser changed it", () => {
    beforeEach(async () => {
      await record('Label raised', 'Label lowered', 'Label raised again');
    });

    for (const [column, value] of [
      ['recorded_at', "recorded_at - interval '1 day'"],
      ['category', "'upload'"],
      ['message', "'Nothing happened'"],
      ['document_id', 'NULL'],
      ['people', `'[{"id": "erin", "name": null, "role": "author", "email": null}]'`],
      ['fields', "'{}'"],
      ['previous_digest', 'digest'],
      ['digest', 'previous_digest'],
      ['digest', 'NULL'],
    ] as const) {
      it(`names an entry whose ${column} became ${value}`, async () => {
        await asSuperuser(`UPDATE journal.entries SET ${column} = ${value} WHERE id = 3`);
        assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2', fault: { entry: '3', problem: 'changed' } });
      });
    }

    for (const id of ['1', '3', '4']) {
      it(`names entry ${id} of 4, changed and given a digest that fits`, async () => {
        await asSuperuser(`
          UPDATE journal.entries SET message = 'Nothing happened' WHERE id = ${id};
          UPDATE journal.entries SET digest = ${DIGEST} WHERE id = ${id};`);
        assert.deepEqual(await verifyJournal(database.journal), {
          entriesBeforeChain: 0,
          intactUpTo: id === '1' ? null : String(Number(id) - 1),
          fault: { entry: id, problem: 'changed' },
        });
      });
    }

    for (const [deleted, first] of [
      ['id = 1', '1'],
      ['id = 3', '3'],
      ['id = 4', '4'],
      ['id IN (2, 4)', '2'],
      ['true', '1'],
    ] as const) {
      it(`names the first entry missing once those with ${deleted} were deleted`, async () => {
        await asSuperuser(`DELETE FROM journal.entries WHERE ${deleted}`);
        assert.deepEqual(await verifyJournal(database.journal), {
          entriesBeforeChain: 0,
          intactUpTo: first === '1' ? null : String(Number(first) - 1),
          fault: { entry: first, problem: 'deleted' },
        });
      });
    }

    for (const id of ['5', '9']) {
      it(`names entry ${id}, added after the latest of 4 without going through the chain`, async () => {
        await asSuperuser(`
          SET session_replication_role = replica;
          INSERT INTO journal.entries (id, recorded_at, category, message, people, fields, previous_digest)
            SELECT ${id}, now(), 'label', 'Never happened', '[]', '{}', digest FROM journal.entries WHERE id = 4;
          UPDATE journal.entries SET digest = ${DIGEST} WHERE id = ${id};`);
        assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '4', fault: { entry: id, problem: 'inserted' } });
      });
    }

    // The verifier reads a thousand entries at a time.
    it('names an entry changed far from the start of a long journal', async () => {
      await asSuperuser(
        "INSERT INTO journal.entries (category, message, people, fields) SELECT 'label', 'Label change ' || n, '[]', '{}' FROM generate_series(5, 2500) AS n",
      );
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2500', fault: null });

      await asSuperuser("UPDATE journal.entries SET message = 'Nothing happened' WHERE id = 2001");
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2000', fault: { entry: '2001', problem: 'changed' } });
    });

    it('names the entry put in the place of another, whose followers were numbered anew', async () => {
      await asSuperuser(`
        SET session_replication_role = replica;
        UPDATE journal.entries SET id = -id WHERE id >= 3;
        UPDATE journal.entries SET id = 1 - id WHERE id < 0;
        INSERT INTO journal.entries (id, recorded_at, category, message, people, fields) VALUES (3, now(), 'label', 'Never happened', '[]', '{}');`);
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '2', fault: { entry: '3', problem: 'changed' } });
    });

    it('gives an entry that the superuser backdates the next number and the time of its writing', async () => {
      const before = await entriesOnceStored(4);
      await asSuperuser(
        "INSERT INTO journal.entries (id, recorded_at, category, message, people, fields) VALUES (2, '2000-01-01', 'label', 'Backdated', '[]', '{}')",
      );

      const entries = await entriesOnceStored(5);
      assert.deepEqual(entries.slice(0, 4), before);
      const backdated = entries.at(-1);
      assert.equal(backdated?.id, '5');
      assert.ok(backdated.recordedAt >= (before.at(-1)?.recordedAt ?? new Date()));
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 0, intactUpTo: '5', fault: null });
    });

    it('names the first entry that was moved out of the chain', async () => {
      await asSuperuser('UPDATE journal.chain SET first_entry = 4');
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 3, intactUpTo: null, fault: { entry: '1', problem: 'changed' } });
    });

    it('names the first entry of a chain started again over the entries of another', async () => {
      await asSuperuser('DELETE FROM journal.chain');
      await assert.rejects(verifyJournal(database.journal), /The journal has no chain/);

      await database.setUp();
      assert.deepEqual(await verifyJournal(database.journal), { entriesBeforeChain: 4, intactUpTo: null, fault: { entry: '1', problem: 'changed' } });
    });
  });

  describe('verified from the command line', () => {
    function verifier(settings: JournalDatabaseSettings): Promise<{ code: number | null; output: string; errors: string }> {
      const { host, port, database: name, user, password } = settings;
      const env = { ...process.env, JOURNAL_DB_HOST: host, JOURNAL_DB_PORT: String(port), JOURNAL_DB_NAME: name, JOURNAL_DB_USER: user, JOURNAL_DB_PASSWORD: password };
      return new Promise((resolve) => {
        const child = execFile(process.execPath, [VERIFIER], { env }, (_error, output, errors) => {
          resolve({ code: child.exitCode, output, errors });
        });
      });
    }

    it('reports the journal intact', async () => {
      await record('Label raised');

      const { code, output } = await verifier(database.journal);
      assert.deepEqual(JSON.parse(output), { entriesBeforeChain: 0, intactUpTo: '2', fault: null });
      assert.equal(code, 0);
    });

    it('fails when an entry no longer matches', async () => {
      await record('Label raised');
      await asSuperuser("UPDATE journal.entries SET message = 'Nothing happened' WHERE id = 2");

      const { code, output } = await verifier(database.journal);
      assert.deepEqual(JSON.parse(output), { entriesBeforeChain: 0, intactUpTo: '1', fault: { entry: '2', problem: 'changed' } });
      assert.equal(code, 1);
    });

    it('fails another way when it could not read the journal', async () => {
      const { code, output, errors } = await verifier({ ...database.journal, password: 'another-password' });
      assert.equal(output, '');
      assert.match(errors, /The journal could not be verified: password authentication failed/);
      assert.doesNotMatch(errors, /another-password/);
      assert.equal(code, 2);
    });
  });
});
