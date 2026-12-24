import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { field } from './json.ts';

const COMPOSE_DIRECTORY = fileURLToPath(new URL('../../../deploy/', import.meta.url));
const SETTINGS_FILE = new URL('../../../deploy/.env', import.meta.url);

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

// Takes the label authority's token out of the policy service's reach while
// `during` runs, as a token lost on the network would be: its folder goes
// out of SoftHSM's tokens, into the container's temporary folder, and back.
// SoftHSM does not find a token again once it has lost its folder, so the
// policy service restarts then. A run interrupted meanwhile leaves the token
// in that temporary folder, lost when the container is recreated, and the
// token job then generates new keys.
export async function withUnreachableToken(during: () => Promise<void>): Promise<void> {
  compose('exec', '-T', 'policy', 'sh', '-c', 'mkdir /tmp/unreachable-token && mv /var/lib/softhsm/tokens/* /tmp/unreachable-token/');
  try {
    await during();
  } finally {
    compose('exec', '-T', 'policy', 'sh', '-c', 'mv /tmp/unreachable-token/* /var/lib/softhsm/tokens/ && rmdir /tmp/unreachable-token');
    compose('restart', 'policy');
    compose('up', '-d', '--wait', '--no-deps', '--no-recreate', 'policy');
  }
}

// Runs the provisioning job once more, with the KAS key that deploy/.env
// names, or with another, and gives its log, error output included, where its
// warnings go. A new key rotates the stack's KAS key for good: the key it
// replaces stays, rotated out, and the job leaves things as they are when
// deploy/.env names that key again, as it still does after this.
export function provisioningJobLog(kasKeyId: string | null): string {
  const run = spawnSync('docker', ['compose', 'run', '--rm', '--no-deps', 'opentdf-provisioning'], {
    cwd: COMPOSE_DIRECTORY,
    encoding: 'utf8',
    env: { ...process.env, ...(kasKeyId === null ? {} : { KAS_KEY_ID: kasKeyId }) },
  });
  if (run.status !== 0) {
    throw new Error(`The provisioning job failed: ${run.stderr}`);
  }
  return `${run.stdout}${run.stderr}`;
}

// What a KAS key protects, as the portal's command reports it.
export function kasKeyReport(keyId: string): unknown {
  return JSON.parse(compose('exec', '-T', 'portal', 'node', 'src/kas-key-report.ts', keyId));
}

