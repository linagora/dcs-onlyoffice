import { PostgresClearanceStore } from './directory/store.ts';
import { certificatesInToken, labelAuthorityKeys } from './label-authority-token.ts';
import { isRollupRule, ROLLUP_RULES } from './rollup.ts';
import { buildPolicyServer, type PolicyServerOptions } from './server.ts';
import { tokenSigner } from './token-signer.ts';

const rollupRule = process.env.ROLLUP_RULE ?? 'clear-parts';
if (!isRollupRule(rollupRule)) {
  throw new Error(`ROLLUP_RULE must be one of ${ROLLUP_RULES.join(', ')}`);
}

const portionLockLeaseSeconds = Number(process.env.PORTION_LOCK_LEASE_SECONDS ?? '300');
if (!Number.isInteger(portionLockLeaseSeconds) || portionLockLeaseSeconds <= 0) {
  throw new Error('PORTION_LOCK_LEASE_SECONDS must be a positive number of seconds');
}

// The service answers its clients only, the portal and the provisioning job,
// which share this secret with it.
const clientSecret = process.env.POLICY_CLIENT_SECRET ?? '';
if (clientSecret === '') {
  throw new Error('POLICY_CLIENT_SECRET must be set: the policy service answers its clients only');
}

const options: PolicyServerOptions = {
  spifDirectory: process.env.SPIF_DIR ?? '/spif',
  clientSecret,
  rollupRule,
  markingLanguage: process.env.MARKING_LANGUAGE ?? 'fr',
  portionLockLeaseMs: portionLockLeaseSeconds * 1000,
  // ALGORITHMS, the algorithm setting, is JSON; empty, Version 2's tables
  // hold.
  algorithms: process.env.ALGORITHMS ?? '',
  logger: true,
};
// Without a label mapping, stored documents get no sensitivity label.
const labelMappingFile = process.env.LABEL_MAPPING_FILE ?? '';
if (labelMappingFile !== '') {
  options.labelMappingFile = labelMappingFile;
}
// Unset or empty, the administrators are those of the standalone IdP's group.
const administratorsGroup = process.env.ADMINISTRATORS_GROUP ?? '';
if (administratorsGroup !== '') {
  options.administratorsGroup = administratorsGroup;
}
// Without a database, the service runs without a clearance directory.
const directoryHost = process.env.DIRECTORY_DB_HOST ?? '';
if (directoryHost !== '') {
  options.clearanceDirectory = {
    store: new PostgresClearanceStore({
      host: directoryHost,
      port: Number(process.env.DIRECTORY_DB_PORT ?? '5432'),
      database: process.env.DIRECTORY_DB_NAME ?? 'opentdf',
      user: process.env.DIRECTORY_DB_USER ?? 'dcs_directory',
      password: process.env.DIRECTORY_DB_PASSWORD ?? '',
    }),
    seedFolder: process.env.DIRECTORY_SEED_DIR ?? null,
  };
  // Without the secret it shares with the portal, nobody administers the directory.
  const administrationSecret = process.env.DIRECTORY_ADMINISTRATION_SECRET ?? '';
  if (administrationSecret !== '') {
    options.directoryAdministrationSecret = administrationSecret;
  }
}

// A revocation list is trusted up to its next update and, when
// BINDING_STATUS_MAX_AGE_HOURS is set, no longer than that after it was
// issued.
const statusMaxAgeHours = process.env.BINDING_STATUS_MAX_AGE_HOURS ?? '';
if (statusMaxAgeHours !== '' && !(Number(statusMaxAgeHours) > 0)) {
  throw new Error('BINDING_STATUS_MAX_AGE_HOURS must be a positive number of hours, or empty for no maximum age');
}

// The status of a certificate is also fetched from the distribution points
// and the OCSP responders it names, unless BINDING_STATUS_FETCH is false, for
// a deployment that cannot reach them or will not. Unset or empty, it is.
const statusFetch = process.env.BINDING_STATUS_FETCH || 'true';
if (statusFetch !== 'true' && statusFetch !== 'false') {
  throw new Error('BINDING_STATUS_FETCH must be true or false');
}

// The service signs document label bindings and bound labels with the label
// authority's two keys, which a PKCS#11 token keeps with their certificates,
// never a setting (ADR 0012, ADR 0013). Without the token's library, or the
// secret the service shares with the portal, it signs nothing; a token it
// cannot open, or that does not hold both keys and their certificates, stops
// it from starting. Certification paths go through the certificates the
// token keeps. The certificates of the trust anchors, the revocation lists
// and the previous certificates of the key that signs bound labels are
// base64-encoded PEM, which keeps each on one line of deploy/.env, and may
// hold several. Without trust anchors, the binding signing certificate alone
// is trusted.
const pkcs11Module = process.env.PKCS11_MODULE ?? '';
const signatureSecret = process.env.BINDING_SIGNATURE_SECRET ?? '';
if (pkcs11Module !== '' && signatureSecret !== '') {
  const { token, keyLabels } = labelAuthorityKeys(process.env);
  options.bindingSignature = {
    secret: signatureSecret,
    signer: tokenSigner(token, keyLabels.binding),
    boundLabelSigner: tokenSigner(token, keyLabels.boundLabel),
    tokenCertificates: certificatesInToken(token),
    trustAnchors: decodedPem(process.env.BINDING_TRUST_ANCHORS ?? ''),
    revocationLists: decodedPem(process.env.BINDING_REVOCATION_LISTS ?? ''),
    previousCertificates: decodedPem(process.env.BINDING_PREVIOUS_CERTIFICATES ?? ''),
    statusMaxAgeMs: statusMaxAgeHours === '' ? null : Number(statusMaxAgeHours) * 60 * 60 * 1000,
    fetchStatuses: statusFetch === 'true',
  };
}

function decodedPem(base64: string): string {
  return Buffer.from(base64, 'base64').toString('utf8');
}

const server = await buildPolicyServer(options);
await server.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? '3001') });
