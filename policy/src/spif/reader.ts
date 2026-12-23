import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Element } from '@xmldom/xmldom';
import { ancestorNamed, SIGNATURE_NAMESPACE } from '../binding-signature.ts';
import { countedValues, isChoosable, type Label, type LabelRequest, validateLabel, valuesIn } from '../labels.ts';
import { childrenNamed, parseXml } from '../xml.ts';
import { categoryNamed, classificationNamed, sameName, tagSetNamed } from './lookup.ts';
import { readPolicySettings, settingsFileOf } from './policy-settings.ts';
import { checkEquivalences } from './equivalences.ts';
import { SpifError } from './spif-error.ts';
import type {
  CategoryGroup,
  CategoryTagSet,
  CategoryType,
  EquivalenceApplied,
  EquivalentCategory,
  EquivalentClassification,
  EquivalentPolicy,
  IssuedSpif,
  MarkingPhrase,
  MarkingQualifier,
  NationalContext,
  QualifierCode,
  RequiredCategoryRule,
  RollupIndicator,
  RuleOperation,
  SecurityClassification,
  SecurityPolicy,
  TagCategory,
} from './model.ts';

export const SPIF_NAMESPACE = 'http://www.xmlspif.org/spif';
export const EXTENSION_NAMESPACE = 'urn:linagora:dcs:spif:1';

const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const SUPPORTED_SCHEMA_VERSIONS: readonly string[] = ['2.0', '2.1'];
const RULE_OPERATIONS: readonly string[] = ['onlyOne', 'oneOrMore', 'all'] satisfies RuleOperation[];
const QUALIFIER_CODES: readonly string[] = ['prefix', 'separator', 'suffix'] satisfies QualifierCode[];
const APPLIED_VALUES: readonly string[] = ['encrypt', 'decrypt', 'both'] satisfies EquivalenceApplied[];

// The W3C colour names allowed by the SPIF 2.1 schema, which misspells fuchsia.
const NAMED_COLORS: Readonly<Record<string, string>> = {
  aqua: '#00FFFF',
  black: '#000000',
  blue: '#0000FF',
  fuchsia: '#FF00FF',
  fuschia: '#FF00FF',
  gray: '#808080',
  green: '#008000',
  lime: '#00FF00',
  maroon: '#800000',
  navy: '#000080',
  olive: '#808000',
  purple: '#800080',
  red: '#FF0000',
  silver: '#C0C0C0',
  teal: '#008080',
  white: '#FFFFFF',
  yellow: '#FFFF00',
};


export async function loadPolicies(directory: string): Promise<SecurityPolicy[]> {
  const entries = await readdir(directory);
  const files = entries.filter((file) => file.endsWith('.xml')).sort();
  if (files.length === 0) {
    throw new SpifError(`No SPIF file in ${directory}`);
  }
  const policies: SecurityPolicy[] = [];
  for (const file of files) {
    const fromSpif = parseSpif(await readFile(path.join(directory, file)), file);
    const settingsFile = settingsFileOf(file);
    const policy = entries.includes(settingsFile) ? withSettings(fromSpif, await readFile(path.join(directory, settingsFile), 'utf8'), settingsFile) : fromSpif;
    if (policies.some((existing) => sameName(existing.name, policy.name))) {
      throw new SpifError(`${file}: policy ${policy.name} is already defined by another SPIF`);
    }
    // A mission profile designates a policy by its OID.
    const sameOid = policies.find((existing) => existing.oid === policy.oid);
    if (sameOid !== undefined) {
      throw new SpifError(`${file}: policy ${policy.name} has the OID ${policy.oid}, which policy ${sameOid.name} of ${sameOid.sourceFile} has already`);
    }
    policies.push(policy);
  }
  // Equivalences between the policies loaded must read a label of one as a
  // label of the other.
  checkEquivalences(policies);
  return policies;
}

