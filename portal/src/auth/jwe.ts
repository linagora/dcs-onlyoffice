import { type CipherGCMTypes, createDecipheriv, createHash, createHmac, createPublicKey, type JsonWebKey, type KeyObject, timingSafeEqual } from 'node:crypto';
import type { KeyAgreement } from '@dcs/pkcs11';

// The decryption of what a provider encrypts to the portal as a JWE in
// compact serialization (RFC 7516), with a key of the portal's token: ECDH-ES
// and its variants with AES Key Wrap as key management, AES-GCM or AES-CBC
// with HMAC-SHA-2 as content encryption (RFC 7518, sections 4.6 and 5). The
// token agrees on the secret; the key derivation and the decryption happen
// here, since PKCS#11 has no key derivation of JOSE's (ADR 0016). A JWE's
// header may name the key it is encrypted to by the identifier that the
// portal's key set gives it.

// Why a JWE does not decrypt, as its message says.
export class JweDecryptionError extends Error {}

// The key management algorithms the portal accepts, with the bits of the key
// that wraps the content encryption key, null when the agreed key is the
// content encryption key itself.
const KEY_MANAGEMENT: ReadonlyMap<string, number | null> = new Map([
  ['ECDH-ES', null],
  ['ECDH-ES+A128KW', 128],
  ['ECDH-ES+A192KW', 192],
  ['ECDH-ES+A256KW', 256],
]);

// The content encryption algorithms the portal accepts: AES-GCM, and AES-CBC
// with HMAC-SHA-2 (RFC 7518, section 5.2), with the bits of their key, which
// AES-CBC with HMAC-SHA-2 splits into the MAC key and the encryption key, and
// the cipher and hash that Node names.
type ContentEncryption =
  | { keyBits: number; mode: 'gcm'; cipher: CipherGCMTypes }
  | { keyBits: number; mode: 'cbc-hmac'; cipher: 'aes-128-cbc' | 'aes-192-cbc' | 'aes-256-cbc'; hash: 'sha256' | 'sha384' | 'sha512' };

const CONTENT_ENCRYPTION: ReadonlyMap<string, ContentEncryption> = new Map<string, ContentEncryption>([
  ['A128GCM', { keyBits: 128, mode: 'gcm', cipher: 'aes-128-gcm' }],
  ['A192GCM', { keyBits: 192, mode: 'gcm', cipher: 'aes-192-gcm' }],
  ['A256GCM', { keyBits: 256, mode: 'gcm', cipher: 'aes-256-gcm' }],
  ['A128CBC-HS256', { keyBits: 256, mode: 'cbc-hmac', cipher: 'aes-128-cbc', hash: 'sha256' }],
  ['A192CBC-HS384', { keyBits: 384, mode: 'cbc-hmac', cipher: 'aes-192-cbc', hash: 'sha384' }],
  ['A256CBC-HS512', { keyBits: 512, mode: 'cbc-hmac', cipher: 'aes-256-cbc', hash: 'sha512' }],
]);

// The initial value of AES Key Wrap (RFC 3394, section 2.2.3.1).
const KEY_WRAP_IV = Buffer.from('a6a6a6a6a6a6a6a6', 'hex');

// The JWE's header, as far as decrypting it needs.
interface JweHeader {
  alg: string;
  wrapBits: number | null;
  enc: string;
  content: ContentEncryption;
  kid: string | null;
  epk: KeyObject;
  crv: string;
  apu: Buffer;
  apv: Buffer;
}

// Whether a token is a JWE in compact serialization, whose five parts are
// separated with dots, where a JWS has three.
export function isCompactJwe(token: string): boolean {
  return token.split('.').length === 5;
}

