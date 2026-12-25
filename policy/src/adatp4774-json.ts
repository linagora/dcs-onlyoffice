import { LABEL_NAMESPACE } from './adatp4774.ts';
import { isStringList, parsedJson, readField, readTextField, unknownArray } from './guards.ts';
import { type DesignatedLabel, formatDateTime, type LabelCodec, type LabelMetadata, type Originator, ORIGINATOR_ID_TYPES, readDates } from './label-codec.ts';
import { requireTagSet, type Label, type LabelRequest } from './labels.ts';
import type { CategoryType, SecurityPolicy } from './spif/model.ts';

// The JSON syntax of ADatP-4774.7, which only bound labels take: an object
// whose member `ocl` is the originator label. The statement keeps the schema
// of a label in XML, and its format names the syntax (ADR 0028).
export const jsonLabelCodec: LabelCodec = {
  statement: { schema: LABEL_NAMESPACE, format: 'json-structured', formerFormats: [] },
  write: writeLabel,
  read: readLabel,
  signatureRefusal: (json, policy, label) => (json === canonicalTextOf(json, policy, label) ? null : 'A label in JSON must be in its canonical form (RFC 8785), as the policy service writes it, and hold nothing else'),
};

const CATEGORY_TYPES: Readonly<Record<CategoryType, string>> = { RESTRICTIVE: 'R', PERMISSIVE: 'P', INFORMATIVE: 'I' };
const ORIGINATOR_TYPES: Readonly<Record<Originator['idType'], string>> = { rfc822Name: 'rfc822', directoryName: 'dir' };

// The label in the canonical form of RFC 8785: without white space, its
// strings as JSON.stringify writes them, the members of each object in the
// order of their names, in which they stand here.
function writeLabel(policy: SecurityPolicy, label: Label, { creationDateTime, reviewDateTime, originator }: LabelMetadata): string {
  const categories = label.categories.map((category) => {
    const tagSet = requireTagSet(policy, category.tagSet);
    return { name: tagSet.name, type: CATEGORY_TYPES[category.type], uri: `urn:oid:${tagSet.oid}`, vals: category.values };
  });
  return JSON.stringify({
    ocl: {
      ...(categories.length === 0 ? {} : { catl: categories }),
      cls: label.classification,
      dcr: formatDateTime(creationDateTime),
      drv: formatDateTime(reviewDateTime),
      ...(originator === null ? {} : { orig: { id: originator.name, type: ORIGINATOR_TYPES[originator.idType] } }),
      pol: policy.name,
      puri: `urn:oid:${policy.oid}`,
    },
  });
}

// Null unless the text is JSON, canonical or not, whose originator label has
// one policy, one classification, and categories that hold values. What else
// ADatP-4774.7 lets a label carry is ignored, as in XML: a privacy mark, a
// succession, an alternative label beside it, and members of its own.
function readLabel(json: string): DesignatedLabel | null {
  const label = readField(parsedJson(json), 'ocl');
  const policy = textOf(readField(label, 'pol'));
  const policyUri = readField(label, 'puri');
  const classification = textOf(readField(label, 'cls'));
  const categories = readCategories(readField(label, 'catl'));
  if (policy === null || (policyUri !== null && typeof policyUri !== 'string') || classification === null || categories === null) {
    return null;
  }
  return {
    policy,
    policyUri,
    request: { classification, categories },
    originator: readOriginator(readField(label, 'orig')),
    dates: readDates(readTextField(label, 'dcr'), readTextField(label, 'drv')),
  };
}

// The canonical text of the label that a text reads as, with the originator
// and the dates of that text; null when it lacks a date. The two differ by
// whatever readLabel leaves out: the form of the text, a member it does not
// know, or a category's type and identifier, which the SPIF gives.
function canonicalTextOf(json: string, policy: SecurityPolicy, label: Label): string | null {
  const read = readLabel(json);
  return read === null || read.dates === null ? null : writeLabel(policy, label, { ...read.dates, originator: read.originator });
}

// The categories of a label, which may have no list of them; null when what
// it has is no list, or when one of them lacks a name or a value.
function readCategories(list: unknown): LabelRequest['categories'] | null {
  const items = list === null ? [] : unknownArray(list);
  if (items === null) {
    return null;
  }
  const categories: LabelRequest['categories'] = [];
  for (const category of items) {
    const tagSet = textOf(readField(category, 'name'));
    const values = readField(category, 'vals');
    if (tagSet === null || !isStringList(values) || values.length === 0) {
      return null;
    }
    categories.push({ tagSet, values });
  }
  return categories;
}

function readOriginator(originator: unknown): Originator | null {
  const idType = ORIGINATOR_ID_TYPES.find((candidate) => ORIGINATOR_TYPES[candidate] === readField(originator, 'type'));
  const name = textOf(readField(originator, 'id'));
  return idType === undefined || name === null ? null : { idType, name };
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
