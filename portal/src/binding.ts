import path from 'node:path';
import { type Document, Element, type Node, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { parsePackageXml } from './xml.ts';

const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
export const LABEL_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';
const RELATIONSHIPS_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CUSTOM_XML_ITEM = /^customXml\/item\d+\.xml$/;
// The relationship to a Custom XML Data Storage part, Transitional and Strict.
const CUSTOM_XML_RELATIONSHIPS: readonly string[] = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/customXml',
];
const RELATIONSHIPS_PART = /^(?:(.*)\/)?_rels\/([^/]+)\.rels$/;
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';

// The signatures of an earlier save cover the parts as they were: they are
// dropped before the policy service signs the binding again, with the parts
// the saved package holds, so that a binding it could not sign is stored
// unsigned; and so are the alternative labels they signed (ADR 0026), which
// a signed save gets again.
export async function withoutSignature(file: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(file);
  let changed = false;
  for (const { name, document } of await customXmlParts(zip)) {
    const root = document.documentElement;
    if (!isBinding(root)) {
      continue;
    }
    const dropped = [...signaturesOf(root), ...alternativeContainersOf(root)];
    for (const node of dropped) {
      root.removeChild(node);
    }
    if (dropped.length > 0) {
      zip.file(name, new XMLSerializer().serializeToString(document));
      changed = true;
    }
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : file;
}

// The document label a package's signed binding holds, as the ADatP-4774
// element the label authority wrote; null when the package holds no binding,
// or one without a signature or a label. The portal drops the signature of
// each save before the label authority signs it: a stored binding without one
// is that of a save it could not sign, written unsigned by the label
// authority or by the editor, and anyone able to edit the document could have
// written it.
export async function signedBindingLabelOf(zip: JSZip): Promise<string | null> {
  for (const { document } of await customXmlParts(zip)) {
    const root = document.documentElement;
    if (isBinding(root)) {
      const label = root.getElementsByTagNameNS(LABEL_NAMESPACE, 'originatorConfidentialityLabel')[0];
      return label === undefined || signaturesOf(root).length === 0 ? null : new XMLSerializer().serializeToString(label);
    }
  }
  return null;
}

// Whether the root element of a Custom XML part is an ADatP-4778.2 binding.
function isBinding(root: Element | null): root is Element {
  return root !== null && root.namespaceURI === BINDING_NAMESPACE && root.localName === 'BindingInformation';
}

// The XML signatures of a binding.
function signaturesOf(binding: Element): Node[] {
  return Array.from(binding.childNodes).filter((node) => node.namespaceURI === SIGNATURE_NAMESPACE && node.localName === 'Signature');
}

// The containers of a binding that hold alternative labels.
function alternativeContainersOf(binding: Element): Element[] {
  return Array.from(binding.childNodes).flatMap((node) =>
    node instanceof Element &&
    node.namespaceURI === BINDING_NAMESPACE &&
    node.localName === 'MetadataBindingContainer' &&
    node.getElementsByTagNameNS(LABEL_NAMESPACE, 'alternativeConfidentialityLabel').length > 0
      ? [node]
      : [],
  );
}

// The Custom XML parts of a package, parsed, whatever their names: the
// targets of the customXml relationships of its parts (ECMA-376 Part 1
// §15.2.5), and the parts named as Office and ONLYOFFICE name them, as the
// policy service finds them.
export async function customXmlParts(zip: JSZip): Promise<{ name: string; document: Document }[]> {
  const names = new Set(Object.keys(zip.files).filter((file) => zip.files[file]?.dir === false && CUSTOM_XML_ITEM.test(file)));
  for (const relationshipsPart of Object.keys(zip.files)) {
    const match = RELATIONSHIPS_PART.exec(relationshipsPart);
    const xml = match === null ? undefined : await zip.file(relationshipsPart)?.async('string');
    if (match === null || xml === undefined) {
      continue;
    }
    // Targets are relative to the part the relationships belong to.
    const base = match[1] ?? '';
    const relationships = parsePackageXml(xml);
    for (const relationship of Array.from(relationships.getElementsByTagNameNS(RELATIONSHIPS_NAMESPACE, 'Relationship'))) {
      const target = relationship.getAttribute('Target') ?? '';
      if (!CUSTOM_XML_RELATIONSHIPS.includes(relationship.getAttribute('Type') ?? '') || relationship.getAttribute('TargetMode') === 'External' || target === '') {
        continue;
      }
      const wanted = (target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join(base, target))).toLowerCase();
      const part = Object.keys(zip.files).find((file) => zip.files[file]?.dir === false && file.toLowerCase() === wanted);
      if (part !== undefined) {
        names.add(part);
      }
    }
  }
  // In the order of their numbers, as Office and ONLYOFFICE number the parts
  // they write: customXml/item10.xml comes after customXml/item9.xml.
  const parts: { name: string; document: Document }[] = [];
  for (const name of [...names].sort((first, second) => first.localeCompare(second, 'en', { numeric: true }))) {
    const xml = await zip.file(name)?.async('string');
    if (xml !== undefined) {
      parts.push({ name, document: parsePackageXml(xml) });
    }
  }
  return parts;
}
