import { labelAuthorityKey } from './label-authority-token.ts';
import { provisionedCertificate } from './provisioning/label-authority-token.ts';

// Readies the label authority's token for the policy service, then exits:
// the key the policy service signs with, generated in the token, and its
// certificate beside it. It writes that certificate, PEM, to its output.
// Running it again changes nothing; under a new key label, it readies a new
// key, as a change of key needs. A key the token holds no certificate for
// gets the one BINDING_SIGNING_CERTIFICATE gives, which the deployment's own
// authority issued, else one the demo authority issues with the key
// BINDING_AUTHORITY_KEY gives; all base64-encoded PEM, as deploy/.env keeps
// them. Without either, it names the public key to certify.

function decodedPem(name: string): string {
  return Buffer.from(process.env[name] ?? '', 'base64').toString('utf8');
}

// The first certificate of BINDING_TRUST_ANCHORS is the demo authority's.
function firstCertificate(pem: string): string {
  return /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/.exec(pem)?.[0] ?? '';
}

try {
  const { token, keyLabel } = labelAuthorityKey(process.env);
  const soPin = process.env.PKCS11_SO_PIN ?? '';
  const authorityKey = decodedPem('BINDING_AUTHORITY_KEY');
  const givenCertificate = decodedPem('BINDING_SIGNING_CERTIFICATE');
  const certificate = await provisionedCertificate({
    ...token,
    keyLabel,
    soPin: soPin === '' ? null : soPin,
    certificate: givenCertificate === '' ? null : givenCertificate,
    authority: authorityKey === '' ? null : { privateKey: authorityKey, certificate: firstCertificate(decodedPem('BINDING_TRUST_ANCHORS')) },
  });
  process.stdout.write(certificate);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
