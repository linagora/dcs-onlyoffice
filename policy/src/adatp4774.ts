import type { Element } from '@xmldom/xmldom';
import { type DesignatedLabel, formatDateTime, type LabelCodec, type LabelMetadata, type Originator, ORIGINATOR_ID_TYPES, readDates } from './label-codec.ts';
import { requireTagSet, type Label, type LabelRequest } from './labels.ts';
import type { SecurityPolicy } from './spif/model.ts';
import { childElements, childrenNamed, escapeXml, parseXml } from './xml.ts';

// The namespace of ADatP-4774's elements, which the statement of a label
// assertion gives as its schema, whatever syntax its label is in.
export const LABEL_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';

// The two kinds of confidentiality label: the originator's, which nothing
// ever overwrites, and an alternative label under another policy, which
// ADatP-4774.4 generates from it (ADatP-4774.1 §4.2).
export type LabelKind = 'originator' | 'alternative';

// The element that each kind of label is written as.
const LABEL_ELEMENTS: Readonly<Record<LabelKind, string>> = {
  originator: 'originatorConfidentialityLabel',
  alternative: 'alternativeConfidentialityLabel',
};

// The XML syntax of ADatP-4774. The OpenTDF manifest schema lists the
// xml-structured format. The label authority signs a bound label as its
// author wrote it, which no reader reformats
// (docs/specification/protected-portions-in-ooxml.md, section 3.2).
export const xmlLabelCodec: LabelCodec = {
  statement: { schema: LABEL_NAMESPACE, format: 'xml-structured', formerFormats: ['xml'] },
  write: (policy, label, metadata) => writeLabel('originator', policy, label, metadata),
  read: (xml) => readLabel('originator', xml),
  signatureRefusal: (xml) =>
    holdsIgnoredInformation(xml) ? 'The label must hold no privacy mark, and no element of another namespace in its confidentiality information' : null,
};

// An alternative label is never bound to an envelope or a sealed copy: only
// the binding of an Office file holds some (ADR 0026), so that only this
// syntax has them. It has the type of the originator's (ADatP-4774.4 §2.2):
// its originator is whoever generated it, its creation date when, and its
// review date that of the originator label it comes from.
export function writeAlternativeLabel(policy: SecurityPolicy, label: Label, metadata: LabelMetadata): string {
  return writeLabel('alternative', policy, label, metadata);
}

// Reverse of writeAlternativeLabel, null for XML that is no alternative label.
export function readAlternativeLabel(xml: string): DesignatedLabel | null {
  return readLabel('alternative', xml);
}

// The binding of an Office file is a Custom XML part (ADatP-4778.2 §4.6),
// whatever syntax bound labels are written in. The three functions below work
// on the label elements it holds, even those that read as no label.

// The labels of a kind that an element holds, at any depth.
export function labelElementsIn(parent: Element, kind: LabelKind): Element[] {
  return Array.from(parent.getElementsByTagNameNS(LABEL_NAMESPACE, LABEL_ELEMENTS[kind]));
}

export function isLabelElement(element: Element, kind: LabelKind): boolean {
  return isNamed(element, LABEL_ELEMENTS[kind]);
}

// The policy that a label element names, whether or not the rest of it reads;
// empty when it names none.
export function policyNamedBy(label: Element): string {
  return label.getElementsByTagNameNS(LABEL_NAMESPACE, 'PolicyIdentifier')[0]?.textContent?.trim() ?? '';
}

// Element order follows the ADatP-4774 XSD. ReviewDateTime is always written:
// the standard requires it when there is no SuccessionHandling. Category values
// are the SPIF names, never the lacv (ADatP-4774.1 Table 10).
function writeLabel(kind: LabelKind, policy: SecurityPolicy, label: Label, metadata: LabelMetadata): string {
  const element = LABEL_ELEMENTS[kind];
  const categories = label.categories
    .map((category) => {
      const tagSet = requireTagSet(policy, category.tagSet);
      const values = category.values.map((value) => `<slab:GenericValue>${escapeXml(value)}</slab:GenericValue>`).join('');
      return `<slab:Category Type="${category.type}" TagName="${escapeXml(tagSet.name)}" URI="urn:oid:${escapeXml(tagSet.oid)}">${values}</slab:Category>`;
    })
    .join('');
  const originator =
    metadata.originator === null
      ? ''
      : `<slab:OriginatorID IDType="${metadata.originator.idType}">${escapeXml(metadata.originator.name)}</slab:OriginatorID>`;
  return (
    `<slab:${element} xmlns:slab="${LABEL_NAMESPACE}" ReviewDateTime="${formatDateTime(metadata.reviewDateTime)}">` +
    '<slab:ConfidentialityInformation>' +
    `<slab:PolicyIdentifier URI="urn:oid:${escapeXml(policy.oid)}">${escapeXml(policy.name)}</slab:PolicyIdentifier>` +
    `<slab:Classification>${escapeXml(label.classification)}</slab:Classification>` +
    categories +
    '</slab:ConfidentialityInformation>' +
    originator +
    `<slab:CreationDateTime>${formatDateTime(metadata.creationDateTime)}</slab:CreationDateTime>` +
    `</slab:${element}>`
  );
}

