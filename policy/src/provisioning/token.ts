import 'reflect-metadata';
import { createPrivateKey, createPublicKey, type KeyObject, randomBytes, webcrypto, X509Certificate } from 'node:crypto';
import { bufferAttribute, certificateLabelled, certificatesKept, closeSession, type KeyUse, loaded, loggedIn, objectLabelled, slotOf, type TokenSettings } from '@dcs/pkcs11';
import * as x509 from '@peculiar/x509';
import pkcs11js from 'pkcs11js';
import type { Handle, Template } from 'pkcs11js';
import { chainAmong, sameCertificate } from '../certification-paths.ts';
import { certificatesIn } from '../pem.ts';
import { distinguishedNameOf } from '../signature-trust.ts';

// Readies a token before its holder uses it, the label authority's (ADR
// 0012) or the portal's (ADR 0015, ADR 0016): the token, its keys, the
// certificate kept beside each key, and the certificates of the authorities
// given with it, which certify it.

x509.cryptoProvider.set(webcrypto);

// The demo certificate authority, which stands in for the deployment's own
// PKI: its key and its certificate, as PEM.
export interface DemoAuthority {
  privateKey: string;
  certificate: string;
}

// The curves of the keys: the label authority's key that signs document
// label bindings is on the curve its signing algorithm pairs with, P-384 for
// ecdsa-sha384 by default, P-256 for ecdsa-sha256, P-521 for ecdsa-sha512;
// its key that signs bound labels with ES256 is on P-256 (ADR 0013), as the
// portal's keys are.
export type Curve = 'P-256' | 'P-384' | 'P-521';

// A curve as CKA_EC_PARAMS gives it, the DER of its object identifier, and
// the bytes of each coordinate of its points.
const CURVES: Readonly<Record<Curve, { parameters: Buffer; coordinateBytes: number }>> = {
  'P-256': { parameters: Buffer.from('06082a8648ce3d030107', 'hex'), coordinateBytes: 32 },
  'P-384': { parameters: Buffer.from('06052b81040022', 'hex'), coordinateBytes: 48 },
  'P-521': { parameters: Buffer.from('06052b81040023', 'hex'), coordinateBytes: 66 },
};

const CURVE_NAMES = Object.keys(CURVES) as Curve[]; // SAFETY: the keys of the object just above

// What the token lets a key do, for each of its uses: sign, or agree with
// another party's public key on a secret (ECDH), with which its holder
// decrypts what others encrypt to it. The attributes of the key pair that
// the token generates for that use alone, the attribute that says the key
// can, the key usage of its certificate, and what the key does, as messages
// say it.
const USES: Readonly<Record<KeyUse, { publicKey: Template; privateKey: Template; capability: number; certificateUsage: x509.KeyUsageFlags; does: string }>> = {
  sig: {
    publicKey: [{ type: pkcs11js.CKA_VERIFY, value: true }],
    privateKey: [
      { type: pkcs11js.CKA_SIGN, value: true },
      { type: pkcs11js.CKA_DERIVE, value: false },
    ],
    capability: pkcs11js.CKA_SIGN,
    certificateUsage: x509.KeyUsageFlags.digitalSignature,
    does: 'sign',
  },
  enc: {
    publicKey: [{ type: pkcs11js.CKA_VERIFY, value: false }],
    privateKey: [
      { type: pkcs11js.CKA_SIGN, value: false },
      { type: pkcs11js.CKA_DERIVE, value: true },
    ],
    capability: pkcs11js.CKA_DERIVE,
    certificateUsage: x509.KeyUsageFlags.keyAgreement,
    does: 'agree on a secret',
  },
};

