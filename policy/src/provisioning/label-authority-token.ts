import 'reflect-metadata';
import { createPrivateKey, createPublicKey, type KeyObject, randomBytes, webcrypto, X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import pkcs11js from 'pkcs11js';
import type { Handle, Template } from 'pkcs11js';
import { bufferAttribute, certificateLabelled, closeSession, loaded, loggedIn, objectLabelled, slotOf, type TokenSettings } from '../label-authority-token.ts';

// Readies the label authority's token before the policy service signs with it
// (ADR 0012): the token, its key, and the certificate kept beside the key.

x509.cryptoProvider.set(webcrypto);

// The demo certificate authority, which stands in for the deployment's own
// PKI: its key and its certificate, as PEM.
export interface DemoAuthority {
  privateKey: string;
  certificate: string;
}

// What readying the token needs besides: the security officer's PIN, with
// which a free slot becomes the token when no token has its label, as SoftHSM
// offers one, null to initialise none; the label of the key; the certificate,
// PEM, that the deployment's own authority issued for the key, null for none;
// and the demo authority that certifies a key the token holds no certificate
// for otherwise, null for none.
export interface ProvisioningSettings extends TokenSettings {
  soPin: string | null;
  keyLabel: string;
  certificate: string | null;
  authority: DemoAuthority | null;
}

// P-256, the curve of the keys the token generates, as CKA_EC_PARAMS gives
// it: the DER of its object identifier. ECDSA with SHA-256, which signs
// bindings, and ES256, which signs bound labels, both use it.
const P256_PARAMETERS = Buffer.from('06082a8648ce3d030107', 'hex');
const P256_POINT_LENGTH = 65;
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

// The key pair labelled so, generated in the token when it holds none: the
// private key never leaves it.
function readyKeyPair(pkcs11: pkcs11js.PKCS11, session: Handle, label: string): { privateKey: Handle; publicKey: Handle } {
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
      [...common, { type: pkcs11js.CKA_VERIFY, value: true }, { type: pkcs11js.CKA_EC_PARAMS, value: P256_PARAMETERS }],
      [
        ...common,
        { type: pkcs11js.CKA_PRIVATE, value: true },
        { type: pkcs11js.CKA_SENSITIVE, value: true },
        { type: pkcs11js.CKA_EXTRACTABLE, value: false },
        { type: pkcs11js.CKA_SIGN, value: true },
      ],
    );
  }
  const publicKey = objectLabelled(pkcs11, session, pkcs11js.CKO_PUBLIC_KEY, label);
  if (publicKey === null) {
    throw new Error(`The token holds the private key "${label}" but not its public key`);
  }
  return { privateKey, publicKey };
}

// The public key of a P-256 key pair in the token, from its point, which
// CKA_EC_POINT gives as a DER octet string, or bare with some tokens.
function publicKeyOf(pkcs11: pkcs11js.PKCS11, session: Handle, publicKey: Handle): KeyObject {
  const parameters = bufferAttribute(pkcs11, session, publicKey, pkcs11js.CKA_EC_PARAMS);
  if (!parameters.equals(P256_PARAMETERS)) {
    throw new Error('The key in the token is not an EC P-256 key');
  }
  const value = bufferAttribute(pkcs11, session, publicKey, pkcs11js.CKA_EC_POINT);
  const point = value.length === P256_POINT_LENGTH ? value : value.subarray(value.length - P256_POINT_LENGTH);
  const coordinate = (start: number) => point.subarray(start, start + 32).toString('base64url');
  return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: coordinate(1), y: coordinate(33) }, format: 'jwk' });
}

function certifies(certificate: X509Certificate, key: KeyObject): boolean {
  return certificate.publicKey.export({ type: 'spki', format: 'der' }).equals(key.export({ type: 'spki', format: 'der' }));
}

