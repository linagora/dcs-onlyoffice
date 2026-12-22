import { isChoosable } from './labels.ts';
import { sameName, tagSetNamed } from './spif/lookup.ts';
import type { CategoryGroup, CategoryTagSet, RequiredCategoryRule, SecurityClassification, SecurityPolicy, TagCategory } from './spif/model.ts';

// The rules of a security policy as sets of categories, which tell whether
// some choices can still become a valid label without listing every label,
// whatever the number of categories (ADR 0023). They read the same rules as
// validateLabel, which has the last word on a label.

// Why a label must hold one of some categories: its classification or a
// category it holds requires it, the label it replaces holds it and may not
// be lowered, the mission of the document's space has it, or the caller's
// clearance holds it; or how many values of a tag set every label holds, at
// least.
export type RequirementRule = 'required' | 'kept' | 'mission' | 'clearance' | 'at-least';

interface RequirementOf<Rule extends RequirementRule, By> {
  rule: Rule;
  // What requires them, for a rule of the policy.
  by: By;
  among: ReadonlySet<TagCategory>;
  least: number;
  most: number;
}

// How many of some categories a label must hold, and why.
export type Requirement =
  | RequirementOf<Exclude<RequirementRule, 'at-least'>, SecurityClassification | TagCategory | null>
  | RequirementOf<'at-least', CategoryTagSet>;

// What bounds the labels a person may give, beyond the rules of the policy:
// the hierarchy of their classification, the categories they never hold, and
// those they must hold, always or beside a category.
export interface LabelBounds {
  lowest: number;
  highest: number;
  barred: ReadonlySet<TagCategory>;
  requirements: readonly Requirement[];
  requirementsBeside: ReadonlyMap<TagCategory, readonly Requirement[]>;
}

export const NO_BOUNDS: LabelBounds = { lowest: -Infinity, highest: Infinity, barred: new Set(), requirements: [], requirementsBeside: new Map() };

// The bounds that hold when all of those given do.
export function allBounds(bounds: readonly LabelBounds[]): LabelBounds {
  const beside = new Map<TagCategory, readonly Requirement[]>();
  for (const [category, requirements] of bounds.flatMap((bound) => [...bound.requirementsBeside])) {
    beside.set(category, [...(beside.get(category) ?? []), ...requirements]);
  }
  return {
    lowest: Math.max(NO_BOUNDS.lowest, ...bounds.map((bound) => bound.lowest)),
    highest: Math.min(NO_BOUNDS.highest, ...bounds.map((bound) => bound.highest)),
    barred: new Set(bounds.flatMap((bound) => [...bound.barred])),
    requirements: bounds.flatMap((bound) => bound.requirements),
    requirementsBeside: beside,
  };
}

// A classification and the categories chosen beside it.
export interface LabelParts {
  classification: SecurityClassification;
  categories: ReadonlySet<TagCategory>;
}

const readRules = new WeakMap<SecurityPolicy, LabelRules>();

// The rules of a policy, read once.
export function labelRulesOf(policy: SecurityPolicy): LabelRules {
  const rules = readRules.get(policy) ?? new LabelRules(policy);
  readRules.set(policy, rules);
  return rules;
}

export class LabelRules {
  // The categories a label may choose, in the SPIF's order: neither the
  // obsolete ones, nor the rollup indicator, which only a document label
  // holds.
  readonly categories: readonly TagCategory[];
  // The classifications a label may choose, from the lowest up.
  readonly classifications: readonly SecurityClassification[];
  readonly #tagSets: ReadonlyMap<TagCategory, CategoryTagSet>;
  readonly #choosable: ReadonlySet<TagCategory>;
  readonly #excludedAt: ReadonlyMap<TagCategory, ReadonlySet<SecurityClassification>>;
  readonly #excludedBeside: ReadonlyMap<TagCategory, ReadonlySet<TagCategory>>;
  readonly #requirements: ReadonlyMap<SecurityClassification | TagCategory, readonly Requirement[]>;
  // The minimums of the tag sets, which bear on every label.
  readonly #minimums: readonly Requirement[];

