import type { ClearanceTerms } from './directory/clearance.ts';
import { type LabelBounds, NO_BOUNDS, type Requirement } from './label-rules.ts';
import type { Label } from './labels.ts';
import { classificationNamed, sameName } from './spif/lookup.ts';
import type { SecurityPolicy, TagCategory } from './spif/model.ts';

// The SPIF access control decision, as spiffing implements it: a clearance
// holds every classification up to its highest one, and must hold each
// restrictive category of the label and one value of each of its permissive
// categories. Informative categories play no part in it.
export function accessDecision(policy: SecurityPolicy, clearance: ClearanceTerms | null, label: Label): boolean {
  if (clearance === null) {
    return false;
  }
  const highest = classificationNamed(policy, clearance.classification);
  const required = classificationNamed(policy, label.classification);
  if (highest === null || required === null || required.hierarchy > highest.hierarchy) {
    return false;
  }
  const holds = (tagSet: string, value: string): boolean =>
    clearance.categories.some((held) => sameName(held.tagSet, tagSet) && sameName(held.name, value));
  return label.categories.every((category) => {
    switch (category.type) {
      case 'RESTRICTIVE':
        return category.values.every((value) => holds(category.tagSet, value));
      case 'PERMISSIVE':
        return category.values.some((value) => holds(category.tagSet, value));
      default:
        return true;
    }
  });
}

// The same decision as the bounds of the labels a clearance allows, for a
// label chosen step by step: a permissive value it does not hold needs one it
// holds beside it.
export function clearanceBounds(policy: SecurityPolicy, clearance: ClearanceTerms | null): LabelBounds {
  const highest = clearance === null ? null : classificationNamed(policy, clearance.classification);
  if (clearance === null || highest === null) {
    return { ...NO_BOUNDS, highest: -Infinity };
  }
  const barred = new Set<TagCategory>();
  const requirementsBeside = new Map<TagCategory, Requirement[]>();
  for (const tagSet of policy.tagSets.filter(({ type }) => type !== 'INFORMATIVE')) {
    const held = new Set(
      tagSet.categories.filter((category) => clearance.categories.some((one) => sameName(one.tagSet, tagSet.name) && sameName(one.name, category.name))),
    );
    for (const category of tagSet.categories.filter((candidate) => !held.has(candidate))) {
      if (tagSet.type === 'RESTRICTIVE' || held.size === 0) {
        barred.add(category);
      } else {
        requirementsBeside.set(category, [{ rule: 'clearance', by: null, among: held, least: 1, most: Infinity }]);
      }
    }
  }
  return { ...NO_BOUNDS, highest: highest.hierarchy, barred, requirementsBeside };
}