// A policy as its SPIF and the settings beside it give it; settings that do
// not read, that name another policy, or that disagree with the SPIF's
// extensions stop the service. A SPIF that the platform extended may keep
// its extensions beside settings that agree with them.
function withSettings(policy: SecurityPolicy, text: string, settingsFile: string): SecurityPolicy {
  return inFile(settingsFile, () => {
    const settings = readPolicySettings(text);
    const { name, oid } = settings.policy;
    if (!sameName(name, policy.name) || oid !== policy.oid) {
      throw new SpifError(`the settings name policy ${name} (${oid}), not ${policy.name} (${policy.oid})`);
    }
    const namespace = settings.attributeNamespace === null ? null : attributeNamespaceOf(settings.attributeNamespace);
    if (namespace !== null && policy.attributeNamespace !== null && namespace !== policy.attributeNamespace) {
      throw new SpifError(`the settings give the attribute namespace ${namespace}, where the SPIF's extensions give ${policy.attributeNamespace}`);
    }
    const indicator = settings.rollupIndicator;
    if (indicator !== null && policy.rollupIndicator !== null && !sameIndicator(indicator, policy.rollupIndicator)) {
      throw new SpifError(`the settings give the rollup indicator ${described(indicator)}, where the SPIF's extensions give ${described(policy.rollupIndicator)}`);
    }
    // Checked again: the rollup indicator that the settings name is a value
    // that no label may be given.
    const configured = checkSelectionLimits({
      ...policy,
      attributeNamespace: namespace ?? policy.attributeNamespace,
      rollupIndicator: informativeRollupIndicator(policy, indicator ?? policy.rollupIndicator),
      nationalContext: settings.nationalContext === null ? null : grantingNationalContext(policy, settings.nationalContext),
    });
    return settings.defaultLabel === null ? configured : { ...configured, defaultLabel: allowedDefaultLabel(configured, settings.defaultLabel) };
  });
}

// The default label the settings give: a label the policy allows, without the
// rollup indicator, which only a document label holds, nor a value of the tag
// set of the national context, which only the documents of a mission's space
// hold.
function allowedDefaultLabel(policy: SecurityPolicy, given: LabelRequest): Label {
  const validation = validateLabel(policy, given);
  if (!validation.valid) {
    throw new SpifError(`the default label is not a label of ${policy.name}: ${validation.errors.join('; ')}`);
  }
  const { rollupIndicator, nationalContext } = policy;
  if (rollupIndicator !== null && valuesIn(validation.label, rollupIndicator.tagSet).includes(rollupIndicator.category)) {
    throw new SpifError(`the default label holds the rollup indicator, ${described(rollupIndicator)}, which only a document label holds`);
  }
  const contextValues = nationalContext === null ? [] : valuesIn(validation.label, nationalContext.tagSet);
  if (nationalContext !== null && contextValues.length > 0) {
    throw new SpifError(
      `the default label holds ${contextValues.join(', ')} of ${nationalContext.tagSet}, the tag set of the national context, which only a document of a mission's space holds`,
    );
  }
  return validation.label;
}

// The national context the settings give, spelt as the SPIF spells it: a
// category that grants access, as a mission's context value must be.
function grantingNationalContext(policy: SecurityPolicy, given: NationalContext): NationalContext {
  const tagSet = tagSetNamed(policy, given.tagSet);
  const category = tagSet === null ? null : categoryNamed(tagSet, given.category);
  if (tagSet === null || category === null) {
    throw new SpifError(`the national context ${described(given)} is not a category of ${policy.name}`);
  }
  if (tagSet.type === 'INFORMATIVE') {
    throw new SpifError(`the national context ${described(given)} is a category of an informative tag set of ${policy.name}`);
  }
  if (category.obsolete) {
    throw new SpifError(`the national context ${described(given)} is an obsolete category of ${policy.name}`);
  }
  // Outside a mission's space, a label holds no value of that tag set.
  if (tagSet.minSelection > 0) {
    throw new SpifError(
      `the national context ${described(given)} is a category of ${tagSet.name}, which requires at least ${countedValues(tagSet.minSelection)}: no label outside a mission's space may hold one`,
    );
  }
  return { tagSet: tagSet.name, category: category.name };
}

// The policy of a SPIF, as its authority issued it, byte for byte.
export function parseSpif(bytes: Uint8Array, sourceFile: string): SecurityPolicy {
  const issued: IssuedSpif = { sha256: createHash('sha256').update(bytes).digest('hex'), xml: new TextDecoder().decode(bytes) };
  return inFile(sourceFile, () => readPolicy(parseSpifXml(issued.xml), sourceFile, issued));
}

