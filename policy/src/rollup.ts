import { type LabelBounds, NO_BOUNDS, type Requirement } from './label-rules.ts';
import { type Label, type LabelCategory, type LabelRequest, requireClassification, validateLabel, valuesIn } from './labels.ts';
import type { SecurityPolicy, TagCategory } from './spif/model.ts';
import { classificationNamed } from './spif/lookup.ts';
import { settingsFileOf } from './spif/policy-settings.ts';

export type RollupRule = 'clear-parts' | 'high-water-mark';

export const ROLLUP_RULES: readonly RollupRule[] = ['clear-parts', 'high-water-mark'];

export function isRollupRule(value: string): value is RollupRule {
  const names: readonly string[] = ROLLUP_RULES;
  return names.includes(value);
}

// Under the clear-parts rule, a document whose portions are more restrictive
// than its base label gets its policy's rollup indicator: a policy without
// one stops the service at its start rather than failing at a save.
export function requireRollupIndicators(policies: readonly SecurityPolicy[], rule: RollupRule): void {
  if (rule !== 'clear-parts') {
    return;
  }
  const lacking = policies.find((policy) => policy.rollupIndicator === null);
  if (lacking !== undefined) {
    throw new Error(noRollupIndicator(lacking));
  }
}

// The high-water-mark rule intersects permissive categories: the document
// label of a mission space's document with a portion in the national context
// would hold no context value, and its sealed copies would open to readers
// outside the mission (ADR 0022). Under that rule, a policy that declares a
// national context stops the service at its start.
export function requireClearPartsForNationalContexts(policies: readonly SecurityPolicy[], rule: RollupRule): void {
  if (rule !== 'high-water-mark') {
    return;
  }
  const declaring = policies.find((policy) => policy.nationalContext !== null);
  if (declaring !== undefined) {
    throw new Error(
      `${declaring.name} declares a national context in ${settingsFileOf(declaring.sourceFile)}, which needs the clear-parts rule: under high-water-mark, the document label of a mission space's document with a portion in the national context would hold no context value`,
    );
  }
}

// Why the clear-parts rule cannot label a document of a policy that names no
// rollup indicator, and what the deployment can do.
function noRollupIndicator(policy: SecurityPolicy): string {
  const informative = policy.tagSets.some((tagSet) => tagSet.type === 'INFORMATIVE' && tagSet.categories.length > 0);
  return informative
    ? `${policy.name} names no rollup indicator, which the clear-parts rule needs: give one in ${settingsFileOf(policy.sourceFile)}, beside its SPIF, or choose the high-water-mark rule`
    : `${policy.name} has no informative category to name as its rollup indicator, which the clear-parts rule needs: choose the high-water-mark rule`;
}

export type DocumentLabelResult =
  | { ok: true; label: Label; moreRestrictivePortions: boolean }
  | { ok: false; error: string };

// clear-parts: the document label covers the unprotected content (the base
// label) and gains the policy's rollup indicator when a portion is more
// restrictive. high-water-mark: the classic dominant label of every label.
export function computeDocumentLabel(
  policy: SecurityPolicy,
  base: Label,
  portions: Label[],
  rule: RollupRule,
): DocumentLabelResult {
  const moreRestrictivePortions = portions.some((portion) => isMoreRestrictive(policy, portion, base));
  let candidate: Label;
  if (rule === 'high-water-mark') {
    candidate = highWaterMark(policy, [base, ...portions]);
  } else if (moreRestrictivePortions) {
    const withIndicator = addRollupIndicator(policy, base);
    if (withIndicator === null) {
      return { ok: false, error: noRollupIndicator(policy) };
    }
    candidate = withIndicator;
  } else {
    candidate = base;
  }
  const validation = validateLabel(policy, toRequest(candidate));
  if (!validation.valid) {
    return { ok: false, error: `The document label is not valid: ${validation.errors.join('; ')}` };
  }
  return { ok: true, label: validation.label, moreRestrictivePortions };
}

