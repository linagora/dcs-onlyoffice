import { writeFile } from 'node:fs/promises';
import { publicKeySet, tokenSettingsFrom } from '@dcs/pkcs11';
import { givenCertificate, provisioningSettingsFrom, writeCertificates } from './provisioning/job-settings.ts';
import { provisionedCertificates } from './provisioning/token.ts';

// Readies the portal's token, then exits, as the job of the label authority's
// token does for its own: the keys with which the portal signs the assertions
// that authenticate it to the identity provider (private_key_jwt, RFC 7523),
// EC P-256 keys generated in the token, each with its certificate beside it.
// CLIENT_ASSERTION_KEY_LABEL names the key the portal signs with,
// portal-client unless set, and CLIENT_ASSERTION_PUBLISHED_KEY_LABELS, which
// separates labels with blanks, the keys it publishes beside: the next key
// before a change of key, which the job readies, the previous one after it.
// A key the token holds no certificate for gets the one that
// CLIENT_ASSERTION_CERTIFICATE gives among those it holds, which the
// deployment's own authority issued, else one the demo authority issues;
// without either, the job names the public key to certify. It writes each
// certificate, PEM, to its output, after a line that names its key; and, to
// the file that PUBLIC_KEY_SET names if set, the public key set of those
// keys, which an identity provider that does not read the portal's jwks_uri
// takes instead. Running it again changes nothing.

const DEFAULT_KEY_LABEL = 'portal-client';

try {
  const token = tokenSettingsFrom(process.env, 'portal');
  const keyLabel = process.env.CLIENT_ASSERTION_KEY_LABEL || DEFAULT_KEY_LABEL;
  const publishedKeyLabels = (process.env.CLIENT_ASSERTION_PUBLISHED_KEY_LABELS ?? '').split(/\s+/).filter((label) => label !== '' && label !== keyLabel);
  const certificate = givenCertificate(process.env, 'CLIENT_ASSERTION_CERTIFICATE');
  writeCertificates(
    await provisionedCertificates({
      ...token,
      keys: [
        { label: keyLabel, labelSetting: 'CLIENT_ASSERTION_KEY_LABEL' },
        ...publishedKeyLabels.map((label) => ({ label, labelSetting: 'CLIENT_ASSERTION_PUBLISHED_KEY_LABELS' })),
      ].map(({ label, labelSetting }) => ({
        label,
        labelSetting,
        curve: 'P-256',
        signs: "the portal's client assertions",
        demoSubject: 'CN=DCS ONLYOFFICE demo portal client',
        certificate,
        heldOnAnotherCurve: null,
      })),
      ...provisioningSettingsFrom(process.env),
    }),
  );
  const keySetFile = process.env.PUBLIC_KEY_SET ?? '';
  if (keySetFile !== '') {
    await writeFile(keySetFile, `${JSON.stringify(publicKeySet(token, [keyLabel, ...publishedKeyLabels]), null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