// A read of a file of the folder, whose errors name the file.
function inFile<T>(file: string, read: () => T): T {
  try {
    return read();
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new SpifError(`${file}: ${reason}`, { cause: error });
  }
}

function parseSpifXml(xml: string): Element {
  const parsed = parseXml(xml);
  if (!parsed.ok) {
    throw new SpifError(parsed.error);
  }
  return parsed.root;
}

function readPolicy(root: Element, sourceFile: string, issued: IssuedSpif): SecurityPolicy {
  if (root.namespaceURI !== SPIF_NAMESPACE || root.localName !== 'SPIF') {
    throw new SpifError(`the root element must be SPIF in namespace ${SPIF_NAMESPACE}`);
  }
  const schemaVersion = requiredAttribute(root, 'schemaVersion');
  if (!SUPPORTED_SCHEMA_VERSIONS.includes(schemaVersion)) {
    throw new SpifError(`SPIF schema ${schemaVersion} is not supported (supported: ${SUPPORTED_SCHEMA_VERSIONS.join(', ')})`);
  }
  const policyId = requiredChild(root, 'securityPolicyId');
  const classifications = children(requiredChild(root, 'securityClassifications'), 'securityClassification').map(
    readClassification,
  );
  if (classifications.length === 0) {
    throw new SpifError('the SPIF defines no classification');
  }
  const tagSetsElement = optionalChild(root, 'securityCategoryTagSets');
  const tagSets = tagSetsElement === null ? [] : children(tagSetsElement, 'securityCategoryTagSet').map(readTagSet);
  const policy: SecurityPolicy = {
    name: requiredAttribute(policyId, 'name'),
    oid: requiredAttribute(policyId, 'id'),
    version: root.getAttribute('version') || '1',
    issued,
    rollupIndicator: readRollupIndicator(root),
    nationalContext: null,
    defaultLabel: null,
    attributeNamespace: readAttributeNamespace(root),
    classifications,
    tagSets,
    markings: readMarkings(root),
    qualifiers: readQualifiers(root),
    equivalentPolicies: readEquivalentPolicies(root),
    sourceFile,
  };
  checkConsistency(policy);
  return checkSelectionLimits({ ...policy, rollupIndicator: informativeRollupIndicator(policy, policy.rollupIndicator) });
}

function readClassification(element: Element): SecurityClassification {
  const color = element.getAttribute('color');
  return {
    name: requiredAttribute(element, 'name'),
    lacv: integerAttribute(element, 'lacv'),
    hierarchy: integerAttribute(element, 'hierarchy'),
    color: color === null || color === '' ? null : normalizeColor(color),
    obsolete: element.getAttribute('obsolete') === 'true',
    markings: readMarkings(element),
    requiredCategories: children(element, 'requiredCategory').map(readRequiredCategory),
    equivalents: children(element, 'equivalentClassification').map(readEquivalentClassification),
  };
}

function readTagSet(element: Element): CategoryTagSet {
  const name = requiredAttribute(element, 'name');
  const tags = children(element, 'securityCategoryTag');
  if (tags.length !== 1 || tags[0] === undefined) {
    throw new SpifError(`tag set ${name} must hold exactly one securityCategoryTag`);
  }
  const tag = tags[0];
  const oid = requiredAttribute(element, 'id');
  const maxSelection = tag.getAttribute('maxSelection');
  const minSelection = tag.getAttribute('minSelection');
  return {
    name,
    oid,
    codeArc: oid.slice(oid.lastIndexOf('.') + 1),
    type: categoryType(tag, `tag set ${name}`),
    singleSelection: tag.getAttribute('singleSelection') === 'true',
    // The schema's "unbounded" sets no maximum.
    maxSelection: maxSelection === null || maxSelection === '' || maxSelection === 'unbounded' ? null : parseInteger(maxSelection, 'maxSelection', tag),
    minSelection: minSelection === null ? 0 : parseInteger(minSelection, 'minSelection', tag),
    categories: children(tag, 'tagCategory').map(readTagCategory),
    qualifiers: readQualifiers(tag),
  };
}

