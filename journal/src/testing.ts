import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import type { JournalDatabaseSettings } from './settings.ts';

const run = promisify(execFile);

// The stack's Compose file, which names the image of its PostgreSQL, and the
// job that readies its roles on every start.
const COMPOSE = path.join(import.meta.dirname, '..', '..', 'deploy', 'docker-compose.yml');
const SETUP = path.join(import.meta.dirname, '..', '..', 'deploy', 'postgres', 'setup.sh');

// The image of the stack's postgres service, whose first key is its image.
async function stackImage(): Promise<string> {
  const lines = (await readFile(COMPOSE, 'utf8')).split('\n');
  const service = lines.indexOf('  postgres:');
  const image = lines[service + 1]?.trim() ?? '';
  if (service === -1 || !image.startsWith('image: ')) {
    throw new Error(`${COMPOSE} names no image first in its postgres service`);
  }
  return image.slice('image: '.length);
}

// A throwaway PostgreSQL of the stack's image, which Docker runs, readied by
// the stack's own setup job: the policy service's role owns the directory's
// schema, and OpenTDF's entity resolution reads it as the reader role.
export interface ThrowawayDatabase {
  // The policy service's role, and OpenTDF's entity resolution's.
  directory: JournalDatabaseSettings;
  reader: JournalDatabaseSettings;
  // Runs a statement as the given role.
  query(role: JournalDatabaseSettings, sql: string, values?: unknown[]): Promise<pg.QueryResult>;
  stop(): Promise<void>;
}

export async function throwawayDatabase(): Promise<ThrowawayDatabase> {
  const password = (): string => randomBytes(18).toString('base64url');
  const superuser = password();
  const passwords = { platform: password(), directory: password(), reader: password(), journal: password() };
  const { stdout } = await run('docker', [
    'run',
    '--detach',
    '--rm',
    '--env',
    'POSTGRES_USER=opentdf',
    '--env',
    `POSTGRES_PASSWORD=${superuser}`,
    '--env',
    'POSTGRES_DB=opentdf',
    '--publish',
    '127.0.0.1::5432',
    await stackImage(),
  ]);
  const container = stdout.trim();
  const stop = async (): Promise<void> => {
    await run('docker', ['rm', '--force', container]);
  };
  try {
    const port = Number((await run('docker', ['port', container, '5432/tcp'])).stdout.trim().split(':').at(-1));
    const settings = (user: string, rolePassword: string): JournalDatabaseSettings => ({ host: '127.0.0.1', port, database: 'opentdf', user, password: rolePassword });
    await untilReachable(settings('opentdf', superuser));
    await run('docker', ['cp', SETUP, `${container}:/tmp/setup.sh`]);
    await run('docker', [
      'exec',
      '--env',
      'PGUSER=opentdf',
      '--env',
      'PGDATABASE=opentdf',
      '--env',
      `OPENTDF_PLATFORM_DB_PASSWORD=${passwords.platform}`,
      '--env',
      `DIRECTORY_DB_PASSWORD=${passwords.directory}`,
      '--env',
      `DIRECTORY_READER_PASSWORD=${passwords.reader}`,
      '--env',
      `JOURNAL_DB_PASSWORD=${passwords.journal}`,
      container,
      'sh',
      '/tmp/setup.sh',
    ]);
    return {
      directory: settings('dcs_directory', passwords.directory),
      reader: settings('dcs_directory_reader', passwords.reader),
      query: async (role, sql, values = []) => {
        const client = new pg.Client(role);
        await client.connect();
        try {
          return await client.query(sql, values);
        } finally {
          await client.end();
        }
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

// The image's entry point starts the server twice, the first time on its
// socket only, to create the database: a connection over TCP waits for the
// second.
async function untilReachable(settings: JournalDatabaseSettings): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const client = new pg.Client(settings);
    try {
      await client.connect();
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }
    await client.end();
    return;
  }
}
