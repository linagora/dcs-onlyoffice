import { createHash, type KeyObject, verify } from 'node:crypto';
import { readField, unknownArray } from './guards.ts';

const XMLDSIG_MORE = 'http://www.w3.org/2001/04/xmldsig-more#';
const XMLENC = 'http://www.w3.org/2001/04/xmlenc#';

// A digest algorithm: the URI a binding names it by, and the hash Node
// computes it with.
interface DigestAlgorithm {
  uri: string;
  hash: string;
}

// A signature algorithm of a public key: the URI a binding names it by, the
// type of key that signs with it, and the hash signed over.
interface SignatureAlgorithm {
  uri: string;
  key: 'rsa' | 'ec' | 'dsa';
  hash: string;
}

// The digest algorithms that ADatP-4778.2 Edition A Version 2 makes
// mandatory or optional (Table 3), by the name the algorithm setting gives
// them.
export const DIGEST_ALGORITHMS = {
  sha384: { uri: `${XMLDSIG_MORE}sha384`, hash: 'sha384' },
  sha256: { uri: `${XMLENC}sha256`, hash: 'sha256' },
  sha512: { uri: `${XMLENC}sha512`, hash: 'sha512' },
  ripemd160: { uri: `${XMLENC}ripemd160`, hash: 'ripemd160' },
} as const satisfies Record<string, DigestAlgorithm>;

export type DigestAlgorithmName = keyof typeof DIGEST_ALGORITHMS;

// The signature algorithms of a public key that Version 2 makes mandatory or
// optional (Table 4), by the name the algorithm setting gives them.
export const SIGNATURE_ALGORITHMS = {
  'rsa-sha384': { uri: `${XMLDSIG_MORE}rsa-sha384`, key: 'rsa', hash: 'sha384' },
  'ecdsa-sha384': { uri: `${XMLDSIG_MORE}ecdsa-sha384`, key: 'ec', hash: 'sha384' },
  'dsa-sha256': { uri: 'http://www.w3.org/2009/xmldsig11#dsa-sha256', key: 'dsa', hash: 'sha256' },
  'rsa-sha224': { uri: `${XMLDSIG_MORE}rsa-sha224`, key: 'rsa', hash: 'sha224' },
  'rsa-sha256': { uri: `${XMLDSIG_MORE}rsa-sha256`, key: 'rsa', hash: 'sha256' },
  'rsa-sha512': { uri: `${XMLDSIG_MORE}rsa-sha512`, key: 'rsa', hash: 'sha512' },
  'rsa-ripemd160': { uri: `${XMLDSIG_MORE}rsa-ripemd160`, key: 'rsa', hash: 'ripemd160' },
  'ecdsa-sha224': { uri: `${XMLDSIG_MORE}ecdsa-sha224`, key: 'ec', hash: 'sha224' },
  'ecdsa-sha256': { uri: `${XMLDSIG_MORE}ecdsa-sha256`, key: 'ec', hash: 'sha256' },
  'ecdsa-sha512': { uri: `${XMLDSIG_MORE}ecdsa-sha512`, key: 'ec', hash: 'sha512' },
} as const satisfies Record<string, SignatureAlgorithm>;

export type SignatureAlgorithmName = keyof typeof SIGNATURE_ALGORITHMS;

export const DIGEST_NAMES = Object.keys(DIGEST_ALGORITHMS) as DigestAlgorithmName[]; // SAFETY: the keys of the object just above
export const SIGNATURE_NAMES = Object.keys(SIGNATURE_ALGORITHMS) as SignatureAlgorithmName[]; // SAFETY: the keys of the object just above

// The algorithm a binding names by its URI, null for one that Version 2 does
// not list as mandatory or optional.
export function digestAlgorithmOf(uri: string): DigestAlgorithmName | null {
  return DIGEST_NAMES.find((name) => DIGEST_ALGORITHMS[name].uri === uri) ?? null;
}

export function signatureAlgorithmOf(uri: string): SignatureAlgorithmName | null {
  return SIGNATURE_NAMES.find((name) => SIGNATURE_ALGORITHMS[name].uri === uri) ?? null;
}

// A digest, in base64, as a binding gives it.
export function digestOf(name: DigestAlgorithmName, data: string | Uint8Array): string {
  return createHash(DIGEST_ALGORITHMS[name].hash).update(data).digest('base64');
}