function readTagCategory(element: Element): TagCategory {
  const requiredClass = element.getAttribute('requiredClass');
  return {
    name: requiredAttribute(element, 'name'),
    lacv: integerAttribute(element, 'lacv'),
    obsolete: element.getAttribute('obsolete') === 'true',
    markings: readMarkings(element),
    excludedClasses: children(element, 'excludedClass').map((excluded) => (excluded.textContent ?? '').trim()),
    requiredClass: requiredClass === null || requiredClass === '' ? null : requiredClass,
    requiredCategories: children(element, 'requiredCategory').map(readRequiredCategory),
    excludedCategories: children(element, 'excludedCategory').map(readCategoryGroup),
    equivalents: children(element, 'equivalentSecCategoryTag').map(readEquivalentCategory),
  };
}

// ADatP-4774.1 section 3.3.4: enumerated tags take the type of their enumType,
// and tagType7 carries informative categories. An equivalent category gives
// the type of the tag set it designates the same way.
function categoryType(tag: Element, owner: string): CategoryType {
  const tagType = requiredAttribute(tag, 'tagType');
  const effective = tagType === 'enumerated' ? requiredAttribute(tag, 'enumType') : tagType;
  switch (effective) {
    case 'restrictive':
      return 'RESTRICTIVE';
    case 'permissive':
      return 'PERMISSIVE';
    case 'tagType7':
      return 'INFORMATIVE';
    default:
      throw new SpifError(`${owner} has an unsupported tag type ${tagType}`);
  }
}

function readEquivalentPolicies(root: Element): EquivalentPolicy[] {
  const declared = optionalChild(root, 'equivalentPolicies');
  return (declared === null ? [] : children(declared, 'equivalentPolicy')).map((element) => ({
    name: requiredAttribute(element, 'name'),
    oid: requiredAttribute(element, 'id'),
    requiredCategories: children(element, 'requiredCategory').map(readRequiredCategory),
  }));
}

function readEquivalentClassification(element: Element): EquivalentClassification {
  return {
    policy: requiredAttribute(element, 'policyRef'),
    lacv: integerAttribute(element, 'lacv'),
    applied: appliedOf(element),
    requiredCategories: children(element, 'requiredCategory').map(readRequiredCategory),
  };
}

// A category discarded may leave out the category it would be equivalent to:
// the schema says its tag set and lacv are not used.
function readEquivalentCategory(element: Element): EquivalentCategory {
  const policy = requiredAttribute(element, 'policyRef');
  const action = element.getAttribute('action');
  if (action !== null && action !== '' && action !== 'discard') {
    throw new SpifError(`an equivalent category under ${policy} has an unknown action ${action}`);
  }
  return {
    policy,
    tagSetOid: requiredAttribute(element, 'tagSetId'),
    type: categoryType(element, `an equivalent category under ${policy}`),
    lacv: integerAttribute(element, 'lacv'),
    applied: appliedOf(element),
    discarded: action === 'discard',
  };
}

function appliedOf(element: Element): EquivalenceApplied {
  const applied = requiredAttribute(element, 'applied');
  if (!isApplied(applied)) {
    throw new SpifError(`${element.localName} has an unknown applied value ${applied}`);
  }
  return applied;
}

function isApplied(value: string): value is EquivalenceApplied {
  return APPLIED_VALUES.includes(value);
}

function readRequiredCategory(element: Element): RequiredCategoryRule {
  const operation = requiredAttribute(element, 'operation');
  if (!isRuleOperation(operation)) {
    throw new SpifError(`unknown requiredCategory operation ${operation}`);
  }
  return { operation, groups: children(element, 'categoryGroup').map(readCategoryGroup) };
}

function isRuleOperation(value: string): value is RuleOperation {
  return RULE_OPERATIONS.includes(value);
}

// A group without lacv designates the whole tag set (`all="true"` or omitted).
function readCategoryGroup(element: Element): CategoryGroup {
  const lacv = element.getAttribute('lacv');
  return {
    tagSet: requiredAttribute(element, 'tagSetRef'),
    lacv: lacv === null || lacv === '' ? null : parseInteger(lacv, 'lacv', element),
  };
}

function readMarkings(element: Element): MarkingPhrase[] {
  return children(element, 'markingData').map((marking) => ({
    phrase: marking.getAttribute('phrase'),
    language: languageOf(marking),
    codes: children(marking, 'code').map((code) => (code.textContent ?? '').trim()),
  }));
}

