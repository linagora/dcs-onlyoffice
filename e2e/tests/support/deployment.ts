import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { field } from './json.ts';

const COMPOSE_DIRECTORY = fileURLToPath(new URL('../../../deploy/', import.meta.url));
const SETTINGS_FILE = new URL('../../../deploy/.env', import.meta.url);
const INIT_ENV_SCRIPT = fileURLToPath(new URL('../../../deploy/scripts/init-env.sh', import.meta.url));

// The stack's public domain: that of the stack under test, else the
// standalone profile's default.
export const DOMAIN: string = settingOf('DOMAIN') ?? 'dcs.localhost';

// The portal's public address.
export const PORTAL: string = `https://portail.${DOMAIN}`;

// The language the stack renders markings in, as the policy service reads
// it, else the policy service's default.
export const MARKING_LANGUAGE: string = settingOf('MARKING_LANGUAGE') ?? 'fr';

// Whether the stack runs on another machine, under host names that the DNS
// resolves, as a hosted stack that the demo replays on may: REMOTE_STACK=true
// in the environment.
const REMOTE_STACK: boolean = process.env.REMOTE_STACK === 'true';

// Whether browsers resolve the stack's host names by themselves: through the
// DNS for a remote stack, or to this machine, as they resolve every name
// under localhost.
const RESOLVED_BY_BROWSERS: boolean = REMOTE_STACK || DOMAIN === 'localhost' || DOMAIN.endsWith('.localhost');

// The settings that lead Chromium and Firefox to the local reverse proxy
// under a domain other than localhost, where no hosts-file change is then
// needed; none where the browsers resolve the host names by themselves.
export const CHROMIUM_RESOLVER_ARGS: string[] = RESOLVED_BY_BROWSERS ? [] : [`--host-resolver-rules=MAP *.${DOMAIN} 127.0.0.1`];
export const FIREFOX_RESOLVER_PREFS: Record<string, string> = RESOLVED_BY_BROWSERS
  ? {}
  : { 'network.dns.localDomains': ['portail', 'docs', 'idp', 'tdf'].map((host) => `${host}.${DOMAIN}`).join(',') };

// A setting of the stack under test, which must be set.
export function deploymentSetting(name: string): string {
  const value = settingOf(name);
  if (value === null) {
    throw new Error(`${name} is set neither in the environment nor in deploy/.env`);
  }
  return value;
}

// A setting of the stack under test: the environment's, which wins over the
// .env file that compose reads; null when neither sets it.
function settingOf(name: string): string | null {
  return process.env[name] || settingInFile(name);
}

