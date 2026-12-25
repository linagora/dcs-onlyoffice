import { createHash } from 'node:crypto';
import pg from 'pg';
import type { JournalDatabaseSettings } from './settings.ts';

// changed: an entry has the number, with another content than it was recorded
// with; deleted: no entry has the number any more; inserted: the journal chain
// never gave the number.
type Problem = 'changed' | 'deleted' | 'inserted';

// The first entry that is not as the journal chain recorded it, by its number.
export interface JournalFault {
  entry: string;
  problem: Problem;
}

export interface JournalVerification {
  // How many entries were recorded before the journal chain, which vouches for
  // none of them.
  entriesBeforeChain: number;
  // The number of the last entry that is as the journal chain recorded it, and
  // before which every one of the chain is too; null when its first is not.
  intactUpTo: string | null;
  // Null when the journal is intact.
  fault: JournalFault | null;
}

interface Chain {
  first: bigint;
  latest: bigint;
  latestDigest: Buffer | null;
}

interface ChainedEntry {
  id: bigint;
  previousDigest: Buffer | null;
  digest: Buffer | null;
  serialisation: string;
}

interface Fault {
  entry: bigint;
  problem: Problem;
}

// The chain holds one entry at least, the one that starts it.
const SELECT_CHAIN = `
SELECT first_entry, greatest(first_entry, latest_entry) AS latest_entry, latest_digest
FROM journal.chain`;

const SELECT_BEFORE_CHAIN = `
SELECT count(*) AS entries, min(id) FILTER (WHERE digest IS NOT NULL OR previous_digest IS NOT NULL) AS first_with_digest
FROM journal.entries
WHERE id < $1`;

const ENTRIES_PER_QUERY = 1000;

// Each entry with the serialisation that its digest covers (ADR 0027), as the
// journal's trigger makes it (deploy/postgres/setup.sh).
const SELECT_ENTRIES = `
SELECT id, previous_digest, digest, jsonb_build_array(
  id, recorded_at AT TIME ZONE 'UTC', category, message, document_id, people, fields,
  encode(previous_digest, 'hex'))::text AS serialisation
FROM journal.entries
WHERE id >= $1
ORDER BY id
LIMIT ${ENTRIES_PER_QUERY}`;

// Computes the digest of each entry of the journal chain again, and names the
// first entry that is not as the chain recorded it. It finds nothing when
// whoever changed an entry also replaced every digest from that entry on, the
// one in journal.chain included: only a digest kept outside the database would
// show it (ADR 0027).
export async function verifyJournal(database: JournalDatabaseSettings): Promise<JournalVerification> {
  const client = new pg.Client(database);
  await client.connect();
  try {
    // One state of the journal, whatever entries come meanwhile.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const chain = await readChain(client);
    const { entries, firstWithDigest } = await readBeforeChain(client, chain);
    const fault: Fault | null = firstWithDigest === null ? await firstFault(client, chain) : { entry: firstWithDigest, problem: 'changed' };
    // An entry inserted comes after the chain's latest, whatever its number.
    const intactUpTo = fault === null || fault.problem === 'inserted' ? chain.latest : fault.entry - 1n;
    return {
      entriesBeforeChain: entries,
      intactUpTo: intactUpTo < chain.first ? null : String(intactUpTo),
      fault: fault === null ? null : { entry: String(fault.entry), problem: fault.problem },
    };
  } finally {
    await client.end();
  }
}

// An entry whose digest fits its content may still have been changed, and its
// digest with it: the digest it was recorded with is also in the next entry,
// or in the chain for the latest.
async function firstFault(client: pg.Client, chain: Chain): Promise<Fault | null> {
  let last: { id: bigint; digest: Buffer } | null = null;
  let expected = chain.first;
  let beyond: bigint | null = null;
  for await (const { id, previousDigest, digest, serialisation } of entriesFrom(client, chain.first)) {
    if (id > chain.latest) {
      beyond = id;
      break;
    }
    if (id !== expected) {
      break;
    }
    if (digest === null || !digest.equals(createHash('sha384').update(serialisation, 'utf8').digest())) {
      return { entry: id, problem: 'changed' };
    }
    if (!sameDigest(previousDigest, last?.digest ?? null)) {
      return { entry: last?.id ?? id, problem: 'changed' };
    }
    last = { id, digest };
    expected += 1n;
  }
  if (last === null || expected <= chain.latest) {
    return { entry: expected, problem: 'deleted' };
  }
  if (!sameDigest(chain.latestDigest, last.digest)) {
    return { entry: last.id, problem: 'changed' };
  }
  return beyond === null ? null : { entry: beyond, problem: 'inserted' };
}

function sameDigest(one: Buffer | null, other: Buffer | null): boolean {
  return one === null || other === null ? one === other : one.equals(other);
}

async function readChain(client: pg.Client): Promise<Chain> {
  const [row, ...others] = await rowsOf(client, SELECT_CHAIN);
  if (row === undefined || others.length > 0) {
    throw new Error('The journal has no chain, or several');
  }
  const { first_entry: first, latest_entry: latest, latest_digest: latestDigest } = row;
  if (typeof first !== 'string' || typeof latest !== 'string' || !isDigest(latestDigest)) {
    throw new Error('Unexpected chain of the journal');
  }
  return { first: BigInt(first), latest: BigInt(latest), latestDigest };
}

// How many entries come before the chain's first, and the number of the first
// of them that holds a digest: they were recorded without one, so that a
// digest there tells that the chain's start was moved past an entry of its
// own.
async function readBeforeChain(client: pg.Client, chain: Chain): Promise<{ entries: number; firstWithDigest: bigint | null }> {
  const [row] = await rowsOf(client, SELECT_BEFORE_CHAIN, [String(chain.first)]);
  const { entries, first_with_digest: firstWithDigest } = row ?? {};
  if (typeof entries !== 'string' || (firstWithDigest !== null && typeof firstWithDigest !== 'string')) {
    throw new Error('Unexpected count of journal entries');
  }
  return { entries: Number(entries), firstWithDigest: firstWithDigest === null ? null : BigInt(firstWithDigest) };
}

async function* entriesFrom(client: pg.Client, first: bigint): AsyncGenerator<ChainedEntry> {
  let from = first;
  for (;;) {
    const entries = (await rowsOf(client, SELECT_ENTRIES, [String(from)])).map(chainedEntryOf);
    yield* entries;
    const last = entries.at(-1);
    if (last === undefined || entries.length < ENTRIES_PER_QUERY) {
      return;
    }
    from = last.id + 1n;
  }
}

function chainedEntryOf({ id, previous_digest: previousDigest, digest, serialisation }: Record<string, unknown>): ChainedEntry {
  if (typeof id !== 'string' || !isDigest(previousDigest) || !isDigest(digest) || typeof serialisation !== 'string') {
    throw new Error('Unexpected journal entry');
  }
  return { id: BigInt(id), previousDigest, digest, serialisation };
}

async function rowsOf(client: pg.Client, sql: string, values: string[] = []): Promise<Record<string, unknown>[]> {
  const { rows }: { rows: unknown[] } = await client.query(sql, values);
  if (!rows.every(isRow)) {
    throw new Error('Unexpected row of the journal');
  }
  return rows;
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Empty for an entry from before the chain, and before the first of the chain.
function isDigest(value: unknown): value is Buffer | null {
  return value === null || Buffer.isBuffer(value);
}