function readQualifiers(element: Element): MarkingQualifier[] {
  const markingQualifier = children(element, 'markingQualifier')[0];
  if (markingQualifier === undefined) {
    return [];
  }
  return children(markingQualifier, 'qualifier').flatMap((qualifier) => {
    const code = qualifier.getAttribute('qualifierCode') ?? '';
    if (!isQualifierCode(code)) {
      return [];
    }
    return [
      {
        code,
        text: qualifier.getAttribute('markingQualifier') ?? '',
        language: languageOf(qualifier),
      },
    ];
  });
}

function isQualifierCode(value: string): value is QualifierCode {
  return QUALIFIER_CODES.includes(value);
}

function languageOf(element: Element): string | null {
  return element.getAttributeNS(XML_NAMESPACE, 'lang') || null;
}

function readRollupIndicator(root: Element): RollupIndicator | null {
  const indicator = projectExtension(root, 'rollupIndicator');
  return indicator === null ? null : { tagSet: requiredAttribute(indicator, 'tagSet'), category: requiredAttribute(indicator, 'category') };
}

function readAttributeNamespace(root: Element): string | null {
  const declaration = projectExtension(root, 'attributeNamespace');
  return declaration === null ? null : attributeNamespaceOf(requiredAttribute(declaration, 'name'));
}

// Host names ignore case; OpenTDF writes them in lower case.
function attributeNamespaceOf(name: string): string {
  return name.toLowerCase();
}

// Project extensions sit in the SPIF's `extensions` element, outside any
// signature there: a signature over the whole SPIF covers all of it but
// itself.
function projectExtension(root: Element, localName: string): Element | null {
  const extensions = optionalChild(root, 'extensions');
  const found = extensions === null ? [] : Array.from(extensions.getElementsByTagNameNS(EXTENSION_NAMESPACE, localName));
  return found.find((element) => ancestorNamed(element, SIGNATURE_NAMESPACE, 'Signature') === null) ?? null;
}

// The rollup indicator, from the SPIF's extensions or the settings beside
// it, which must name an informative category of the policy, as the SPIF
// spells its tag set and category: the document label is computed from
// those names.
function informativeRollupIndicator(policy: SecurityPolicy, indicator: RollupIndicator | null): RollupIndicator | null {
  if (indicator === null) {
    return null;
  }
  const tagSet = tagSetNamed(policy, indicator.tagSet);
  const category = tagSet === null || tagSet.type !== 'INFORMATIVE' ? null : categoryNamed(tagSet, indicator.category);
  if (tagSet === null || category === null) {
    throw new SpifError(`the rollup indicator must be an informative category (${described(indicator)})`);
  }
  return { tagSet: tagSet.name, category: category.name };
}

function sameIndicator(one: RollupIndicator, other: RollupIndicator): boolean {
  return sameName(one.tagSet, other.tagSet) && sameName(one.category, other.category);
}

function described(indicator: RollupIndicator): string {
  return `${indicator.tagSet} / ${indicator.category}`;
}

function checkConsistency(policy: SecurityPolicy): SecurityPolicy {
  assertUnique(policy.classifications.map((classification) => classification.name.toUpperCase()), 'classification name');
  assertUnique(policy.classifications.map((classification) => String(classification.lacv)), 'classification lacv');
  assertUnique(policy.tagSets.map((tagSet) => tagSet.name.toUpperCase()), 'tag set name');
  assertUnique(policy.tagSets.map((tagSet) => tagSet.codeArc), 'tag set OID last arc');
  for (const tagSet of policy.tagSets) {
    assertUnique(tagSet.categories.map((category) => category.name.toUpperCase()), `category name in ${tagSet.name}`);
    assertUnique(tagSet.categories.map((category) => String(category.lacv)), `category lacv in ${tagSet.name}`);
    for (const category of tagSet.categories) {
      for (const classificationName of [...category.excludedClasses, ...(category.requiredClass === null ? [] : [category.requiredClass])]) {
        if (classificationNamed(policy, classificationName) === null) {
          throw new SpifError(`category ${category.name} refers to unknown classification ${classificationName}`);
        }
      }
      const groups = [
        ...category.excludedCategories,
        ...category.requiredCategories.flatMap((rule) => rule.groups),
      ];
      for (const group of groups) {
        if (tagSetNamed(policy, group.tagSet) === null) {
          throw new SpifError(`category ${category.name} refers to unknown tag set ${group.tagSet}`);
        }
      }
    }
  }
  checkEquivalentPolicies(policy);
  return policy;
}