// A key that the token is to hold: the label it keeps the key and its
// certificate under, and the setting that names that label; the key's curve;
// its use, and what for, as messages say it, such as "signs bound labels";
// the subject of the certificate the demo authority issues for it; the
// certificate, PEM, that the deployment's own authority issued for it,
// followed by the chain of that authority as it delivers it, null for none;
// and what to do with the certificate of a key that the token holds under
// that label on another curve, which the message then gives, null to say
// nothing of it.
export interface KeyProvisioning {
  label: string;
  labelSetting: string;
  curve: Curve;
  use: KeyUse;
  purpose: string;
  demoSubject: string;
  certificate: string | null;
  heldOnAnotherCurve: string | null;
}

// What readying the token needs besides: the security officer's PIN, with
// which a free slot becomes the token when no token has its label, as SoftHSM
// offers one, null to initialise none; the keys; and the demo authority that
// certifies a key the token holds no certificate for otherwise, null for none.
export interface ProvisioningSettings extends TokenSettings {
  soPin: string | null;
  keys: KeyProvisioning[];
  authority: DemoAuthority | null;
}

// A key the token holds, and the certificate it keeps beside it, PEM.
export interface ProvisionedKey {
  key: KeyProvisioning;
  certificate: string;
}
// PKCS#11 pads a token's label to 32 bytes with blanks.
const TOKEN_LABEL_BYTES = 32;
// The certificate the demo authority issues lasts as long as the one the
// demo's setup used to issue with OpenSSL: ten years.
const VALIDITY_MS = 3650 * 24 * 60 * 60 * 1000;
const NOT_BEFORE_MARGIN_MS = 60 * 60 * 1000;

// The slot whose token has the label; when none has it and a security
// officer's PIN is given, a free slot initialised as that token, with the
// user's PIN.
function readyToken(pkcs11: pkcs11js.PKCS11, settings: ProvisioningSettings): Handle {
  const existing = slotOf(pkcs11, settings.tokenLabel);
  if (existing !== null) {
    return existing;
  }
  if (settings.soPin === null) {
    throw new Error(`No token is labelled "${settings.tokenLabel}"`);
  }
  const free = pkcs11.C_GetSlotList(true).find((slot) => (pkcs11.C_GetTokenInfo(slot).flags & pkcs11js.CKF_TOKEN_INITIALIZED) === 0);
  if (free === undefined) {
    throw new Error(`No token is labelled "${settings.tokenLabel}", and no slot is free to initialise one`);
  }
  const padding = TOKEN_LABEL_BYTES - Buffer.byteLength(settings.tokenLabel, 'utf8');
  if (padding < 0) {
    throw new Error(`A token's label holds ${TOKEN_LABEL_BYTES} bytes at most: "${settings.tokenLabel}" is longer`);
  }
  // pkcs11js would pad the label with NUL bytes, where PKCS#11 wants blanks.
  pkcs11.C_InitToken(free, settings.soPin, settings.tokenLabel + ' '.repeat(padding));
  // SoftHSM moves a token it initialises to a slot of its own.
  const slot = slotOf(pkcs11, settings.tokenLabel);
  if (slot === null) {
    throw new Error(`The token "${settings.tokenLabel}" was initialised, but no slot holds it`);
  }
  const session = pkcs11.C_OpenSession(slot, pkcs11js.CKF_SERIAL_SESSION | pkcs11js.CKF_RW_SESSION);
  try {
    pkcs11.C_Login(session, pkcs11js.CKU_SO, settings.soPin);
    pkcs11.C_InitPIN(session, settings.pin);
    pkcs11.C_Logout(session);
  } finally {
    closeSession(pkcs11, session);
  }
  return slot;
}