// Whether a signature value holds over data with a public key, under an
// algorithm: RSA signs as PKCS#1 v1.5 does, and a DSA or an ECDSA value is r
// and s concatenated (XML Signature 1.1, sections 6.4.1 and 6.4.3).
export function signatureValueHolds(name: SignatureAlgorithmName, data: Uint8Array, key: KeyObject, value: Uint8Array): boolean {
  const { key: type, hash } = SIGNATURE_ALGORITHMS[name];
  if (key.asymmetricKeyType !== type) {
    return false;
  }
  return verify(hash, data, type === 'rsa' ? key : { key, dsaEncoding: 'ieee-p1363' }, value);
}

// The curves of the EC keys the label authority signs with, by the digest
// each pairs with, as people name them and as Node does: its token signs
// with ECDSA alone, over SHA-256 with a P-256 key, SHA-384 with P-384 and
// SHA-512 with P-521.
const SIGNING_CURVES = {
  sha256: { name: 'P-256', nodeName: 'prime256v1' },
  sha384: { name: 'P-384', nodeName: 'secp384r1' },
  sha512: { name: 'P-521', nodeName: 'secp521r1' },
} as const satisfies Record<string, { name: string; nodeName: string }>;

export type SigningHash = keyof typeof SIGNING_CURVES;
export type SigningCurve = (typeof SIGNING_CURVES)[SigningHash];

const SIGNING_HASHES = Object.keys(SIGNING_CURVES) as SigningHash[]; // SAFETY: the keys of the object just above

// The digest a key signs over, as its curve pairs them. It throws for any
// other key, which the label authority does not sign with.
export function signingHashOf(key: KeyObject): SigningHash {
  const curve = key.asymmetricKeyType === 'ec' ? key.asymmetricKeyDetails?.namedCurve : null;
  const hash = SIGNING_HASHES.find((paired) => SIGNING_CURVES[paired].nodeName === curve) ?? null;
  if (hash === null) {
    throw new Error('The label authority signs with EC P-256, P-384 or P-521 keys only');
  }
  return hash;
}

// The curve of the key that signs document label bindings with an
// algorithm, the one its digest pairs with. It throws for an algorithm the
// label authority does not sign with: any but ecdsa-sha256, ecdsa-sha384 and
// ecdsa-sha512.
export function signingCurveFor(algorithm: SignatureAlgorithmName): SigningCurve {
  const { key, hash } = SIGNATURE_ALGORITHMS[algorithm];
  const paired = key === 'ec' ? (SIGNING_HASHES.find((signingHash) => signingHash === hash) ?? null) : null;
  if (paired === null) {
    throw new Error(
      `The label authority signs document label bindings with ecdsa-sha256, ecdsa-sha384 or ecdsa-sha512, not ${algorithm}: set the algorithm setting's bindingSignatures.signWith.signature`,
    );
  }
  return SIGNING_CURVES[paired];
}

// The algorithms that sign document label bindings, and those a verifier
// accepts in them.
export interface BindingAlgorithms {
  signWith: SigningAlgorithms;
  accept: AcceptedAlgorithms;
}

export interface SigningAlgorithms {
  signature: SignatureAlgorithmName;
  digest: DigestAlgorithmName;
}

export interface AcceptedAlgorithms {
  signatures: ReadonlySet<SignatureAlgorithmName>;
  digests: ReadonlySet<DigestAlgorithmName>;
}

// The algorithm setting: the algorithms of each use the platform governs.
// Binding signatures are the first; the signatures of bound labels, the key
// wrapping of envelopes and the signatures of identity tokens may join them,
// each under a name of its own.
export interface AlgorithmSetting {
  bindingSignatures: BindingAlgorithms;
}

const USES = ['bindingSignatures'] as const;

// Version 2's tables, and its mandatory algorithms to sign with.
const VERSION_2_ALGORITHMS: AlgorithmSetting = {
  bindingSignatures: {
    signWith: { signature: 'ecdsa-sha384', digest: 'sha384' },
    accept: { signatures: new Set(SIGNATURE_NAMES), digests: new Set(DIGEST_NAMES) },
  },
};