// ADatP-4774.1 section 3.4: every equivalence refers to an equivalent policy
// the SPIF declares, each declared once, and none is the SPIF's own.
function checkEquivalentPolicies(policy: SecurityPolicy): void {
  assertUnique(policy.equivalentPolicies.map((equivalent) => equivalent.name.toUpperCase()), 'equivalent policy name');
  assertUnique(policy.equivalentPolicies.map((equivalent) => equivalent.oid), 'equivalent policy OID');
  for (const equivalent of policy.equivalentPolicies) {
    if (sameName(equivalent.name, policy.name) || equivalent.oid === policy.oid) {
      throw new SpifError(`the equivalent policy ${equivalent.name} (${equivalent.oid}) is the SPIF's own policy`);
    }
  }
  const references = [
    ...policy.classifications.flatMap((classification) => classification.equivalents.map(({ policy: name }) => ({ name, of: `classification ${classification.name}` }))),
    ...policy.tagSets.flatMap((tagSet) =>
      tagSet.categories.flatMap((category) => category.equivalents.map(({ policy: name }) => ({ name, of: `category ${tagSet.name}:${category.name}` }))),
    ),
  ];
  for (const reference of references) {
    if (!policy.equivalentPolicies.some((equivalent) => sameName(equivalent.name, reference.name))) {
      throw new SpifError(`${reference.of} has an equivalent under ${reference.name}, which the SPIF does not declare among its equivalent policies`);
    }
  }
}

// A tag set's minimum must leave a label some way to reach it: no more than
// its maximum, nor than the values a label may hold, neither obsolete nor the
// rollup indicator, which only a document label holds.
function checkSelectionLimits(policy: SecurityPolicy): SecurityPolicy {
  for (const tagSet of policy.tagSets) {
    const { name, minSelection, maxSelection } = tagSet;
    const required = `tag set ${name} requires at least ${countedValues(minSelection)}`;
    if (tagSet.singleSelection && minSelection > 1) {
      throw new SpifError(`${required} but allows a single one`);
    }
    if (maxSelection !== null && minSelection > maxSelection) {
      throw new SpifError(`${required} but allows at most ${maxSelection}`);
    }
    const holdable = tagSet.categories.filter((category) => isChoosable(policy, tagSet, category)).length;
    if (minSelection > holdable) {
      throw new SpifError(`${required} but a label may hold ${holdable} of them`);
    }
  }
  return policy;
}

function assertUnique(values: string[], what: string): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      throw new SpifError(`duplicate ${what} ${value}`);
    }
    seen.add(value);
  }
  return values;
}

function normalizeColor(color: string): string {
  const named = NAMED_COLORS[color.toLowerCase()];
  if (named !== undefined) {
    return named;
  }
  if (/^#[0-9a-fA-F]{6}$/.test(color)) {
    return color.toUpperCase();
  }
  throw new SpifError(`unsupported colour ${color}`);
}

function children(parent: Element, localName: string): Element[] {
  return childrenNamed(parent, SPIF_NAMESPACE, localName);
}

function optionalChild(parent: Element, localName: string): Element | null {
  return children(parent, localName)[0] ?? null;
}

function requiredChild(parent: Element, localName: string): Element {
  const child = optionalChild(parent, localName);
  if (child === null) {
    throw new SpifError(`missing element ${localName} in ${parent.localName}`);
  }
  return child;
}

function requiredAttribute(element: Element, name: string): string {
  const value = element.getAttribute(name);
  if (value === null || value === '') {
    throw new SpifError(`missing attribute ${name} on ${element.localName}`);
  }
  return value;
}

function integerAttribute(element: Element, name: string): number {
  return parseInteger(requiredAttribute(element, name), name, element);
}

// Number.parseInt would read "2oops" as 2: the whole value must be digits.
function parseInteger(text: string, name: string, element: Element): number {
  if (!/^\d+$/.test(text)) {
    throw new SpifError(`attribute ${name} on ${element.localName} must be a non-negative integer, not "${text}"`);
  }
  return Number(text);
}
