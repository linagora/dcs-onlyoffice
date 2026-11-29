import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CANARY_MARKER, PORTION_MARKER } from '../tests/support/marker.ts';
import { tracesIn } from '../tests/support/traces.ts';

// Run after the end-to-end suite: every portion text it wrote carries the
// portion marker, so finding it, in any form, among the Document Server's
// working files means that a portion text reached it. The texts of
// unencrypted portions carry the canary instead, which the search must find:
// otherwise it cannot see what it looks for.

// Among the working folders of a Document Server that runs PostgreSQL, the
// database's log must hold a canary, as the other folders must: otherwise the
// search cannot see what reaches the database.
const DATABASE_LOG_FOLDER = '/var/log/postgresql';
const EMBEDDED_SERVICE_FOLDERS = ['/var/lib/postgresql', DATABASE_LOG_FOLDER, '/var/lib/redis', '/var/lib/rabbitmq'];

// The folders a Document Server installed under /var/www/<name> works in.
function ownFolders(name: string): string[] {
  return [`/var/lib/${name}`, `/var/www/${name}/Data`, `/var/log/${name}`];
}

// The working folders of each Document Server, by the name it installs under.
// ONLYOFFICE Docs runs no database: it keeps co-editing changes in memory and
// writes them, with the saved file, in zip archives, which the search opens.
// Euro-Office, a fork of it, runs PostgreSQL, Redis and RabbitMQ inside its
// container, and so does ElixirOffice, built on Euro-Office. They write the
// changes to the database, and delete them once the portal has the saved file;
// PostgreSQL compresses the longer ones in its files, where the search cannot
// read them. So CI has the database log every statement that changes data,
// values included, and the search reads the log.
const WORKING_FOLDERS = new Map<string, string[]>([
  ['onlyoffice', [...ownFolders('onlyoffice'), '/tmp']],
  ['euro-office', [...ownFolders('euro-office'), ...EMBEDDED_SERVICE_FOLDERS, '/tmp']],
  ['elixiroffice', [...ownFolders('elixiroffice'), ...EMBEDDED_SERVICE_FOLDERS, '/tmp']],
]);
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
  const folders = WORKING_FOLDERS.get(path.basename(path.dirname(installation)));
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
  // By folder, so that a run shows where the search sees the texts.
  const canariesByFolder = new Map<string, number>();
  for (const folder of folders) {
    const copy = path.join(workspace, folder.slice(1).replaceAll('/', '_'));
    execFileSync('docker', ['compose', 'cp', `onlyoffice:${folder}`, copy], { cwd: COMPOSE_DIRECTORY, stdio: 'ignore' });
    let canaries = 0;
    for (const file of await filesUnder(copy)) {
      const name = path.join(folder, path.relative(copy, file));
      const content = await readFile(file);
      leaks.push(...(await tracesIn(content, name, [PORTION_MARKER])));
      canaries += (await tracesIn(content, name, [CANARY_MARKER])).length;
    }
    canariesByFolder.set(folder, canaries);
  }
  const canaryCount = [...canariesByFolder.values()].reduce((sum, canaries) => sum + canaries, 0);
  // Undefined when the Document Server runs no database.
  const inDatabaseLog = canariesByFolder.get(DATABASE_LOG_FOLDER);
  if (leaks.length > 0) {
    process.stderr.write(`Portion texts reached the Document Server:\n${leaks.join('\n')}\n`);
    process.exitCode = 1;
  } else if (canaryCount - (inDatabaseLog ?? 0) === 0) {
    process.stderr.write('No canary among the working files: run the end-to-end suite first, or the search cannot see what it looks for.\n');
    process.exitCode = 1;
  } else if (inDatabaseLog === 0) {
    process.stderr.write(
      `No canary in ${DATABASE_LOG_FOLDER}: have the database log the statements that change data before the end-to-end suite, as CI does, or the search cannot see what reaches it.\n`,
    );
    process.exitCode = 1;
  } else {
    const byFolder = [...canariesByFolder].map(([folder, canaries]) => `${folder} ${canaries}`);
    process.stdout.write(`No trace of a portion text among the working files, where ${canaryCount} canaries were found: ${byFolder.join(', ')}.\n`);
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}