// Null unless the XML is a label of that kind with one policy identifier, one
// classification, and categories that hold generic values only. What else
// ADatP-4774 Appendix 1 lets a label carry is ignored: a privacy mark, a
// succession, and elements and attributes of other namespaces, which other
// systems MAY ignore.
function readLabel(kind: LabelKind, xml: string): DesignatedLabel | null {
  const parsed = parseXml(xml);
  if (!parsed.ok || !isLabelElement(parsed.root, kind)) {
    return null;
  }
  const information = onlyChild(parsed.root, 'ConfidentialityInformation');
  if (information === null || !childElements(information).every(isInformationElement)) {
    return null;
  }
  const policyIdentifier = onlyChild(information, 'PolicyIdentifier');
  const policy = textOf(policyIdentifier);
  const classification = textOf(onlyChild(information, 'Classification'));
  if (policyIdentifier === null || policy === null || classification === null) {
    return null;
  }
  const categories: LabelRequest['categories'] = [];
  for (const category of childrenNamed(information, LABEL_NAMESPACE, 'Category')) {
    const tagSet = category.getAttribute('TagName');
    const valueElements = childElements(category);
    const values = valueElements.map(textOf);
    if (!tagSet || valueElements.length === 0 || !valueElements.every((element) => isNamed(element, 'GenericValue')) || values.includes(null)) {
      return null;
    }
    categories.push({ tagSet, values: values.filter((value): value is string => value !== null) });
  }
  const policyUri = policyIdentifier.getAttribute('URI');
  return {
    policy,
    policyUri: policyUri === '' ? null : policyUri,
    request: { classification, categories },
    originator: readOriginator(onlyChild(parsed.root, 'OriginatorID')),
    dates: readDates(textOf(onlyChild(parsed.root, 'CreationDateTime')), parsed.root.getAttribute('ReviewDateTime')),
  };
}

// Whether a label's confidentiality information holds what readLabel ignores
// in it: a privacy mark, or an element of another namespace.
function holdsIgnoredInformation(xml: string): boolean {
  const parsed = parseXml(xml);
  const information = parsed.ok ? childrenNamed(parsed.root, LABEL_NAMESPACE, 'ConfidentialityInformation') : [];
  return information.flatMap(childElements).some((element) => element.namespaceURI !== LABEL_NAMESPACE || element.localName === 'PrivacyMark');
}

function readOriginator(element: Element | null): Originator | null {
  const idType = ORIGINATOR_ID_TYPES.find((candidate) => element?.getAttribute('IDType') === candidate);
  const name = textOf(element);
  return idType === undefined || name === null ? null : { idType, name };
}

const INFORMATION_ELEMENTS: readonly string[] = ['PolicyIdentifier', 'Classification', 'PrivacyMark', 'Category'];

// Whether an element can be a child of ConfidentialityInformation: one the
// schema lists there, or one of another namespace (xs:any ##other, which
// leaves out elements of no namespace).
function isInformationElement(element: Element): boolean {
  const namespace = element.namespaceURI ?? '';
  return namespace === LABEL_NAMESPACE ? INFORMATION_ELEMENTS.includes(element.localName ?? '') : namespace !== '';
}

// Whether an element has that name, in the namespace of labels.
function isNamed(element: Element, localName: string): boolean {
  return element.namespaceURI === LABEL_NAMESPACE && element.localName === localName;
}

// The single child of that name, or null when there is none or several.
function onlyChild(parent: Element, localName: string): Element | null {
  const found = childrenNamed(parent, LABEL_NAMESPACE, localName);
  return found.length === 1 ? (found[0] ?? null) : null;
}

function textOf(element: Element | null): string | null {
  const text = element?.textContent?.trim() ?? '';
  return text === '' ? null : text;
}