// ADatP-4774.1 section 4.4: highest classification by hierarchy, restrictive
// and informative categories united, permissive categories intersected (a tag
// set missing from one label is dropped). The standard reads release
// categories as widening dissemination, so the result can impose fewer of
// them than a portion does: under the access decision that isMoreRestrictive
// follows, a reader allowed by the result may still be refused that portion.
export function highWaterMark(policy: SecurityPolicy, labels: Label[]): Label {
  const classification = labels
    .map((label) => classificationNamed(policy, label.classification))
    .filter((candidate) => candidate !== null)
    .reduce((highest, current) => (current.hierarchy > highest.hierarchy ? current : highest));
  const categories: LabelCategory[] = [];
  for (const tagSet of policy.tagSets) {
    const perLabel = labels.map((label) => valuesIn(label, tagSet.name));
    const selected =
      tagSet.type === 'PERMISSIVE'
        ? perLabel.reduce((common, values) => common.filter((value) => values.includes(value)))
        : [...new Set(perLabel.flat())];
    const ordered = tagSet.categories.map((category) => category.name).filter((name) => selected.includes(name));
    if (ordered.length > 0) {
      categories.push({ tagSet: tagSet.name, type: tagSet.type, values: ordered });
    }
  }
  return { policy: policy.name, classification: classification.name, categories };
}

function addRollupIndicator(policy: SecurityPolicy, label: Label): Label | null {
  const indicator = policy.rollupIndicator;
  if (indicator === null) {
    return null;
  }
  const extra: Label = {
    policy: policy.name,
    classification: label.classification,
    categories: [{ tagSet: indicator.tagSet, type: 'INFORMATIVE', values: [indicator.category] }],
  };
  return highWaterMark(policy, [label, { ...label, categories: [...label.categories, ...extra.categories] }]);
}

// True when a reader allowed by `base` may be refused `portion` by the access
// decision (see access.ts). OpenTDF's anyOf attribute rule reads permissive
// values the same way.
export function isMoreRestrictive(policy: SecurityPolicy, portion: Label, base: Label): boolean {
  const hierarchyOf = (label: Label): number =>
    classificationNamed(policy, label.classification)?.hierarchy ?? 0;
  if (hierarchyOf(portion) > hierarchyOf(base)) {
    return true;
  }
  return policy.tagSets.some((tagSet) => {
    const portionValues = valuesIn(portion, tagSet.name);
    const baseValues = valuesIn(base, tagSet.name);
    switch (tagSet.type) {
      case 'RESTRICTIVE':
        return portionValues.some((value) => !baseValues.includes(value));
      case 'PERMISSIVE':
        return portionValues.length > 0 && (baseValues.length === 0 || baseValues.some((value) => !portionValues.includes(value)));
      default:
        return false;
    }
  });
}

// The same comparison as the bounds of the labels that do not lower the
// current one, for a label chosen step by step: they keep its restrictive
// values, and among its permissive values one at least, and no other. Null
// when no label lowers it.
export function raisingBounds(policy: SecurityPolicy, current: Label): LabelBounds | null {
  const { hierarchy: lowest } = requireClassification(policy, current.classification);
  const barred = new Set<TagCategory>();
  const requirements: Requirement[] = [];
  for (const tagSet of policy.tagSets) {
    const values = valuesIn(current, tagSet.name);
    const kept = tagSet.categories.filter((category) => values.includes(category.name));
    if (tagSet.type === 'RESTRICTIVE') {
      requirements.push(...kept.map((category): Requirement => ({ rule: 'kept', by: null, among: new Set([category]), least: 1, most: 1 })));
    }
    if (tagSet.type === 'PERMISSIVE' && kept.length > 0) {
      requirements.push({ rule: 'kept', by: null, among: new Set(kept), least: 1, most: Infinity });
      for (const category of tagSet.categories.filter((candidate) => !kept.includes(candidate))) {
        barred.add(category);
      }
    }
  }
  const isLowest = policy.classifications.every((classification) => classification.obsolete || classification.hierarchy >= lowest);
  return isLowest && requirements.length === 0 ? null : { ...NO_BOUNDS, lowest, barred, requirements };
}

function toRequest(label: Label): LabelRequest {
  return {
    classification: label.classification,
    categories: label.categories.map((category) => ({ tagSet: category.tagSet, values: category.values })),
  };
}
