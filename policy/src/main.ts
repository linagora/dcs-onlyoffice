import { PostgresClearanceStore } from './directory/store.ts';
import { labelAuthorityKey } from './label-authority-token.ts';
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

const options: PolicyServerOptions = {
  spifDirectory: process.env.SPIF_DIR ?? '/spif',
  rollupRule,
  markingLanguage: process.env.MARKING_LANGUAGE ?? 'fr',
  portionLockLeaseMs: portionLockLeaseSeconds * 1000,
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

// The service signs bindings with the label authority's key, which a PKCS#11
// token keeps with its certificate, never a setting (ADR 0012). Without the
// token's library, or the secret the service shares with the portal, it signs
// no binding; a token it cannot open, or that holds no such key and
// certificate, stops it from starting. The certificates of the authorities
// trusted to issue signing certificates, their revocation lists and the
// previous signing certificates are base64-encoded PEM, which keeps each on
// one line of deploy/.env, and may hold several. Without authorities, the
// signing certificate alone is trusted.
const pkcs11Module = process.env.PKCS11_MODULE ?? '';
const signatureSecret = process.env.BINDING_SIGNATURE_SECRET ?? '';
if (pkcs11Module !== '' && signatureSecret !== '') {
  const { token, keyLabel } = labelAuthorityKey(process.env);
  options.bindingSignature = {
    secret: signatureSecret,
    signer: tokenSigner(token, keyLabel),
    trustAnchors: decodedPem(process.env.BINDING_TRUST_ANCHORS ?? ''),
    revocationLists: decodedPem(process.env.BINDING_REVOCATION_LISTS ?? ''),
    previousCertificates: decodedPem(process.env.BINDING_PREVIOUS_CERTIFICATES ?? ''),
  };
}

function decodedPem(base64: string): string {
  return Buffer.from(base64, 'base64').toString('utf8');
}

const server = await buildPolicyServer(options);
await server.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? '3001') });
