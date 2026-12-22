import path from 'node:path';
import { portalKeyLabelsFrom, tokenSettingsFrom } from '@dcs/pkcs11';
import {
  type ClaimNames,
  type ClientCredentials,
  isTokenEndpointAuthMethod,
  type OidcSettings,
  STANDARD_CLAIM_NAMES,
  TOKEN_ENDPOINT_AUTH_METHODS,
  URI_CLAIM_NAMES,
} from './auth/oidc.ts';
import { EDITOR_LANGUAGES, type EditorLanguage, isEditorLanguage } from './editor-config.ts';
import type { JournalDatabaseSettings } from './journal.ts';

export interface PortalConfig {
  domain: string;
  portalPublicUrl: string;
  docsPublicUrl: string;
  opentdfPublicUrl: string;
  portalInternalUrl: string;
  onlyofficeInternalUrl: string;
  policyInternalUrl: string;
  opentdfInternalUrl: string;
  onlyofficeJwtSecret: string;
  // Shared with the policy service: only the portal administers the
  // clearance directory.
  directoryAdministrationSecret: string;
  // Held to have the policy service sign the bindings of saves.
  bindingSignatureSecret: string;
  // Sent with every other call to the policy service, which answers the
  // components of the stack only.
  policyClientSecret: string;
  // Language editors open in, unless a document's address asks for another.
  editorLanguage: EditorLanguage;
  // How often the portal checks the clearances of the people who hold an
  // editing session's configuration.
  clearanceCheckSeconds: number;
  // Whether the portal exports a sealed copy of a document to whoever may
  // download it; when it does not, the list does not offer it and its address
  // answers 404.
  sealedCopyExport: boolean;
  // Whether the labelling panel, its bubble and the portion pages refuse to
  // copy a protected portion's text out, and whether the panel looks in a text
  // document or a workbook for copies in clear of it; the editor's
  // configuration tells the panel, and the portion page tells its script.
  copyGuard: boolean;
  documentsDirectory: string;
  templatesDirectory: string;
  pluginDirectory: string;
  port: number;
  oidc: OidcSettings;
  // Where the journal is kept, with the role that may only add entries and
  // read them.
  journalDatabase: JournalDatabaseSettings;
}

export function loadConfig(env: NodeJS.ProcessEnv): PortalConfig {
  const domain = requireEnv(env, 'DOMAIN');
  // Public host names are part of the deployment, not identifiers: the
  // portal's is registered at the IdP as the redirect URI's host.
  const portalPublicUrl = `https://portail.${domain}`;
  return {
    domain,
    portalPublicUrl,
    docsPublicUrl: `https://docs.${domain}`,
    opentdfPublicUrl: `https://tdf.${domain}`,
    portalInternalUrl: env.PORTAL_INTERNAL_URL ?? 'http://portal:3000',
    onlyofficeInternalUrl: env.ONLYOFFICE_INTERNAL_URL ?? 'http://onlyoffice',
    policyInternalUrl: env.POLICY_INTERNAL_URL ?? 'http://policy:3001',
    opentdfInternalUrl: env.OPENTDF_INTERNAL_URL ?? 'http://opentdf:8080',
    onlyofficeJwtSecret: requireEnv(env, 'ONLYOFFICE_JWT_SECRET'),
    directoryAdministrationSecret: requireEnv(env, 'DIRECTORY_ADMINISTRATION_SECRET'),
    bindingSignatureSecret: requireEnv(env, 'BINDING_SIGNATURE_SECRET'),
    policyClientSecret: requireEnv(env, 'POLICY_CLIENT_SECRET'),
    editorLanguage: readEditorLanguage(env),
    clearanceCheckSeconds: readClearanceCheckSeconds(env),
    sealedCopyExport: readSealedCopyExport(env),
    copyGuard: readCopyGuard(env),
    documentsDirectory: documentsDirectoryFrom(env),
    templatesDirectory: env.TEMPLATES_DIR ?? '/templates',
    pluginDirectory: env.PLUGIN_DIR ?? path.join(import.meta.dirname, '..', 'plugin-dist'),
    port: Number(env.PORT ?? '3000'),
    oidc: {
      issuer: requireEnv(env, 'OIDC_ISSUER'),
      clientId: requireEnv(env, 'OIDC_CLIENT_ID'),
      credentials: readClientCredentials(env),
      scopes: env.OIDC_SCOPES ?? 'openid profile email',
      redirectUri: `${portalPublicUrl}/auth/callback`,
      postLogoutRedirectUri: `${portalPublicUrl}/`,
      administratorsGroup: readAdministratorsGroup(env),
      claimNames: readClaimNames(env),
      resource: env.OIDC_RESOURCE || null,
    },
    journalDatabase: journalDatabaseFrom(env),
  };
}

// Where the portal stores documents; the report of a KAS key reads it too.
export function documentsDirectoryFrom(env: NodeJS.ProcessEnv): string {
  return env.DOCUMENTS_DIR ?? '/data/documents';
}

export function journalDatabaseFrom(env: NodeJS.ProcessEnv): JournalDatabaseSettings {
  return {
    host: env.JOURNAL_DB_HOST ?? 'postgres',
    port: Number(env.JOURNAL_DB_PORT ?? '5432'),
    database: env.JOURNAL_DB_NAME ?? 'opentdf',
    user: env.JOURNAL_DB_USER ?? 'dcs_journal',
    password: requireEnv(env, 'JOURNAL_DB_PASSWORD'),
  };
}

