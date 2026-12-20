import pg from 'pg';
import { fieldOf } from '../directory/record.ts';
import type { DatabaseSettings } from '../directory/store.ts';
import type { MissionProfileRecord, MissionProfileStore } from './registry.ts';

// Every version of each mission's profile that the service imported, in the
// schema the stack's setup job creates for the policy service, beside the
// clearance directory. OpenTDF's reader role reads none of it.
const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS directory.mission_profiles (
  mission text NOT NULL,
  version integer NOT NULL,
  profile text NOT NULL,
  imported_at timestamptz NOT NULL,
  imported_by text,
  PRIMARY KEY (mission, version)
)`;

const INSERT = `
INSERT INTO directory.mission_profiles (mission, version, profile, imported_at, imported_by)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (mission, version) DO NOTHING`;

const SELECT_ALL = 'SELECT mission, version, profile, imported_at, imported_by FROM directory.mission_profiles ORDER BY mission, version';

export class PostgresMissionProfileStore implements MissionProfileStore {
  #pool: pg.Pool;

  constructor(settings: DatabaseSettings) {
    this.#pool = new pg.Pool(settings);
  }

  async prepare(): Promise<void> {
    await this.#pool.query(CREATE_TABLE);
  }

  async add(record: MissionProfileRecord): Promise<boolean> {
    const result = await this.#pool.query(INSERT, [record.mission, record.version, record.profile, record.importedAt, record.importedBy]);
    return (result.rowCount ?? 0) === 1;
  }

  async list(): Promise<MissionProfileRecord[]> {
    const result = await this.#pool.query(SELECT_ALL);
    const rows: unknown[] = result.rows;
    return rows.map(recordOfRow);
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}

// Anything but these types means the table is not the one the service
// created.
function recordOfRow(row: unknown): MissionProfileRecord {
  const mission = fieldOf(row, 'mission');
  const version = fieldOf(row, 'version');
  const profile = fieldOf(row, 'profile');
  const importedAt = fieldOf(row, 'imported_at');
  const importedBy = fieldOf(row, 'imported_by');
  if (typeof mission !== 'string' || typeof version !== 'number' || typeof profile !== 'string' || !(importedAt instanceof Date) || (importedBy !== null && typeof importedBy !== 'string')) {
    throw new Error('directory.mission_profiles holds a row that is not a mission profile');
  }
  return { mission, version, profile, importedAt, importedBy };
}