// The key pair labelled so, generated in the token on the key's curve when it
// holds none, for the key's use alone: the private key never leaves it.
function readyKeyPair(pkcs11: pkcs11js.PKCS11, session: Handle, { label, curve, use }: KeyProvisioning): { privateKey: Handle; publicKey: Handle } {
  const privateKey = objectLabelled(pkcs11, session, pkcs11js.CKO_PRIVATE_KEY, label);
  if (privateKey === null) {
    const id = randomBytes(8);
    const common: Template = [
      { type: pkcs11js.CKA_TOKEN, value: true },
      { type: pkcs11js.CKA_LABEL, value: label },
      { type: pkcs11js.CKA_ID, value: id },
    ];
    return pkcs11.C_GenerateKeyPair(
      session,
      { mechanism: pkcs11js.CKM_EC_KEY_PAIR_GEN },
      [...common, ...USES[use].publicKey, { type: pkcs11js.CKA_EC_PARAMS, value: CURVES[curve].parameters }],
      [
        ...common,
        { type: pkcs11js.CKA_PRIVATE, value: true },
        { type: pkcs11js.CKA_SENSITIVE, value: true },
        { type: pkcs11js.CKA_EXTRACTABLE, value: false },
        ...USES[use].privateKey,
      ],
    );
  }
  const publicKey = objectLabelled(pkcs11, session, pkcs11js.CKO_PUBLIC_KEY, label);
  if (publicKey === null) {
    throw new Error(`The token holds the private key "${label}" but not its public key`);
  }
  return { privateKey, publicKey };
}

// Whether the token lets a private key do what that use needs: sign, or
// derive a secret.
function allows(pkcs11: pkcs11js.PKCS11, session: Handle, privateKey: Handle, use: KeyUse): boolean {
  const [attribute] = pkcs11.C_GetAttributeValue(session, privateKey, [{ type: USES[use].capability }]);
  const value = attribute?.value;
  return Buffer.isBuffer(value) ? value.some((byte) => byte !== 0) : value === true;
}

// Why the token cannot keep a key under that label: it holds one there for
// another use, as a key that signs where the key that decrypts is to be.
function keyForAnotherUse(key: KeyProvisioning): Error {
  return new Error(
    `The token holds under "${key.label}" a key that cannot ${USES[key.use].does}, where the key that ${key.purpose} is to be: set ${key.labelSetting} to a label the token does not hold yet.`,
  );
}

// The curve of a key pair in the token, null when it is none of those the
// label authority signs with.
function curveOf(pkcs11: pkcs11js.PKCS11, session: Handle, publicKey: Handle): Curve | null {
  const parameters = bufferAttribute(pkcs11, session, publicKey, pkcs11js.CKA_EC_PARAMS);
  return CURVE_NAMES.find((curve) => CURVES[curve].parameters.equals(parameters)) ?? null;
}

// The public key of a key pair in the token on that curve, from its point,
// which CKA_EC_POINT gives as a DER octet string, or bare with some tokens.
function publicKeyOf(pkcs11: pkcs11js.PKCS11, session: Handle, publicKey: Handle, curve: Curve): KeyObject {
  const { coordinateBytes } = CURVES[curve];
  const pointBytes = 1 + 2 * coordinateBytes;
  const value = bufferAttribute(pkcs11, session, publicKey, pkcs11js.CKA_EC_POINT);
  const point = value.length === pointBytes ? value : value.subarray(value.length - pointBytes);
  const coordinate = (start: number) => point.subarray(start, start + coordinateBytes).toString('base64url');
  return createPublicKey({ key: { kty: 'EC', crv: curve, x: coordinate(1), y: coordinate(1 + coordinateBytes) }, format: 'jwk' });
}

// Why the token cannot keep a key under that label: it holds one on another
// curve than the key's, as the one key of earlier versions of the label
// authority's token, which signed both document label bindings and bound
// labels, under the label of the key that now signs document label
// bindings. When the key says what to do with the certificate kept beside
// that key, it gives the certificate after that.
function keyOnAnotherCurve(pkcs11: pkcs11js.PKCS11, session: Handle, key: KeyProvisioning, held: Curve | null): Error {
  const kept = key.heldOnAnotherCurve === null ? null : certificateLabelled(pkcs11, session, key.label);
  const certificate = kept === null ? '' : ` ${key.heldOnAnotherCurve}:\n${kept.certificate.toString()}`;
  return new Error(
    `The token holds under "${key.label}" a key ${held === null ? `on none of ${CURVE_NAMES.join(', ')}` : `on ${held}`}, where the key that ${key.purpose} must be on ${key.curve}: set ${key.labelSetting} to a label the token does not hold yet.${certificate}`,
  );
}