  constructor(policy: SecurityPolicy) {
    const all = policy.tagSets.flatMap((tagSet) => tagSet.categories);
    this.categories = policy.tagSets.flatMap((tagSet) => tagSet.categories.filter((category) => isChoosable(policy, tagSet, category)));
    this.classifications = policy.classifications.filter((classification) => !classification.obsolete).sort((left, right) => left.hierarchy - right.hierarchy);
    this.#choosable = new Set(this.categories);
    this.#tagSets = new Map(policy.tagSets.flatMap((tagSet) => tagSet.categories.map((category) => [category, tagSet] as const)));
    this.#excludedAt = new Map(all.map((category) => [category, new Set(policy.classifications.filter((classification) => !allowedAt(category, classification)))]));
    this.#excludedBeside = new Map(
      all.map((category) => [category, new Set(category.excludedCategories.flatMap((group) => membersOf(policy, group)).filter((other) => other !== category))]),
    );
    this.#requirements = new Map(
      [...policy.classifications, ...all].map((owner) => [owner, owner.requiredCategories.flatMap((rule) => requirementsOf(policy, rule, owner))]),
    );
    this.#minimums = policy.tagSets
      .filter(({ minSelection }) => minSelection > 0)
      .map((tagSet): Requirement => ({ rule: 'at-least', by: tagSet, among: new Set(tagSet.categories.filter((category) => this.#choosable.has(category))), least: tagSet.minSelection, most: Infinity }));
  }

  tagSetOf(category: TagCategory): CategoryTagSet {
    const tagSet = this.#tagSets.get(category);
    if (tagSet === undefined) {
      throw new Error(`${category.name} is not a category of the policy`);
    }
    return tagSet;
  }

  // The categories of a valid label within the bounds that holds those given
  // at that classification; null when none does.
  completion({ classification, categories }: LabelParts, bounds: LabelBounds): ReadonlySet<TagCategory> | null {
    if (classification.obsolete || classification.hierarchy < bounds.lowest || classification.hierarchy > bounds.highest) {
      return null;
    }
    return this.#complete(classification, categories, bounds.barred, bounds, Infinity);
  }

  // The first label within the bounds in the order of the labels' list: the
  // lowest classification, then the fewest categories, then the SPIF's order.
  leastRestrictive(bounds: LabelBounds): LabelParts | null {
    for (const classification of this.classifications) {
      const found = this.completion({ classification, categories: new Set() }, bounds);
      if (found !== null) {
        return { classification, categories: this.#firstOfFewest(classification, bounds, found.size) };
      }
    }
    return null;
  }

  // The requirements that bear on a label with those parts.
  requirementsOn({ classification, categories }: LabelParts, bounds: LabelBounds): Requirement[] {
    return [
      ...bounds.requirements,
      ...(this.#requirements.get(classification) ?? []),
      ...this.#minimums,
      ...[...categories].flatMap((category) => [...(this.#requirements.get(category) ?? []), ...(bounds.requirementsBeside.get(category) ?? [])]),
    ];
  }

  // A valid label holds a category of each requirement that bears on it: the
  // search adds one for the requirement that leaves the fewest to try, until
  // none is left, and sets aside those that led nowhere. The label has
  // `atMost` categories.
  #complete(
    classification: SecurityClassification,
    categories: ReadonlySet<TagCategory>,
    barred: ReadonlySet<TagCategory>,
    bounds: LabelBounds,
    atMost: number,
  ): ReadonlySet<TagCategory> | null {
    if (categories.size > atMost || !this.#fitTogether(classification, categories, barred)) {
      return null;
    }
    let fewest: TagCategory[] | null = null;
    for (const { among, least, most } of this.requirementsOn({ classification, categories }, bounds)) {
      const held = heldAmong(among, categories);
      if (held > most) {
        return null;
      }
      if (held < least) {
        const candidates = [...among].filter((category) => !categories.has(category) && this.#fits(category, classification, categories, barred));
        fewest = fewest === null || candidates.length < fewest.length ? candidates : fewest;
      }
    }
    if (fewest === null) {
      return categories;
    }
    const setAside = new Set(barred);
    for (const candidate of fewest) {
      const found = this.#complete(classification, new Set([...categories, candidate]), setAside, bounds, atMost);
      if (found !== null) {
        return found;
      }
      setAside.add(candidate);
    }
    return null;
  }

  #fitTogether(classification: SecurityClassification, categories: ReadonlySet<TagCategory>, barred: ReadonlySet<TagCategory>): boolean {
    const counts = new Map<CategoryTagSet, number>();
    for (const category of categories) {
      if (!this.#fits(category, classification, categories, barred)) {
        return false;
      }
      const tagSet = this.tagSetOf(category);
      const count = (counts.get(tagSet) ?? 0) + 1;
      if (count > mostOf(tagSet)) {
        return false;
      }
      counts.set(tagSet, count);
    }
    return true;
  }

  // Whether a category may be chosen there, and excludes none of the others.
  #fits(category: TagCategory, classification: SecurityClassification, categories: ReadonlySet<TagCategory>, barred: ReadonlySet<TagCategory>): boolean {
    const excluded = this.#excludedBeside.get(category) ?? new Set();
    return (
      this.#choosable.has(category) &&
      !barred.has(category) &&
      this.#excludedAt.get(category)?.has(classification) !== true &&
      ![...categories].some((other) => excluded.has(other))
    );
  }

  #firstOfFewest(classification: SecurityClassification, bounds: LabelBounds, enough: number): ReadonlySet<TagCategory> {
    const within = (categories: ReadonlySet<TagCategory>, barred: ReadonlySet<TagCategory>, size: number): boolean =>
      this.#complete(classification, categories, barred, bounds, size) !== null;
    let size = 0;
    while (size < enough && !within(new Set(), bounds.barred, size)) {
      size += 1;
    }
    let chosen: ReadonlySet<TagCategory> = new Set();
    const passed = new Set(bounds.barred);
    for (const category of this.categories) {
      const extended = new Set([...chosen, category]);
      if (chosen.size < size && within(extended, passed, size)) {
        chosen = extended;
      } else {
        passed.add(category);
      }
    }
    return chosen;
  }
}

// How many of some categories those given hold.
export function heldAmong(among: ReadonlySet<TagCategory>, categories: ReadonlySet<TagCategory>): number {
  return [...among].filter((category) => categories.has(category)).length;
}

// How many values of a tag set a label holds at most.
export function mostOf(tagSet: CategoryTagSet): number {
  return Math.min(tagSet.singleSelection ? 1 : Infinity, tagSet.maxSelection ?? Infinity);
}

function allowedAt(category: TagCategory, classification: SecurityClassification): boolean {
  return (
    !category.excludedClasses.some((name) => sameName(name, classification.name)) &&
    (category.requiredClass === null || sameName(category.requiredClass, classification.name))
  );
}

// What a rule requires beside its owner, which does not count for itself.
function requirementsOf(policy: SecurityPolicy, rule: RequiredCategoryRule, owner: SecurityClassification | TagCategory): Requirement[] {
  const requirement = (groups: readonly CategoryGroup[]): Requirement => ({
    rule: 'required',
    by: owner,
    among: new Set(groups.flatMap((group) => membersOf(policy, group)).filter((member) => member !== owner)),
    least: 1,
    most: rule.operation === 'onlyOne' ? 1 : Infinity,
  });
  return rule.operation === 'all' ? rule.groups.map((group) => requirement([group])) : [requirement(rule.groups)];
}

function membersOf(policy: SecurityPolicy, group: CategoryGroup): TagCategory[] {
  const categories = tagSetNamed(policy, group.tagSet)?.categories ?? [];
  return categories.filter((category) => group.lacv === null || category.lacv === group.lacv);
}
