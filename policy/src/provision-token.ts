import { algorithmSettingFrom, signingCurveFor } from './algorithms.ts';
import { labelAuthorityKeys } from './label-authority-token.ts';
import { givenCertificate, provisioningSettingsFrom, writeCertificates } from './provisioning/job-settings.ts';
import { type KeyProvisioning, provisionedCertificates } from './provisioning/token.ts';

// Readies the label authority's token for the policy service, then exits:
// the two keys the policy service signs with, generated in the token, and
// their certificates beside them (ADR 0013). The key that signs document
// label bindings is on the curve of the algorithm it signs with, which
// ALGORITHMS, the algorithm setting, gives. It writes each certificate, PEM,
// to its output, after a line that names its key: the key that signs
// document label bindings, then the key that signs bound labels. Running it
// again changes nothing; under a new key label, it readies a new key, as a
// change of key needs. A key the token holds no certificate for gets the one
// BINDING_SIGNING_CERTIFICATE or BOUND_LABEL_SIGNING_CERTIFICATE gives, which
// the deployment's own authority issued, else one the demo authority issues
// with the key BINDING_AUTHORITY_KEY gives; all base64-encoded PEM, as
// deploy/.env keeps them. Without either, it names the public key to certify.
// The certificates of the authorities that either setting gives after the
// key's certificate, which certify it, go into the token as well.

// The one key of earlier versions, which the token may hold under either
// label on another curve, signed bound labels too.
const HELD_ON_ANOTHER_CURVE =
  'If that key signed bound labels, as the one key of earlier versions did, add its certificate to BINDING_PREVIOUS_CERTIFICATES, so that the portions it sealed still open without a warning';

try {
  const { token, keyLabels } = labelAuthorityKeys(process.env);
  const { signWith } = algorithmSettingFrom(process.env.ALGORITHMS ?? '').bindingSignatures;
  const keys: KeyProvisioning[] = [
    {
      label: keyLabels.binding,
      labelSetting: 'BINDING_SIGNING_KEY_LABEL',
      curve: signingCurveFor(signWith.signature).name,
      use: 'sig',
      purpose: 'signs document label bindings',
      demoSubject: 'CN=DCS ONLYOFFICE demo binding signer',
      certificate: givenCertificate(process.env, 'BINDING_SIGNING_CERTIFICATE'),
      heldOnAnotherCurve: HELD_ON_ANOTHER_CURVE,
    },
    {
      label: keyLabels.boundLabel,
      labelSetting: 'BOUND_LABEL_SIGNING_KEY_LABEL',
      curve: 'P-256',
      use: 'sig',
      purpose: 'signs bound labels',
      demoSubject: 'CN=DCS ONLYOFFICE demo bound label signer',
      certificate: givenCertificate(process.env, 'BOUND_LABEL_SIGNING_CERTIFICATE'),
      heldOnAnotherCurve: HELD_ON_ANOTHER_CURVE,
    },
  ];
  writeCertificates(await provisionedCertificates({ ...token, keys, ...provisioningSettingsFrom(process.env) }));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
