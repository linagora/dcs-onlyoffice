import { writeFile } from 'node:fs/promises';
import { portalKeyLabelsFrom, portalKeySet, tokenSettingsFrom } from '@dcs/pkcs11';
import { givenCertificate, provisioningSettingsFrom, writeCertificates } from './provisioning/job-settings.ts';
import { type KeyProvisioning, provisionedCertificates } from './provisioning/token.ts';

// Readies the portal's token, then exits, as the job of the label authority's
// token does for its own: EC P-256 keys generated in the token, each with its
// certificate beside it. Some keys sign the assertions that authenticate the
// portal to the identity provider (private_key_jwt, RFC 7523):
// CLIENT_ASSERTION_KEY_LABEL names the key the portal signs with,
// portal-client unless set, and CLIENT_ASSERTION_PUBLISHED_KEY_LABELS, which
// separates labels with blanks, the keys it publishes beside: the next key
// before a change of key, which the job readies, the previous one after it.
// Another key agrees on the secrets with which the portal decrypts the ID
// tokens that providers encrypt to it (ADR 0016): TOKEN_DECRYPTION_KEY_LABEL
// names it, portal-decryption unless set. A key the token holds no
// certificate for gets the one that CLIENT_ASSERTION_CERTIFICATE, or
// TOKEN_DECRYPTION_CERTIFICATE, gives among those it holds, which the
// deployment's own authority issued, else one the demo authority issues;
// without either, the job names the public key to certify. It writes each
// certificate, PEM, to its output, after a line that names its key; and, to
// the file that PUBLIC_KEY_SET names if set, the public key set that the
// portal publishes, which an identity provider that does not read the
// portal's jwks_uri takes instead. Running it again changes nothing, and it
// deletes no key: the keys that decrypted before a change of key still
// decrypt.

try {
  const token = tokenSettingsFrom(process.env, 'portal');
  const labels = portalKeyLabelsFrom(process.env);
  const assertionCertificate = givenCertificate(process.env, 'CLIENT_ASSERTION_CERTIFICATE');
  const signingKeys: KeyProvisioning[] = [
    { label: labels.assertionKey, labelSetting: 'CLIENT_ASSERTION_KEY_LABEL' },
    ...labels.publishedAssertionKeys.map((label) => ({ label, labelSetting: 'CLIENT_ASSERTION_PUBLISHED_KEY_LABELS' })),
  ].map(({ label, labelSetting }) => ({
    label,
    labelSetting,
    curve: 'P-256',
    use: 'sig',
    purpose: "signs the portal's client assertions",
    demoSubject: 'CN=DCS ONLYOFFICE demo portal client',
    certificate: assertionCertificate,
    heldOnAnotherCurve: null,
  }));
  const decryptionKey: KeyProvisioning = {
    label: labels.decryptionKey,
    labelSetting: 'TOKEN_DECRYPTION_KEY_LABEL',
    curve: 'P-256',
    use: 'enc',
    purpose: 'decrypts the ID tokens that providers encrypt to the portal',
    demoSubject: 'CN=DCS ONLYOFFICE demo portal decryption',
    certificate: givenCertificate(process.env, 'TOKEN_DECRYPTION_CERTIFICATE'),
    heldOnAnotherCurve: null,
  };
  writeCertificates(await provisionedCertificates({ ...token, keys: [...signingKeys, decryptionKey], ...provisioningSettingsFrom(process.env) }));
  // Refuses, whether or not a file takes the set, a key to encrypt to that
  // also signs, under another label. A previous key may have signed: the
  // portal still decrypts with it while the deployment leaves such a key.
  const keySet = portalKeySet(token, labels);
  const keySetFile = process.env.PUBLIC_KEY_SET ?? '';
  if (keySetFile !== '') {
    await writeFile(keySetFile, `${JSON.stringify(keySet, null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