// A setting of deploy/.env, null when the file or the setting is missing.
function settingInFile(name: string): string | null {
  try {
    return parseEnv(readFileSync(SETTINGS_FILE, 'utf8'))[name] || null;
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

// Makes the clearance directory unreadable to OpenTDF's entity resolution, as
// an outage would, while `during` runs: with the portal's log and its storage,
// the places where a test reaches past the browser and the APIs. The policy
// service grants the reader role its columns again when it restarts; a run
// interrupted meanwhile leaves the directory unreadable until it does.
export async function withUnreadableDirectory(during: () => Promise<void>): Promise<void> {
  compose('exec', '-T', 'postgres', 'psql', '-U', 'opentdf', '-d', 'opentdf', '-q', '-c', 'REVOKE SELECT ON directory.clearances FROM dcs_directory_reader');
  try {
    await during();
  } finally {
    compose('restart', 'policy');
    compose('up', '-d', '--wait', '--no-deps', '--no-recreate', 'policy');
  }
}

// Restarts the policy service with settings other than those of
// deploy/.env, as a change of signing key or a revocation list would, while
// `during` runs; then with those of deploy/.env again. A run interrupted
// meanwhile leaves the service with the other settings until compose starts
// it again.
export async function withPolicySettings(settings: Record<string, string>, during: () => Promise<void>): Promise<void> {
  startPolicyService(settings);
  try {
    await during();
  } finally {
    startPolicyService({});
  }
}

// Compose recreates the service when its settings change.
function startPolicyService(settings: Record<string, string>): void {
  composeWith(settings, 'up', '-d', '--wait', '--no-deps', 'policy');
}

// Restarts the local IdP and the portal with sign-in settings other than
// those of deploy/.env, such as another authentication method at the token
// endpoint, which both read, while `during` runs; then with those of
// deploy/.env again. A run interrupted meanwhile leaves both with the other
// settings until compose starts them again.
export async function withSignInSettings(settings: Record<string, string>, during: () => Promise<void>): Promise<void> {
  startSignInServices(settings);
  try {
    await during();
  } finally {
    startSignInServices({});
  }
}

function startSignInServices(settings: Record<string, string>): void {
  composeWith(settings, 'up', '-d', '--wait', '--no-deps', 'idp', 'portal');
}

// Restarts the portal alone with settings other than those of deploy/.env,
// such as the one that hides the export of sealed copies, while `during`
// runs; then with those of deploy/.env again. The portal keeps its sessions
// in memory: whoever was signed in signs in again after each restart. A run
// interrupted meanwhile leaves the portal with the other settings until
// compose starts it again.
export async function withPortalSettings(settings: Record<string, string>, during: () => Promise<void>): Promise<void> {
  startPortal(settings);
  try {
    await during();
  } finally {
    startPortal({});
  }
}

function startPortal(settings: Record<string, string>): void {
  composeWith(settings, 'up', '-d', '--wait', '--no-deps', 'portal');
}

// A signing key, its certificate and the previous signing certificates, as
// deploy/.env sets them.
export type SigningKeySettings = { BINDING_SIGNING_KEY: string; BINDING_SIGNING_CERTIFICATE: string; BINDING_PREVIOUS_CERTIFICATES: string };

// The settings that a change of key gives, as the hosting guide has one
// made: init-env.sh, run again on deploy/.env with the signing key emptied,
// has the demo authority certify a new key, and adds the replaced
// certificate to the previous signing certificates. It runs on a copy, which
// leaves deploy/.env as it is.
export async function newSigningKey(): Promise<SigningKeySettings> {
  if (settingInFile('BINDING_AUTHORITY_KEY') === null) {
    throw new Error('deploy/.env has no demo authority to certify a new key: empty BINDING_SIGNING_KEY and BINDING_SIGNING_CERTIFICATE, then run deploy/scripts/init-env.sh again');
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'new-signing-key-'));
  try {
    await mkdir(path.join(directory, 'scripts'));
    await copyFile(INIT_ENV_SCRIPT, path.join(directory, 'scripts', 'init-env.sh'));
    const settings = readFileSync(SETTINGS_FILE, 'utf8').replace(/^BINDING_SIGNING_KEY=.*$/m, 'BINDING_SIGNING_KEY=');
    await writeFile(path.join(directory, '.env'), settings, { mode: 0o600 });
    execFileSync('sh', [path.join(directory, 'scripts', 'init-env.sh')], { stdio: 'pipe' });
    const changed = parseEnv(await readFile(path.join(directory, '.env'), 'utf8'));
    return {
      BINDING_SIGNING_KEY: changed.BINDING_SIGNING_KEY ?? '',
      BINDING_SIGNING_CERTIFICATE: changed.BINDING_SIGNING_CERTIFICATE ?? '',
      BINDING_PREVIOUS_CERTIFICATES: changed.BINDING_PREVIOUS_CERTIFICATES ?? '',
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// What running `sql` on the stack's database as the role with which the
// portal keeps the journal gives: psql's output, or its error. psql connects
// over TCP, where the database checks the role's password: the container's
// own socket trusts every role.
export function asJournalRole(sql: string): { ok: boolean; output: string } {
  try {
    const output = composeWith(
      { PGPASSWORD: deploymentSetting('JOURNAL_DB_PASSWORD') },
      'exec',
      '-T',
      '-e',
      'PGPASSWORD',
      'postgres',
      'psql',
      '-h',
      '127.0.0.1',
      '-U',
      'dcs_journal',
      '-d',
      'opentdf',
      '-v',
      'ON_ERROR_STOP=1',
      '-At',
      '-c',
      sql,
    );
    return { ok: true, output: output.trim() };
  } catch (error: unknown) {
    if (error instanceof Error && 'stderr' in error) {
      return { ok: false, output: String(error.stderr).trim() };
    }
    throw error;
  }
}

// The portal's log since `since`, as it writes it: one JSON object a line.
export function portalLog(since: Date): string {
  return compose('logs', '--no-log-prefix', '--since', since.toISOString(), 'portal');
}

// The entries of the portal's log since `since`.
export function portalLogEntries(since: Date): unknown[] {
  return portalLog(since)
    .split('\n')
    .flatMap((line) => {
      try {
        const entry: unknown = JSON.parse(line);
        return [entry];
      } catch (error: unknown) {
        if (error instanceof SyntaxError) {
          return [];
        }
        throw error;
      }
    });
}

// The entries of the portal's journal about a portion since `since`, with
// the given message.
export function portionJournal(since: Date, message: string, portionId: string): unknown[] {
  return portalLogEntries(since).filter((entry) => field(entry, 'msg') === message && field(entry, 'portion') === portionId);
}

// The entries of the portal's log about a document since `since`, with the
// given message.
export function documentLogEntries(since: Date, message: string, documentId: string): unknown[] {
  return portalLogEntries(since).filter((entry) => field(entry, 'msg') === message && field(entry, 'documentId') === documentId);
}

// Stores a file, a DOCX unless told otherwise, as the portal's document
// `documentId`, bypassing the portal, as someone with access to its storage
// could.
export async function storeDocument(documentId: string, content: Uint8Array, extension: '.docx' | '.xlsx' = '.docx'): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), 'stored-document-'));
  try {
    const file = path.join(directory, `${documentId}${extension}`);
    await writeFile(file, content);
    compose('cp', file, `portal:/data/documents/${documentId}${extension}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Sets the first instant a clearance no longer covers in the clearance
// directory itself, as a change made outside the administration page, which
// the portal learns nothing of; runs `during`, then sets the instant it had
// back, whatever happens.
export async function withValidUntilInDirectory(email: string, validUntil: string, during: () => Promise<void>): Promise<void> {
  const previous = asDatabaseOwner(`SELECT valid_until FROM directory.clearances WHERE email = '${email}'`);
  asDatabaseOwner(`UPDATE directory.clearances SET valid_until = '${validUntil}' WHERE email = '${email}'`);
  try {
    await during();
  } finally {
    asDatabaseOwner(`UPDATE directory.clearances SET valid_until = '${previous}' WHERE email = '${email}'`);
  }
}

// psql's output of `sql`, run on the stack's database as its owner.
function asDatabaseOwner(sql: string): string {
  return compose('exec', '-T', 'postgres', 'psql', '-U', 'opentdf', '-d', 'opentdf', '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql).trim();
}

// Fails with docker's own message.
function compose(...args: string[]): string {
  return composeWith({}, ...args);
}

// With settings that win over those of deploy/.env, as the environment's do.
function composeWith(settings: Record<string, string>, ...args: string[]): string {
  return execFileSync('docker', ['compose', ...args], { cwd: COMPOSE_DIRECTORY, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, ...settings } });
}