// The algorithm setting a deployment gives as JSON, by use, each use
// narrowing Version 2's tables as Annex B.3 lets a national or organisational
// policy do; empty for Version 2's tables. For instance:
//
//   {"bindingSignatures": {"signWith": {"signature": "ecdsa-sha384", "digest": "sha384"},
//     "accept": {"signatures": ["ecdsa-sha384", "rsa-sha256"], "digests": ["sha384", "sha256"]}}}
//
// What a use leaves out keeps Version 2's value. It throws, naming what it
// refuses and where: a use the platform does not govern yet, which it would
// otherwise ignore, a field it does not know, an algorithm Version 2 does not
// list as mandatory or optional, an empty list, or signing with an algorithm
// the setting does not accept.
export function algorithmSettingFrom(json: string): AlgorithmSetting {
  if (json.trim() === '') {
    return VERSION_2_ALGORITHMS;
  }
  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      throw new Error(`The algorithm setting is not JSON: ${error.message}`, { cause: error });
    }
    throw error;
  }
  checkFields(given, USES, 'The algorithm setting', 'a use the platform does not govern yet');
  return { bindingSignatures: bindingAlgorithmsFrom(readField(given, 'bindingSignatures')) };
}

function bindingAlgorithmsFrom(given: unknown): BindingAlgorithms {
  const versionTwo = VERSION_2_ALGORITHMS.bindingSignatures;
  if (given === null) {
    return versionTwo;
  }
  const where = 'The algorithm setting of bindingSignatures';
  checkFields(given, ['signWith', 'accept'], where, 'a field it does not know');
  const signWith = readField(given, 'signWith');
  const accept = readField(given, 'accept');
  if (signWith !== null) {
    checkFields(signWith, ['signature', 'digest'], `${where}, in signWith,`, 'a field it does not know');
  }
  if (accept !== null) {
    checkFields(accept, ['signatures', 'digests'], `${where}, in accept,`, 'a field it does not know');
  }
  const algorithms: BindingAlgorithms = {
    signWith: {
      signature: fieldOr(signWith, 'signature', versionTwo.signWith.signature, (name) => nameFrom(name, SIGNATURE_NAMES, 'signature', `${where}, in signWith.signature,`)),
      digest: fieldOr(signWith, 'digest', versionTwo.signWith.digest, (name) => nameFrom(name, DIGEST_NAMES, 'digest', `${where}, in signWith.digest,`)),
    },
    accept: {
      signatures: fieldOr(accept, 'signatures', versionTwo.accept.signatures, (names) => namesFrom(names, SIGNATURE_NAMES, 'signature', `${where}, in accept.signatures,`)),
      digests: fieldOr(accept, 'digests', versionTwo.accept.digests, (names) => namesFrom(names, DIGEST_NAMES, 'digest', `${where}, in accept.digests,`)),
    },
  };
  if (!algorithms.accept.signatures.has(algorithms.signWith.signature)) {
    throw new Error(`${where} signs with ${algorithms.signWith.signature}, which it does not accept`);
  }
  if (!algorithms.accept.digests.has(algorithms.signWith.digest)) {
    throw new Error(`${where} signs with ${algorithms.signWith.digest}, which it does not accept`);
  }
  return algorithms;
}

// Throws unless the setting gives, where it says, a JSON object whose fields
// are all known; it calls any other field `strangerIs`.
function checkFields(given: unknown, known: readonly string[], where: string, strangerIs: string): void {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    throw new Error(`${where} must be a JSON object`);
  }
  const stranger = Object.keys(given).find((field) => !known.includes(field)) ?? null;
  if (stranger !== null) {
    throw new Error(`${where} names ${strangerIs}: "${stranger}". It knows ${known.join(', ')}`);
  }
}

// A field of a JSON object, read so, or Version 2's value when the setting
// leaves it out.
function fieldOr<Value>(object: unknown, name: string, versionTwo: Value, read: (given: unknown) => Value): Value {
  const given = readField(object, name);
  return given === null ? versionTwo : read(given);
}

function namesFrom<Name extends string>(given: unknown, names: readonly Name[], kind: 'signature' | 'digest', where: string): ReadonlySet<Name> {
  const list = unknownArray(given);
  if (list === null || list.length === 0) {
    throw new Error(`${where} must list at least one algorithm`);
  }
  return new Set(list.map((name) => nameFrom(name, names, kind, where)));
}

function nameFrom<Name extends string>(given: unknown, names: readonly Name[], kind: 'signature' | 'digest', where: string): Name {
  const name = names.find((known) => known === given) ?? null;
  if (name === null) {
    throw new Error(`${where} names a ${kind} algorithm that ADatP-4778.2 Version 2 does not list as mandatory or optional: ${JSON.stringify(given)}. It lists ${names.join(', ')}`);
  }
  return name;
}