// The certificate the demo authority issues for the key, with the extensions
// of a signing certificate: a digital signature key, no authority.
async function demoCertificate(publicKey: KeyObject, authority: DemoAuthority): Promise<X509Certificate> {
  const authorityKey = createPrivateKey(authority.privateKey);
  if (authorityKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('The demo authority signs with an EC P-256 key only');
  }
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const signingKey = await webcrypto.subtle.importKey('pkcs8', authorityKey.export({ type: 'pkcs8', format: 'der' }), algorithm, false, ['sign']);
  const subjectKey = await webcrypto.subtle.importKey('spki', publicKey.export({ type: 'spki', format: 'der' }), algorithm, true, ['verify']);
  const issuer = new x509.X509Certificate(authority.certificate);
  const now = Date.now();
  const issued = await x509.X509CertificateGenerator.create({
    serialNumber: randomBytes(16).toString('hex').replace(/^[89a-f]/, '7'),
    subject: 'CN=DCS ONLYOFFICE demo binding signer',
    issuer: issuer.subject,
    notBefore: new Date(now - NOT_BEFORE_MARGIN_MS),
    notAfter: new Date(now + VALIDITY_MS),
    signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    publicKey: subjectKey,
    signingKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      await x509.SubjectKeyIdentifierExtension.create(subjectKey),
      await x509.AuthorityKeyIdentifierExtension.create(issuer),
    ],
  });
  return new X509Certificate(Buffer.from(issued.rawData));
}

// The certificate to keep beside the key: the one the deployment's authority
// issued, which must certify that key, else one the demo authority issues.
// Without either, it says which public key to certify.
async function certificateFor(key: KeyObject, settings: ProvisioningSettings): Promise<X509Certificate> {
  const toCertify = `Have your certificate authority certify this public key, then give the certificate it issues, and the token keeps it beside the key:\n${key.export({ type: 'spki', format: 'pem' }).toString()}`;
  if (settings.certificate !== null) {
    const given = new X509Certificate(settings.certificate);
    if (!certifies(given, key)) {
      throw new Error(`The certificate given certifies another key, not the key "${settings.keyLabel}" that the token holds. ${toCertify}`);
    }
    return given;
  }
  if (settings.authority === null) {
    throw new Error(`The token holds no certificate for the key "${settings.keyLabel}". ${toCertify}`);
  }
  return demoCertificate(key, settings.authority);
}

// Readies the label authority's token, then gives the certificate of its key,
// as PEM: initialises the token when no token has its label and a free slot
// can become it; generates the key in it when it holds none under that label;
// and, when it holds no certificate of that key, keeps the one given, or one
// the demo authority issues, beside the key. Running it again changes
// nothing.
export async function provisionedCertificate(settings: ProvisioningSettings): Promise<string> {
  const pkcs11 = loaded(settings.module);
  const slot = readyToken(pkcs11, settings);
  const session = loggedIn(pkcs11, slot, settings.pin, pkcs11js.CKF_RW_SESSION);
  try {
    const { privateKey, publicKey } = readyKeyPair(pkcs11, session, settings.keyLabel);
    const key = publicKeyOf(pkcs11, session, publicKey);
    const kept = certificateLabelled(pkcs11, session, settings.keyLabel);
    if (kept !== null && certifies(kept.certificate, key)) {
      return kept.certificate.toString();
    }
    const certificate = await certificateFor(key, settings);
    if (kept !== null) {
      pkcs11.C_DestroyObject(session, kept.handle);
    }
    pkcs11.C_CreateObject(session, [
      { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_CERTIFICATE },
      { type: pkcs11js.CKA_CERTIFICATE_TYPE, value: pkcs11js.CKC_X_509 },
      { type: pkcs11js.CKA_TOKEN, value: true },
      { type: pkcs11js.CKA_LABEL, value: settings.keyLabel },
      { type: pkcs11js.CKA_ID, value: bufferAttribute(pkcs11, session, privateKey, pkcs11js.CKA_ID) },
      { type: pkcs11js.CKA_SUBJECT, value: Buffer.from(new x509.X509Certificate(certificate.raw).subjectName.toArrayBuffer()) },
      { type: pkcs11js.CKA_VALUE, value: certificate.raw },
    ]);
    return certificate.toString();
  } finally {
    closeSession(pkcs11, session);
  }
}
