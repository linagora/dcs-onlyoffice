import { applyOpentdfState } from './provisioning/apply.ts';
import { field, fetchJson } from './provisioning/json.ts';
import { applyKasKey, kasKeyPeriods } from './provisioning/kas-key.ts';
import { OpentdfPlatform } from './provisioning/platform.ts';
import { opentdfStateOf, type PolicyService, policyNames } from './provisioning/policy-service.ts';

// One-shot job: makes a hybrid post-quantum key the KAS's base key, then
// applies to OpenTDF the state the policy service derives from each SPIF
// (ADR 0003), with a client of the IdP that OpenTDF makes an administrator. It
// runs once OpenTDF and the policy service are healthy, and running it again
// changes nothing. A new KAS_KEY_ID rotates the KAS's key (ADR 0017).

// Named by every envelope whose key it wraps, unless KAS_KEY_ID names another.
const DEFAULT_KAS_KEY_ID = 'hybrid-1';
// The key registry keeps at most 36 characters; these few travel unchanged
// in every envelope's manifest.
const KAS_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,36}$/;

interface Settings {
  policyService: PolicyService;
  opentdfUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  kasUri: string;
  kasKeyId: string;
  kasRootKey: Uint8Array;
}

function readSettings(env: NodeJS.ProcessEnv): Settings {
  const required = (name: string): string => {
    const value = env[name] ?? '';
    if (value === '') {
      throw new Error(`${name} is not set`);
    }
    return value;
  };
  const kasRootKey = required('KAS_ROOT_KEY');
  if (!/^[0-9a-f]{64}$/i.test(kasRootKey)) {
    throw new Error('KAS_ROOT_KEY is not 32 bytes in hex');
  }
  const kasKeyId = env.KAS_KEY_ID || DEFAULT_KAS_KEY_ID;
  if (!KAS_KEY_ID_PATTERN.test(kasKeyId)) {
    throw new Error('KAS_KEY_ID must be 1 to 36 letters, digits, dots, underscores or hyphens');
  }
  return {
    // The job is one of the policy service's clients, which share a secret.
    policyService: { url: env.POLICY_URL ?? 'http://policy:3001', secret: required('POLICY_CLIENT_SECRET') },
    opentdfUrl: env.OPENTDF_URL ?? 'http://opentdf:8080',
    issuer: required('OIDC_ISSUER'),
    clientId: required('PROVISIONER_CLIENT_ID'),
    clientSecret: required('PROVISIONER_CLIENT_SECRET'),
    kasUri: required('KAS_URI'),
    kasKeyId,
    kasRootKey: Buffer.from(kasRootKey, 'hex'),
  };
}

// Job output, one JSON line per event, like the services' logs.
function report(level: 'info' | 'warn' | 'error', msg: string, details: Record<string, unknown> = {}): void {
  const stream = level === 'info' ? process.stdout : process.stderr;
  stream.write(`${JSON.stringify({ level, time: Date.now(), msg, ...details })}\n`);
}

// The client credentials grant, at the token endpoint of the issuer's
// discovery document. RFC 6749 section 2.3.1 URL-encodes the credentials, and
// LemonLDAP::NG refuses the grant without a scope.
async function clientCredentialsToken(settings: Settings): Promise<string> {
  const base = settings.issuer.endsWith('/') ? settings.issuer : `${settings.issuer}/`;
  const discovery = await fetchJson(new URL('.well-known/openid-configuration', base));
  const tokenEndpoint = field(discovery.body, 'token_endpoint');
  if (typeof tokenEndpoint !== 'string') {
    throw new Error(`the discovery document of ${settings.issuer} names no token endpoint`);
  }
  const credentials = `${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`;
  const answer = await fetchJson(tokenEndpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(credentials).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'openid' }),
  });
  const token = field(answer.body, 'access_token');
  if (answer.status !== 200 || typeof token !== 'string') {
    throw new Error(`the IdP refused a token to ${settings.clientId} (${answer.status} ${String(field(answer.body, 'error'))})`);
  }
  return token;
}

async function provision(settings: Settings): Promise<boolean> {
  const platform = new OpentdfPlatform(settings.opentdfUrl, await clientCredentialsToken(settings));
  const kasKey = { kasUri: settings.kasUri, keyId: settings.kasKeyId, rootKey: settings.kasRootKey };
  const named = { kasUri: kasKey.kasUri, keyId: kasKey.keyId };
  const outcome = await applyKasKey(platform, kasKey);
  if (outcome.status === 'rotated-out') {
    // The KAS goes on sealing for the key that replaced it: the job never
    // brings back a key rotated out, which may be compromised.
    report('warn', 'KAS key setting names a key rotated out', { ...named, activeKeyId: outcome.activeKeyId });
  } else {
    if (outcome.rotatedOut !== null) {
      report('info', 'KAS key rotated', {
        ...named,
        rotatedOut: outcome.rotatedOut.keyId,
        rotatedOutCreatedAt: outcome.rotatedOut.createdAt,
        rotatedAt: new Date().toISOString(),
      });
    }
    report('info', 'KAS key provisioned', { ...named, changes: outcome.changes });
  }
  // Every key with the period it sealed for, which the report of its
  // compromise gives, at each run: a container that Compose recreates no
  // longer shows the earlier runs' lines.
  report('info', 'KAS keys', { kasUri: kasKey.kasUri, keys: await kasKeyPeriods(platform, kasKey.kasUri) });
  let provisioned = true;
  for (const policy of await policyNames(settings.policyService)) {
    const derived = await opentdfStateOf(settings.policyService, policy);
    if (!derived.ok) {
      report('error', 'Policy not provisioned', { policy, reason: derived.error });
      provisioned = false;
      continue;
    }
    const changes = await applyOpentdfState(platform, derived.state);
    report('info', 'Policy provisioned', { policy, namespace: derived.state.namespace, changes });
  }
  return provisioned;
}

try {
  process.exitCode = (await provision(readSettings(process.env))) ? 0 : 1;
} catch (error: unknown) {
  report('error', 'Provisioning failed', { reason: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
}
