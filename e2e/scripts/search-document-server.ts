import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CANARY_MARKER, PORTION_MARKER } from '../tests/support/marker.ts';
import { tracesIn } from '../tests/support/traces.ts';

// Run after the end-to-end suite: every portion text it wrote carries the
// portion marker, so finding it, in any form, among the Document Server's
// working files means that a portion text reached ONLYOFFICE. The texts of
// unencrypted portions carry the canary instead, which the search must find:
// otherwise it cannot see what it looks for.

// The working folders of each Document Server, by the name it installs under.
// ONLYOFFICE Docs runs no database: it keeps co-editing changes in memory and
// writes them, with the saved file, in zip archives, which the search opens.
// Euro-Office, a fork of it, runs PostgreSQL, Redis and RabbitMQ inside its
// container, and so does ElixirOffice, built on Euro-Office. They write the
// changes to the database, and delete them once the portal has the saved file;
// PostgreSQL compresses the longer ones in its files, where the search cannot
// read them. So CI has the database log every statement that changes data,
// values included, and the search reads the log.
const FOLDERS = new Map<string, string[]>([
  ['onlyoffice', ['/var/lib/onlyoffice', '/var/www/onlyoffice/Data', '/var/log/onlyoffice', '/tmp']],
  [
    'euro-office',
    ['/var/lib/euro-office', '/var/www/euro-office/Data', '/var/log/euro-office', '/var/lib/postgresql', '/var/log/postgresql', '/var/lib/redis', '/var/lib/rabbitmq', '/tmp'],
  ],
  [
    'elixiroffice',
    ['/var/lib/elixiroffice', '/var/www/elixiroffice/Data', '/var/log/elixiroffice', '/var/lib/postgresql', '/var/log/postgresql', '/var/lib/redis', '/var/lib/rabbitmq', '/tmp'],
  ],
]);
// Read, it must hold a canary: otherwise the search cannot see what reaches the
// database.
const DATABASE_LOG = '/var/log/postgresql';
const COMPOSE_DIRECTORY = new URL('../../deploy/', import.meta.url);
// The Document Server saves a document 5 s after its last editor leaves.
const SAVE_DELAY_MS = 15_000;

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

// Each Document Server installs in /var/www/<name>/documentserver. ElixirOffice
// also links /var/www/onlyoffice to its folder, for deployments written for
// ONLYOFFICE: find does not follow the link.
function workingFolders(): string[] {
  const installation = execFileSync('docker', ['compose', 'exec', '-T', 'onlyoffice', 'find', '/var/www', '-mindepth', '2', '-maxdepth', '2', '-type', 'd', '-name', 'documentserver'], {
    cwd: COMPOSE_DIRECTORY,
    encoding: 'utf8',
  }).trim();
  const folders = FOLDERS.get(path.basename(path.dirname(installation)));
  if (folders === undefined) {
    throw new Error(`No working folders are known for the Document Server in ${installation}.`);
  }
  return folders;
}

await delay(SAVE_DELAY_MS);
const folders = workingFolders();
const workspace = await mkdtemp(path.join(tmpdir(), 'dcs-document-server-'));
try {
  const leaks: string[] = [];
  const canaries: string[] = [];
  for (const folder of folders) {
    const copy = path.join(workspace, folder.slice(1).replaceAll('/', '_'));
    execFileSync('docker', ['compose', 'cp', `onlyoffice:${folder}`, copy], { cwd: COMPOSE_DIRECTORY, stdio: 'ignore' });
    for (const file of await filesUnder(copy)) {
      const name = path.join(folder, path.relative(copy, file));
      const content = await readFile(file);
      leaks.push(...(await tracesIn(content, name, [PORTION_MARKER])));
      canaries.push(...(await tracesIn(content, name, [CANARY_MARKER])));
    }
  }
  if (leaks.length > 0) {
    process.stderr.write(`Portion texts reached the Document Server:\n${leaks.join('\n')}\n`);
    process.exitCode = 1;
  } else if (canaries.length === 0) {
    process.stderr.write('No canary among the working files: run the end-to-end suite first, or the search cannot see what it looks for.\n');
    process.exitCode = 1;
  } else if (folders.includes(DATABASE_LOG) && !canaries.some((name) => name.startsWith(`${DATABASE_LOG}/`))) {
    process.stderr.write(
      `No canary in ${DATABASE_LOG}: have the database log the statements that change data before the end-to-end suite, as CI does, or the search cannot see what reaches it.\n`,
    );
    process.exitCode = 1;
  } else {
    // By folder, so that a run shows where the search sees the texts.
    const found = folders.map((folder) => `${folder} ${canaries.filter((name) => name.startsWith(`${folder}/`)).length}`);
    process.stdout.write(`No trace of a portion text among the working files, where ${canaries.length} canaries were found: ${found.join(', ')}.\n`);
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