// The plaintext of a JWE that one of those keys decrypts: the key that its
// header names, else each key on the curve of its ephemeral key in turn. It
// throws JweDecryptionError when none does, or when the JWE is not one the
// portal accepts, and what the token throws when it cannot agree on a secret.
export function decryptedJwe(jwe: string, keys: readonly KeyAgreement[]): string {
  if (!isCompactJwe(jwe)) {
    throw new JweDecryptionError('it is no JWE in compact serialization');
  }
  const [encodedHeader = '', encryptedKey = '', iv = '', ciphertext = '', tag = ''] = jwe.split('.');
  const header = headerOf(encodedHeader);
  const candidates = keys.filter((key) => key.curve.name === header.crv && (header.kid === null || key.publicJwk.kid === header.kid));
  if (candidates.length === 0) {
    throw new JweDecryptionError(
      header.kid === null ? `it is encrypted to a key on ${header.crv}, which the portal holds no key on` : `it is encrypted to the key "${header.kid}", which the portal does not hold`,
    );
  }
  for (const key of candidates) {
    const plaintext = decryptedWith(key, header, {
      encryptedKey: Buffer.from(encryptedKey, 'base64url'),
      iv: Buffer.from(iv, 'base64url'),
      ciphertext: Buffer.from(ciphertext, 'base64url'),
      tag: Buffer.from(tag, 'base64url'),
      // The additional authenticated data is the encoded header (RFC 7516,
      // section 5.2, step 14).
      aad: Buffer.from(encodedHeader, 'ascii'),
    });
    if (plaintext !== null) {
      return plaintext.toString('utf8');
    }
  }
  throw new JweDecryptionError(header.kid === null ? "it decrypts with none of the portal's keys" : `it does not decrypt with the key "${header.kid}": its authentication fails`);
}

function headerOf(encodedHeader: string): JweHeader {
  let header: unknown;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new JweDecryptionError('its header is not JSON', { cause: error });
    }
    throw error;
  }
  if (typeof header !== 'object' || header === null || Array.isArray(header)) {
    throw new JweDecryptionError('its header is not a JSON object');
  }
  // A member of the header, null when the header lacks it.
  const member = (name: string): unknown => (name in header ? (header as Record<string, unknown>)[name] : null); // SAFETY: an object, checked above
  const alg = member('alg');
  const enc = member('enc');
  if (typeof alg !== 'string' || !KEY_MANAGEMENT.has(alg)) {
    throw new JweDecryptionError(`its key management algorithm, ${String(alg)}, is none of those the portal accepts: ${[...KEY_MANAGEMENT.keys()].join(', ')}`);
  }
  const content = typeof enc === 'string' ? (CONTENT_ENCRYPTION.get(enc) ?? null) : null;
  if (typeof enc !== 'string' || content === null) {
    throw new JweDecryptionError(`its content encryption algorithm, ${String(enc)}, is none of those the portal accepts: ${[...CONTENT_ENCRYPTION.keys()].join(', ')}`);
  }
  if (member('zip') !== null) {
    throw new JweDecryptionError('its content is compressed, which the portal does not accept');
  }
  if (member('crit') !== null) {
    throw new JweDecryptionError('its header names critical parameters, which the portal does not understand');
  }
  const kid = member('kid');
  const epk = member('epk');
  const crv = typeof epk === 'object' && epk !== null && 'crv' in epk ? epk.crv : null;
  if (typeof crv !== 'string') {
    throw new JweDecryptionError('its header gives no ephemeral EC public key');
  }
  let ephemeralKey: KeyObject;
  try {
    // Node checks that the point is on the curve, so that no point off it
    // reaches the token.
    ephemeralKey = createPublicKey({ key: epk as JsonWebKey, format: 'jwk' }); // SAFETY: an object, checked above; Node checks its members
  } catch (error) {
    throw new JweDecryptionError('its ephemeral public key is no EC public key on its curve', { cause: error });
  }
  if (ephemeralKey.asymmetricKeyType !== 'ec') {
    throw new JweDecryptionError('its ephemeral public key is no EC key');
  }
  return {
    alg,
    wrapBits: KEY_MANAGEMENT.get(alg) ?? null,
    enc,
    content,
    kid: typeof kid === 'string' ? kid : null,
    epk: ephemeralKey,
    crv,
    apu: partyInfo(member('apu'), 'apu'),
    apv: partyInfo(member('apv'), 'apv'),
  };
}

// The agreement PartyUInfo or PartyVInfo, empty when the header gives none.
function partyInfo(value: unknown, name: string): Buffer {
  if (value === null) {
    return Buffer.alloc(0);
  }
  if (typeof value !== 'string') {
    throw new JweDecryptionError(`its header's ${name} is not a string`);
  }
  return Buffer.from(value, 'base64url');
}