// What the verifier finds out about the journal, as its command prints it when
// the journal is intact: the command fails otherwise.
export function journalVerification(): unknown {
  return JSON.parse(compose('exec', '-T', 'portal', 'node', '/repo/journal/src/verify.ts'));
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

// Runs the job that readies the portal's token with key settings other than
// those of deploy/.env, such as a key to publish beside the one the portal
// signs with, which the job readies, and restarts the local IdP and the
// portal with them, while `during` runs: the job writes the public key set
// that the IdP reads at its start. Then does all that with the settings of
// deploy/.env again, which leaves the keys in the token, unpublished. A run
// interrupted meanwhile leaves the stack with the other settings until
// compose starts it again.
export async function withPortalKeys(settings: Record<string, string>, during: () => Promise<void>): Promise<void> {
  readyPortalToken(settings);
  startSignInServices(settings);
  try {
    await during();
  } finally {
    readyPortalToken({});
    startSignInServices({});
  }
}

function readyPortalToken(settings: Record<string, string>): void {
  composeWith(settings, 'run', '--rm', '--no-deps', 'portal-token');
}

// Restarts the standalone proxy alone with settings other than those of
// deploy/.env, such as the TLS versions it accepts, while `during` runs; then
// with those of deploy/.env again. A run interrupted meanwhile leaves the
// proxy with the other settings until compose starts it again.
export async function withProxySettings(settings: Record<string, string>, during: () => Promise<void>): Promise<void> {
  startProxy(settings);
  try {
    await during();
  } finally {
    startProxy({});
  }
}

function startProxy(settings: Record<string, string>): void {
  composeWith(settings, 'up', '-d', '--wait', '--no-deps', 'proxy');
}

// The label authority's two keys (ADR 0013): the one that signs document
// label bindings, and the one that signs bound labels, by the setting that
// names each one's label.
type LabelAuthorityKey = 'BINDING_SIGNING_KEY_LABEL' | 'BOUND_LABEL_SIGNING_KEY_LABEL';

// The certificates of the keys in the label authority's token, by key and
// key label, the stack's own under null: the token keeps each key's for good.
const signingCertificates = new Map<string, string>();

// The certificate of a key in the label authority's token, as base64-encoded
// PEM, as the stack's settings hold certificates: that of the key deploy/.env
// has the stack sign with, unless another key's label is given. The job that
// readies the token writes the certificate of each key, after a line that
// names it, the key that signs document label bindings first: run again, it
// changes nothing, and under a new label, it readies a new key, which the
// demo authority certifies.
function labelAuthorityCertificate(key: LabelAuthorityKey, keyLabel: string | null): string {
  const cacheKey = `${key}:${keyLabel ?? ''}`;
  const known = signingCertificates.get(cacheKey);
  if (known !== undefined) {
    return known;
  }
  const output = composeWith(keyLabel === null ? {} : { [key]: keyLabel }, 'run', '--rm', '--no-deps', '-T', 'label-authority-token');
  const written = Array.from(output.matchAll(/^Key "[^"\n]*", which signs [^\n]*:\n(-----BEGIN CERTIFICATE-----\n[^-]+-----END CERTIFICATE-----\n)/gm), ([, pem = '']) => pem);
  const pem = written[key === 'BINDING_SIGNING_KEY_LABEL' ? 0 : 1];
  if (written.length !== 2 || pem === undefined) {
    throw new Error(`The label authority's token job wrote ${written.length} certificates, not the two of its keys`);
  }
  const certificate = Buffer.from(pem).toString('base64');
  signingCertificates.set(cacheKey, certificate);
  return certificate;
}

// The certificate of the key that signs document label bindings: the
// stack's, unless another key's label is given.
export function bindingCertificate(keyLabel: string | null = null): string {
  return labelAuthorityCertificate('BINDING_SIGNING_KEY_LABEL', keyLabel);
}

// The certificate of the key that signs bound labels: the stack's, unless
// another key's label is given.
export function boundLabelCertificate(keyLabel: string | null = null): string {
  return labelAuthorityCertificate('BOUND_LABEL_SIGNING_KEY_LABEL', keyLabel);
}

// A new key label of the label authority, under which the token holds a new
// key, certified, before the policy service restarts with that label; the
// tests ask its certificate later. deploy/.env stays as it is.
function newKeyLabel(key: LabelAuthorityKey, prefix: string): string {
  if (settingOf('BINDING_AUTHORITY_KEY') === null) {
    throw new Error("deploy/.env has no demo authority, BINDING_AUTHORITY_KEY, to certify a new key in the label authority's token");
  }
  const keyLabel = `${prefix}-${randomUUID()}`;
  labelAuthorityCertificate(key, keyLabel);
  return keyLabel;
}

// The setting that a change of the key that signs document label bindings
// gives, as the hosting guide has one made: the files that the key replaced
// signed carry its certificate, which the demo authority issued.
export type BindingKeySettings = { BINDING_SIGNING_KEY_LABEL: string };

export async function newBindingKey(): Promise<BindingKeySettings> {
  return { BINDING_SIGNING_KEY_LABEL: newKeyLabel('BINDING_SIGNING_KEY_LABEL', 'binding-signer') };
}

// The key label and the previous certificates that a change of the key that
// signs bound labels gives, as the hosting guide has one made: the
// certificate of the key replaced joins the previous certificates, whose keys
// the label authority still publishes.
export type BoundLabelKeySettings = { BOUND_LABEL_SIGNING_KEY_LABEL: string; BINDING_PREVIOUS_CERTIFICATES: string };

export async function newBoundLabelKey(): Promise<BoundLabelKeySettings> {
  const keyLabel = newKeyLabel('BOUND_LABEL_SIGNING_KEY_LABEL', 'bound-label-signer');
  const previous = [settingOf('BINDING_PREVIOUS_CERTIFICATES') ?? '', boundLabelCertificate()]
    .map((certificates) => Buffer.from(certificates, 'base64').toString('utf8').trim())
    .filter((certificates) => certificates !== '');
  return { BOUND_LABEL_SIGNING_KEY_LABEL: keyLabel, BINDING_PREVIOUS_CERTIFICATES: Buffer.from(`${previous.join('\n')}\n`).toString('base64') };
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

// Sets the first instant that a person's clearance under the demo policy no
// longer covers in the clearance directory itself, as a change made outside
// the administration page, which the portal learns nothing of; runs `during`,
// then sets the instant it had back, whatever happens. A person may hold
// clearances under other policies too, which stay as they are.
export async function withValidUntilInDirectory(email: string, validUntil: string, during: () => Promise<void>): Promise<void> {
  const entry = `email = '${email}' AND policy = 'DEMO-FR'`;
  const previous = asDatabaseOwner(`SELECT valid_until FROM directory.clearances WHERE ${entry}`);
  asDatabaseOwner(`UPDATE directory.clearances SET valid_until = '${validUntil}' WHERE ${entry}`);
  try {
    await during();
  } finally {
    asDatabaseOwner(`UPDATE directory.clearances SET valid_until = '${previous}' WHERE ${entry}`);
  }
}

// Grants a person a clearance under the demo policy, valid today, in the
// clearance directory itself, as an administrator's entry that waits for
// their next sign-in under the stack's issuer and their e-mail address; runs
// `during`, then removes the entry, whatever happens.
export async function withPendingClearance(email: string, name: string, classification: string, during: () => Promise<void>): Promise<void> {
  const issuer = deploymentSetting('OIDC_ISSUER');
  asDatabaseOwner(
    'INSERT INTO directory.clearances (issuer, email, policy, name, nationality, classification, categories, valid_from, valid_until, source) ' +
      `VALUES ('${issuer}', '${email}', 'DEMO-FR', '${name}', 'FRA', '${classification}', '{}', now() - interval '1 day', now() + interval '1 day', 'administrator')`,
  );
  try {
    await during();
  } finally {
    asDatabaseOwner(`DELETE FROM directory.clearances WHERE issuer = '${issuer}' AND email = '${email}' AND policy = 'DEMO-FR'`);
  }
}

// The status of a call to the policy service at `path` that the Document
// Server's container makes, with those headers, and the JSON body given, if
// any, which makes it a POST, as a compromised Document Server would; 0 when
// no answer came.
export function policyStatusFromDocumentServer(path: string, headers: Record<string, string>, body: unknown = null): number {
  const options = Object.entries(headers).flatMap(([name, value]) => ['--header', `${name}: ${value}`]);
  const sent = body === null ? [] : ['--header', 'Content-Type: application/json', '--data', JSON.stringify(body)];
  return Number(
    compose('exec', '-T', 'onlyoffice', 'curl', '--silent', '--output', '/dev/null', '--write-out', '%{http_code}', ...options, ...sent, `http://policy:3001${path}`).trim(),
  );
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