function certifies(certificate: X509Certificate, key: KeyObject): boolean {
  return certificate.publicKey.export({ type: 'spki', format: 'der' }).equals(key.export({ type: 'spki', format: 'der' }));
}

// The certificate the demo authority issues for the key, with the extensions
// of an end entity's certificate: a key for digital signatures, or for key
// agreement, no authority. The demo authority signs with its EC P-256 key,
// whatever the key's curve.
async function demoCertificate(publicKey: KeyObject, key: KeyProvisioning, authority: DemoAuthority): Promise<X509Certificate> {
  const authorityKey = createPrivateKey(authority.privateKey);
  if (authorityKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('The demo authority signs with an EC P-256 key only');
  }
  const signingKey = await webcrypto.subtle.importKey('pkcs8', authorityKey.export({ type: 'pkcs8', format: 'der' }), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const subjectKey = await webcrypto.subtle.importKey('spki', publicKey.export({ type: 'spki', format: 'der' }), { name: 'ECDSA', namedCurve: key.curve }, true, ['verify']);
  const issuer = new x509.X509Certificate(authority.certificate);
  const now = Date.now();
  const issued = await x509.X509CertificateGenerator.create({
    serialNumber: randomBytes(16).toString('hex').replace(/^[89a-f]/, '7'),
    subject: key.demoSubject,
    issuer: issuer.subject,
    notBefore: new Date(now - NOT_BEFORE_MARGIN_MS),
    notAfter: new Date(now + VALIDITY_MS),
    signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    publicKey: subjectKey,
    signingKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(USES[key.use].certificateUsage, true),
      await x509.SubjectKeyIdentifierExtension.create(subjectKey),
      await x509.AuthorityKeyIdentifierExtension.create(issuer),
    ],
  });
  return new X509Certificate(Buffer.from(issued.rawData));
}

// What to do with a key that has no certificate: have an authority certify
// its public key.
function toCertify(key: KeyProvisioning, publicKey: KeyObject): string {
  return `Have your certificate authority certify the public key of "${key.label}", which ${key.purpose}, then give the certificate it issues, and the token keeps it beside the key:\n${publicKey.export({ type: 'spki', format: 'pem' }).toString()}`;
}

// The certificate to keep beside the key: the one the deployment's authority
// issued, which must certify that key, else one the demo authority issues;
// null without either.
async function certificateFor(publicKey: KeyObject, key: KeyProvisioning, authority: DemoAuthority | null): Promise<X509Certificate | null> {
  if (key.certificate !== null) {
    const given = certificatesIn(key.certificate).find((certificate) => certifies(certificate, publicKey));
    if (given === undefined) {
      throw new Error(`The certificate given certifies another key, not the key "${key.label}" that the token holds. ${toCertify(key, publicKey)}`);
    }
    return given;
  }
  return authority === null ? null : demoCertificate(publicKey, key, authority);
}

// CKA_CERTIFICATE_CATEGORY of the certificate of an authority.
const AUTHORITY_CERTIFICATE = 2;

// Keeps a certificate in the token under that label, with the attributes
// given besides.
function keepCertificate(pkcs11: pkcs11js.PKCS11, session: Handle, certificate: X509Certificate, label: string, attributes: Template): void {
  pkcs11.C_CreateObject(session, [
    { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_CERTIFICATE },
    { type: pkcs11js.CKA_CERTIFICATE_TYPE, value: pkcs11js.CKC_X_509 },
    { type: pkcs11js.CKA_TOKEN, value: true },
    { type: pkcs11js.CKA_LABEL, value: label },
    ...attributes,
    { type: pkcs11js.CKA_SUBJECT, value: Buffer.from(new x509.X509Certificate(certificate.raw).subjectName.toArrayBuffer()) },
    { type: pkcs11js.CKA_VALUE, value: certificate.raw },
  ]);
}

