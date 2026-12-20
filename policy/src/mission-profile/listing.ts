import { X509Certificate } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import { carriedCertificatesOf } from '../binding-signature.ts';
import { distinguishedName } from '../certification-paths.ts';
import { childElements } from '../xml.ts';
import { profileDocument } from './document.ts';
import { ProfileError } from './errors.ts';

// A mission profile as fields, each a path and a value, for review and to
// show what a version changes from the one before. The elements of a list
// are told apart in their path by the attribute that names them or, in an
// ordered list, by their position.

export interface Field {
  path: string;
  value: string;
}

const NAMING_ATTRIBUTES: Readonly<Record<string, string>> = {
  Issuer: 'url',
  Claim: 'role',
  SecurityOfficer: 'subject',
  Participant: 'id',
  Policy: 'oid',
  KeyAccessGroup: 'id',
  Kas: 'url',
};
const ORDERED_ELEMENTS: ReadonlySet<string> = new Set(['Level']);

// The fields of a profile, then each signature with the subject of the
// certificate it carries first, as the certificate says: `verify` tells
// whether the signatures hold.
export function profileListing(xml: string): string[] {
  const signatures = profileDocument(xml).signatures.map((signature) => {
    const [certificate] = carriedCertificatesOf(signature) ?? [];
    return `Signature[${signature.getAttribute('Id') ?? ''}]: ${certificate === undefined ? 'no certificate' : distinguishedName(certificate.subject)}`;
  });
  return [...profileFields(xml).map(lineOf), ...signatures];
}

// What a version changes from the one before: the fields it no longer
// holds, marked -, and those it adds, marked +, in the order of their paths.
export function profileDifferences(before: string, after: string): string[] {
  const old = profileFields(before);
  const fresh = profileFields(after);
  const oldLines = new Set(old.map(lineOf));
  const freshLines = new Set(fresh.map(lineOf));
  const removed = old.filter((field) => !freshLines.has(lineOf(field))).map((field) => ({ field, mark: '-' }));
  const added = fresh.filter((field) => !oldLines.has(lineOf(field))).map((field) => ({ field, mark: '+' }));
  return [...removed, ...added]
    .sort((first, second) => first.field.path.localeCompare(second.field.path) || first.mark.localeCompare(second.mark))
    .map(({ field, mark }) => `${mark} ${lineOf(field)}`);
}

// The fields of a profile, in the order the profile holds them.
export function profileFields(xml: string): Field[] {
  const fields: Field[] = [];
  for (const child of childElements(profileDocument(xml).profile)) {
    fieldsOf(child, '', 1, fields);
  }
  return fields;
}

function fieldsOf(element: Element, parent: string, position: number, fields: Field[]): void {
  const name = element.localName ?? '';
  const namingAttribute = NAMING_ATTRIBUTES[name];
  const naming = namingAttribute === undefined ? null : element.getAttribute(namingAttribute);
  const qualifier = naming !== null ? `[${naming}]` : ORDERED_ELEMENTS.has(name) ? `[${position}]` : '';
  const path = `${parent}${parent === '' ? '' : '/'}${name}${qualifier}`;
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.name !== namingAttribute && !attribute.name.startsWith('xmlns')) {
      fields.push({ path: `${path}/@${attribute.localName ?? attribute.name}`, value: attribute.value });
    }
  }
  const children = childElements(element);
  if (children.length === 0) {
    const text = element.textContent ?? '';
    if (text !== '') {
      fields.push({ path, value: name === 'TrustAnchor' ? anchorOf(text) : text });
    }
    return;
  }
  for (const [index, child] of children.entries()) {
    fieldsOf(child, path, index + 1, fields);
  }
}

function anchorOf(der: string): string {
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(Buffer.from(der, 'base64'));
  } catch (error: unknown) {
    throw new ProfileError('The profile holds a trust anchor that is not a certificate', { cause: error });
  }
  return `${distinguishedName(certificate.subject)} (SHA-256 ${certificate.fingerprint256.replaceAll(':', '').toLowerCase()})`;
}

function lineOf({ path, value }: Field): string {
  return `${path}: ${value}`;
}
