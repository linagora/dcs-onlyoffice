import { algorithmSettingFrom, signingCurveFor } from './algorithms.ts';
import { labelAuthorityKeys } from './label-authority-token.ts';
import { certificatesIn } from './pem.ts';
import { type KeyProvisioning, provisionedCertificates } from './provisioning/label-authority-token.ts';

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

function decodedPem(name: string): string {
  return Buffer.from(process.env[name] ?? '', 'base64').toString('utf8');
}

function givenCertificate(name: string): string | null {
  const certificate = decodedPem(name);
  return certificate === '' ? null : certificate;
}

// The first certificate of BINDING_TRUST_ANCHORS is the demo authority's.
function firstCertificate(pem: string): string {
  return certificatesIn(pem)[0]?.toString() ?? '';
}

try {
  const { token, keyLabels } = labelAuthorityKeys(process.env);
  const soPin = process.env.PKCS11_SO_PIN ?? '';
  const authorityKey = decodedPem('BINDING_AUTHORITY_KEY');
  const { signWith } = algorithmSettingFrom(process.env.ALGORITHMS ?? '').bindingSignatures;
  const keys: KeyProvisioning[] = [
    {
      label: keyLabels.binding,
      labelSetting: 'BINDING_SIGNING_KEY_LABEL',
      curve: signingCurveFor(signWith.signature).name,
      signs: 'document label bindings',
      demoSubject: 'CN=DCS ONLYOFFICE demo binding signer',
      certificate: givenCertificate('BINDING_SIGNING_CERTIFICATE'),
    },
    {
      label: keyLabels.boundLabel,
      labelSetting: 'BOUND_LABEL_SIGNING_KEY_LABEL',
      curve: 'P-256',
      signs: 'bound labels',
      demoSubject: 'CN=DCS ONLYOFFICE demo bound label signer',
      certificate: givenCertificate('BOUND_LABEL_SIGNING_CERTIFICATE'),
    },
  ];
  const provisioned = await provisionedCertificates({
    ...token,
    keys,
    soPin: soPin === '' ? null : soPin,
    authority: authorityKey === '' ? null : { privateKey: authorityKey, certificate: firstCertificate(decodedPem('BINDING_TRUST_ANCHORS')) },
  });
  for (const { key, certificate } of provisioned) {
    process.stdout.write(`Key "${key.label}", which signs ${key.signs}:\n${certificate}`);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