// Keeps in the token the chain `given` with a key's certificate, as PEM: the
// certificates given beside it that certify it, its issuer's first, each
// under its subject as label, unless the token keeps it already. The policy
// service finds them there, and its bindings carry them (Annex B.8).
function keepChain(pkcs11: pkcs11js.PKCS11, session: Handle, given: string | null, certificate: X509Certificate): void {
  if (given === null) {
    return;
  }
  const kept = certificatesKept(pkcs11, session);
  for (const authority of chainAmong(certificatesIn(given), certificate)) {
    if (!kept.some((certificateKept) => sameCertificate(certificateKept, authority))) {
      keepCertificate(pkcs11, session, authority, distinguishedNameOf(authority.toString()), [{ type: pkcs11js.CKA_CERTIFICATE_CATEGORY, value: AUTHORITY_CERTIFICATE }]);
    }
  }
}

// Readies a key in the token, then gives the certificate kept beside it, as
// PEM, or what to do to have one when nothing certifies it.
async function provisionedKey(pkcs11: pkcs11js.PKCS11, session: Handle, key: KeyProvisioning, authority: DemoAuthority | null): Promise<{ certificate: string } | { toCertify: string }> {
  const { privateKey, publicKey: publicKeyHandle } = readyKeyPair(pkcs11, session, key);
  if (!allows(pkcs11, session, privateKey, key.use)) {
    throw keyForAnotherUse(key);
  }
  const held = curveOf(pkcs11, session, publicKeyHandle);
  if (held !== key.curve) {
    throw keyOnAnotherCurve(pkcs11, session, key, held);
  }
  const publicKey = publicKeyOf(pkcs11, session, publicKeyHandle, key.curve);
  const kept = certificateLabelled(pkcs11, session, key.label);
  if (kept !== null && certifies(kept.certificate, publicKey)) {
    keepChain(pkcs11, session, key.certificate, kept.certificate);
    return { certificate: kept.certificate.toString() };
  }
  const certificate = await certificateFor(publicKey, key, authority);
  if (certificate === null) {
    return { toCertify: `The token holds no certificate for the key "${key.label}". ${toCertify(key, publicKey)}` };
  }
  if (kept !== null) {
    pkcs11.C_DestroyObject(session, kept.handle);
  }
  keepCertificate(pkcs11, session, certificate, key.label, [{ type: pkcs11js.CKA_ID, value: bufferAttribute(pkcs11, session, privateKey, pkcs11js.CKA_ID) }]);
  keepChain(pkcs11, session, key.certificate, certificate);
  return { certificate: certificate.toString() };
}

// Readies the token, then gives the certificate of each of its keys, as PEM,
// in their order: initialises the token when no token has its label and a
// free slot can become it; generates each key in it when it holds none under
// its label, and refuses a key it holds there for another use; and, when it
// holds no certificate of that key, keeps the one given, or one the demo
// authority issues, beside the key. It readies every key before it says which
// public keys to certify. Running it again changes nothing, and it deletes no
// key.
export async function provisionedCertificates(settings: ProvisioningSettings): Promise<ProvisionedKey[]> {
  const pkcs11 = loaded(settings.module);
  const slot = readyToken(pkcs11, settings);
  const session = loggedIn(pkcs11, slot, settings.pin, pkcs11js.CKF_RW_SESSION);
  try {
    const provisioned: ProvisionedKey[] = [];
    const uncertified: string[] = [];
    for (const key of settings.keys) {
      const outcome = await provisionedKey(pkcs11, session, key, settings.authority);
      if ('certificate' in outcome) {
        provisioned.push({ key, certificate: outcome.certificate });
      } else {
        uncertified.push(outcome.toCertify);
      }
    }
    if (uncertified.length > 0) {
      throw new Error(uncertified.join('\n'));
    }
    return provisioned;
  } finally {
    closeSession(pkcs11, session);
  }
}