interface JweParts {
  encryptedKey: Buffer;
  iv: Buffer;
  ciphertext: Buffer;
  tag: Buffer;
  aad: Buffer;
}

// The plaintext that the key decrypts, null when the authentication fails, as
// with another key than the one the JWE is encrypted to.
function decryptedWith(key: KeyAgreement, header: JweHeader, parts: JweParts): Buffer | null {
  const secret = key.agree(header.epk);
  let contentKey: Buffer;
  if (header.wrapBits === null) {
    if (parts.encryptedKey.length > 0) {
      throw new JweDecryptionError(`it carries an encrypted key, where ${header.alg} agrees on the content encryption key itself`);
    }
    // With ECDH-ES alone, the algorithm that the key derivation names is the
    // content encryption's (RFC 7518, section 4.6.2).
    contentKey = derivedKey(secret, header.content.keyBits, header.enc, header);
  } else {
    const unwrapped = unwrappedKey(derivedKey(secret, header.wrapBits, header.alg, header), parts.encryptedKey);
    if (unwrapped === null) {
      return null;
    }
    if (unwrapped.length * 8 !== header.content.keyBits) {
      throw new JweDecryptionError(`its content encryption key is not as long as ${header.enc} needs`);
    }
    contentKey = unwrapped;
  }
  return decryptedContent(header.content, contentKey, parts);
}

// The key that the Concat KDF derives from the agreed secret (NIST SP
// 800-56A, as RFC 7518, section 4.6.2, uses it), with SHA-256, for that
// algorithm.
function derivedKey(secret: Uint8Array, keyBits: number, algorithm: string, { apu, apv }: JweHeader): Buffer {
  const otherInfo = Buffer.concat([lengthPrefixed(Buffer.from(algorithm, 'ascii')), lengthPrefixed(apu), lengthPrefixed(apv), uint32(keyBits)]);
  const rounds = Math.ceil(keyBits / 256);
  const derived = Array.from({ length: rounds }, (_, round) => createHash('sha256').update(uint32(round + 1)).update(secret).update(otherInfo).digest());
  return Buffer.concat(derived).subarray(0, keyBits / 8);
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function lengthPrefixed(data: Buffer): Buffer {
  return Buffer.concat([uint32(data.length), data]);
}

// The key that AES Key Wrap wrapped with that key (RFC 3394), null when its
// integrity check fails.
function unwrappedKey(wrappingKey: Buffer, wrapped: Buffer): Buffer | null {
  try {
    const decipher = createDecipheriv(`id-aes${wrappingKey.length * 8}-wrap`, wrappingKey, KEY_WRAP_IV);
    return Buffer.concat([decipher.update(wrapped), decipher.final()]);
  } catch {
    return null;
  }
}

// The content that the key decrypts, null when its authentication fails.
function decryptedContent(content: ContentEncryption, key: Buffer, { iv, ciphertext, tag, aad }: JweParts): Buffer | null {
  if (content.mode === 'gcm') {
    if (iv.length !== 12 || tag.length !== 16) {
      throw new JweDecryptionError('its initialization vector or its authentication tag is not as long as AES-GCM needs');
    }
    const decipher = createDecipheriv(content.cipher, key, iv, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      return null;
    }
  }
  // The first half of the key authenticates, the second half decrypts
  // (RFC 7518, section 5.2.2.2).
  const half = key.length / 2;
  if (iv.length !== 16 || tag.length !== half) {
    throw new JweDecryptionError('its initialization vector or its authentication tag is not as long as AES-CBC with HMAC-SHA-2 needs');
  }
  const aadBits = Buffer.alloc(8);
  aadBits.writeBigUInt64BE(BigInt(aad.length * 8));
  const expected = createHmac(content.hash, key.subarray(0, half)).update(aad).update(iv).update(ciphertext).update(aadBits).digest().subarray(0, half);
  if (!timingSafeEqual(expected, tag)) {
    return null;
  }
  try {
    const decipher = createDecipheriv(content.cipher, key.subarray(half), iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    throw new JweDecryptionError('its content, authenticated, does not decrypt', { cause: error });
  }
}
