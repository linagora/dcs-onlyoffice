import type { Element } from '@xmldom/xmldom';
import { SIGNATURE_NAMESPACE } from '../binding-signature.ts';
import { childElements, parseXml } from '../xml.ts';
import { PROFILE_ID, PROFILE_NAMESPACE } from './assemble.ts';
import { ProfileError } from './errors.ts';

// A mission profile as the format has it: the root holds the profile, the
// one element whose Id the signatures reference, then its signatures, and
// nothing else. The tool reads the profile from here only, so that what it
// shows is what the signatures cover, whatever else a file holds.

export interface ProfileDocument {
  root: Element;
  profile: Element;
  signatures: Element[];
}

// The attributes that xml-crypto takes for Ids when it resolves a reference.
const ID_ATTRIBUTES: readonly string[] = ['Id', 'ID', 'id'];

export function profileDocument(xml: string): ProfileDocument {
  const parsed = parseXml(xml);
  if (!parsed.ok) {
    throw new ProfileError(`The profile is not XML: ${parsed.error}`);
  }
  const { root } = parsed;
  const [profile, ...signatures] = childElements(root);
  const holdsProfile = profile !== undefined && profile.namespaceURI === PROFILE_NAMESPACE && profile.localName === 'Profile' && profile.getAttribute('Id') === PROFILE_ID;
  const thenSignatures = signatures.every((element) => element.namespaceURI === SIGNATURE_NAMESPACE && element.localName === 'Signature');
  if (root.namespaceURI !== PROFILE_NAMESPACE || root.localName !== 'MissionProfile' || !holdsProfile || !thenSignatures || elementsWithId(root, PROFILE_ID) !== 1) {
    throw new ProfileError(`The file is not a mission profile: it must hold its profile, with the Id ${PROFILE_ID}, then its signatures, and nothing else`);
  }
  return { root, profile, signatures };
}

function elementsWithId(root: Element, id: string): number {
  return [root, ...Array.from(root.getElementsByTagName('*'))].filter((element) => ID_ATTRIBUTES.some((name) => element.getAttribute(name) === id)).length;
}
