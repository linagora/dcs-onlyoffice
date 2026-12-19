import { certificatesIn } from '../pem.ts';
import type { DemoAuthority, ProvisionedKey } from './token.ts';

// What the jobs that ready a token read from their settings, which keep
// certificates and keys base64-encoded, as deploy/.env does, and what they
// write.

function decodedPem(environment: NodeJS.ProcessEnv, name: string): string {
  return Buffer.from(environment[name] ?? '', 'base64').toString('utf8');
}

// The certificate that a setting gives, followed by the chain of the
// authority that issued it, PEM, null when the setting is unset.
export function givenCertificate(environment: NodeJS.ProcessEnv, name: string): string | null {
  const certificate = decodedPem(environment, name);
  return certificate === '' ? null : certificate;
}

// The security officer's PIN, PKCS11_SO_PIN, with which a job initialises
// its token in a free slot, null when unset; and the demo authority, which
// certifies the keys that no certificate is given for: the key
// BINDING_AUTHORITY_KEY gives, and the first certificate of
// BINDING_TRUST_ANCHORS, which is the demo authority's, null without the key.
export function provisioningSettingsFrom(environment: NodeJS.ProcessEnv): { soPin: string | null; authority: DemoAuthority | null } {
  const soPin = environment.PKCS11_SO_PIN ?? '';
  const authorityKey = decodedPem(environment, 'BINDING_AUTHORITY_KEY');
  const authorityCertificate = (): string => certificatesIn(decodedPem(environment, 'BINDING_TRUST_ANCHORS'))[0]?.toString() ?? '';
  return {
    soPin: soPin === '' ? null : soPin,
    authority: authorityKey === '' ? null : { privateKey: authorityKey, certificate: authorityCertificate() },
  };
}

// Writes each certificate, PEM, to the job's output, after a line that names
// its key and what it signs.
export function writeCertificates(provisioned: readonly ProvisionedKey[]): void {
  for (const { key, certificate } of provisioned) {
    process.stdout.write(`Key "${key.label}", which signs ${key.signs}:\n${certificate}`);
  }
}
