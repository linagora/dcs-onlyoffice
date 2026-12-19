import { X509Certificate } from 'node:crypto';
import type { KeySigner } from '@dcs/pkcs11';
import { SignedXml } from 'xml-crypto';
import { DIGEST_ALGORITHMS, SIGNATURE_ALGORITHMS } from '../algorithms.ts';
import { EXCLUSIVE_C14N, HASH_ALGORITHMS, SIGNATURE_NAMESPACE, signingAlgorithmWith } from '../binding-signature.ts';
import { childrenNamed, parseXml } from '../xml.ts';
import { PROFILE_ID } from './assemble.ts';
import { ProfileError } from './errors.ts';

// The two signatures that close a mission profile, in ecdsa-sha384 with
// SHA-384 digests, each appended to the profile: the mission authority's,
// over the profile, then the endorsement, over the profile and the mission
// authority's signature (docs/specification/mission-profiles.md).

export type ProfileRole = 'mission authority' | 'endorsing authority';

// What each role's signature is: its Id; the Ids of what it references, in
// this order; the Ids of the signatures the profile holds before it is made,
// and why it cannot be made on another.
interface RoleSignature {
  id: string;
  references: readonly string[];
  after: readonly string[];
  refusal: string;
}

export const ROLE_SIGNATURES: Readonly<Record<ProfileRole, RoleSignature>> = {
  'mission authority': { id: 'mission-authority', references: [PROFILE_ID], after: [], refusal: 'The profile is signed already' },
  'endorsing authority': {
    id: 'endorsement',
    references: [PROFILE_ID, 'mission-authority'],
    after: ['mission-authority'],
    refusal: "Only a profile that holds the mission authority's signature, and no other, can be endorsed",
  },
};

export function signedProfile(xml: string, role: ProfileRole, signer: KeySigner, chain: readonly string[]): string {
  const made = ROLE_SIGNATURES[role];
  if (signatureIdsIn(xml).join() !== made.after.join()) {
    throw new ProfileError(made.refusal);
  }
  const key = new X509Certificate(signer.certificate).publicKey;
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'secp384r1') {
    throw new ProfileError('A mission profile is signed in ecdsa-sha384, with an EC P-384 key');
  }
  const signatureMethod = SIGNATURE_ALGORITHMS['ecdsa-sha384'].uri;
  const signature = new SignedXml({
    // xml-crypto signs only once given a private key, which the token keeps
    // instead: the signer's algorithm ignores this one.
    privateKey: Buffer.alloc(0),
    publicCert: [signer.certificate, ...chain].join('\n'),
    signatureAlgorithm: signatureMethod,
    canonicalizationAlgorithm: EXCLUSIVE_C14N,
  });
  signature.HashAlgorithms = HASH_ALGORITHMS;
  signature.SignatureAlgorithms = { [signatureMethod]: signingAlgorithmWith('ecdsa-sha384', signer) };
  for (const id of made.references) {
    signature.addReference({ xpath: `//*[@Id='${id}']`, transforms: [EXCLUSIVE_C14N], digestAlgorithm: DIGEST_ALGORITHMS.sha384.uri });
  }
  signature.computeSignature(xml, { attrs: { Id: made.id }, location: { reference: '/*', action: 'append' } });
  return signature.getSignedXml();
}

function signatureIdsIn(xml: string): string[] {
  const parsed = parseXml(xml);
  if (!parsed.ok) {
    throw new ProfileError(`The profile is not XML: ${parsed.error}`);
  }
  return childrenNamed(parsed.root, SIGNATURE_NAMESPACE, 'Signature').map((signature) => signature.getAttribute('Id') ?? '');
}