function readEditorLanguage(env: NodeJS.ProcessEnv): EditorLanguage {
  const language = env.EDITOR_LANGUAGE ?? 'en';
  if (!isEditorLanguage(language)) {
    throw new Error(`EDITOR_LANGUAGE must be one of ${EDITOR_LANGUAGES.join(', ')}`);
  }
  return language;
}

function readClearanceCheckSeconds(env: NodeJS.ProcessEnv): number {
  const seconds = Number(env.CLEARANCE_CHECK_SECONDS ?? '60');
  if (!Number.isInteger(seconds) || seconds <= 0) {
    throw new Error('CLEARANCE_CHECK_SECONDS must be a positive number of seconds');
  }
  return seconds;
}

// Unset or empty, the export is on: it is the default, and a deployment that
// cannot let a document leave the platform sealed turns it off.
function readSealedCopyExport(env: NodeJS.ProcessEnv): boolean {
  const setting = env.SEALED_COPY_EXPORT || 'true';
  if (setting !== 'true' && setting !== 'false') {
    throw new Error('SEALED_COPY_EXPORT must be true or false');
  }
  return setting === 'true';
}

// Unset or empty, the guard is on: it is the default, and a deployment whose
// people must be able to copy portions' text, and need no warning of a copy in
// clear, turns it off.
function readCopyGuard(env: NodeJS.ProcessEnv): boolean {
  const setting = env.COPY_GUARD || 'true';
  if (setting !== 'true' && setting !== 'false') {
    throw new Error('COPY_GUARD must be true or false');
  }
  return setting === 'true';
}

// The output size of SHA-256, below which RFC 7518 forbids a key for HS256.
const HS256_MINIMUM_KEY_BYTES = 32;

// Unset or empty, private_key_jwt: the portal's keys, which its token keeps
// (PKCS11_MODULE, PKCS11_TOKEN_LABEL, PKCS11_PIN) under the labels that the
// settings give (portalKeyLabelsFrom), sign its assertions and decrypt the ID
// tokens that a provider encrypts to it. For a provider that cannot verify a
// signature, client_secret_jwt authenticates the assertions with an HMAC
// keyed by OIDC_CLIENT_SECRET; for one that cannot do better,
// client_secret_basic or client_secret_post send that secret. With a secret,
// the portal decrypts nothing.
function readClientCredentials(env: NodeJS.ProcessEnv): ClientCredentials {
  const method = env.OIDC_TOKEN_ENDPOINT_AUTH_METHOD || 'private_key_jwt';
  if (!isTokenEndpointAuthMethod(method)) {
    throw new Error(`OIDC_TOKEN_ENDPOINT_AUTH_METHOD must be one of ${TOKEN_ENDPOINT_AUTH_METHODS.join(', ')}`);
  }
  const signsRequests = readSignedAuthorizationRequest(env);
  if (method === 'private_key_jwt') {
    return { method, token: tokenSettingsFrom(env, 'portal'), keys: portalKeyLabelsFrom(env), signsRequests };
  }
  const secret = requireEnv(env, 'OIDC_CLIENT_SECRET');
  if (method === 'client_secret_jwt') {
    if (Buffer.byteLength(secret, 'utf8') < HS256_MINIMUM_KEY_BYTES) {
      throw new Error(`OIDC_CLIENT_SECRET must hold at least ${HS256_MINIMUM_KEY_BYTES} bytes with client_secret_jwt, whose HMAC it keys (RFC 7518, section 3.2)`);
    }
    return { method, secret, signsRequests };
  }
  // A password authenticates the portal, not what it sends.
  if (signsRequests) {
    throw new Error(`OIDC_SIGNED_AUTHORIZATION_REQUEST needs private_key_jwt or client_secret_jwt: with ${method}, the portal has no key to sign its requests with`);
  }
  return { method, secret };
}

// Unset or empty, the authorization requests are not signed: every provider
// takes them so, where some do not read a signed one.
function readSignedAuthorizationRequest(env: NodeJS.ProcessEnv): boolean {
  const setting = env.OIDC_SIGNED_AUTHORIZATION_REQUEST || 'false';
  if (setting !== 'true' && setting !== 'false') {
    throw new Error('OIDC_SIGNED_AUTHORIZATION_REQUEST must be true or false');
  }
  return setting === 'true';
}

// The names of the claims the portal reads: those OIDC_CLAIM_NAMES gives,
// standard unless set, or uri; each of OIDC_NAME_CLAIM, OIDC_EMAIL_CLAIM,
// OIDC_USERNAME_CLAIM and OIDC_GROUPS_CLAIM, when set, names its claim
// instead.
function readClaimNames(env: NodeJS.ProcessEnv): ClaimNames {
  const preset = env.OIDC_CLAIM_NAMES || 'standard';
  if (preset !== 'standard' && preset !== 'uri') {
    throw new Error('OIDC_CLAIM_NAMES must be standard or uri');
  }
  const names = preset === 'uri' ? URI_CLAIM_NAMES : STANDARD_CLAIM_NAMES;
  return {
    name: env.OIDC_NAME_CLAIM || names.name,
    email: env.OIDC_EMAIL_CLAIM || names.email,
    username: env.OIDC_USERNAME_CLAIM || names.username,
    groups: env.OIDC_GROUPS_CLAIM || names.groups,
  };
}

// Unset or empty, the group the standalone IdP registers, as the policy
// service and OpenTDF's start script also default to.
function readAdministratorsGroup(env: NodeJS.ProcessEnv): string {
  const group = env.ADMINISTRATORS_GROUP ?? '';
  return group === '' ? 'dcs-maquette-admin' : group;
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}
