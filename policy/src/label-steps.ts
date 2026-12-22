import { heldAmong, type LabelBounds, type LabelParts, type LabelRules, mostOf, type Requirement, type RequirementRule } from './label-rules.ts';
import { type Label, type LabelRequest, requireCategory, requireClassification, requireTagSet, validateLabel } from './labels.ts';
import { categoryPhrase, classificationMarkingText } from './marking.ts';
import { sameName } from './spif/lookup.ts';
import type { CategoryTagSet, SecurityClassification, SecurityPolicy, TagCategory } from './spif/model.ts';

// A label chosen step by step (ADR 0023): given the choices so far, what may
// still be chosen, and the label they form. What the policy forbids beside
// the choices is shown with the rule it breaks; what the person may never
// give there is left out.

// Why a choice is not possible, in the words of markings: an obsolete value;
// one that only the current label holds, as it is; one that its policy does
// not allow at a classification, or allows at another only; one that cannot
// go with others; one more than its tag set takes; or one that forms no label
// with the others, for no single reason.
export type Refusal =
  | { rule: 'obsolete' | 'as-it-is' | 'no-label' }
  | { rule: 'not-at' | 'only-at'; classification: string }
  | { rule: 'not-with'; values: string[] }
  | { rule: 'at-most'; count: number };

// Why a label must hold a value, and the marking of the choice that asks for
// it when one does; or the tag set whose minimum asks for it, and how many of
// its values the label holds at least.
export type Reason = { rule: Exclude<RequirementRule, 'at-least'> | 'as-it-is'; by: string | null } | { rule: 'at-least'; by: string; count: number };

export interface ClassificationChoice {
  name: string;
  marking: string;
  refusal: Refusal | null;
}

export interface CategoryChoice {
  name: string;
  marking: string;
  chosen: boolean;
  // Why the person may not leave out a chosen one, null when they may.
  fixed: Reason | null;
  refusal: Refusal | null;
}

export interface TagSetChoice {
  name: string;
  // Whether choosing one of its values replaces the one chosen, and whether
  // the label may do without any.
  single: boolean;
  mayBeEmpty: boolean;
  categories: CategoryChoice[];
}

export interface NamedChoices {
  classification: string | null;
  categories: LabelRequest['categories'];
}

export interface LabelStep {
  // The person's choices that still hold, to send with the next one: the
  // values that the label must hold because of them are not among them.
  choices: NamedChoices;
  // The markings of those that no longer do.
  dropped: string[];
  // From the lowest up.
  classifications: ClassificationChoice[];
  // None before a classification is chosen.
  tagSets: TagSetChoice[];
  // What the label still has to hold: one of these values, or, for a tag
  // set's minimum, as many of them as its reason counts, those it holds
  // included; all of that tag set when it is not null.
  missing: (Reason & { tagSet: string | null; values: string[] })[];
  // The label that the choices form, null while they form none.
  label: Label | null;
}

// The labels a person may give somewhere in a document.
export interface LabelOffer {
  rules: LabelRules;
  bounds: LabelBounds;
  // The label in force, which may stay as it is even out of bounds.
  asItIs: LabelParts | null;
  // The rules on whole labels, which have the last word on the label formed.
  allows: (label: Label) => boolean;
}

export interface ChosenParts {
  classification: SecurityClassification | null;
  categories: ReadonlySet<TagCategory>;
}

const NONE: ReadonlySet<TagCategory> = new Set();

export function labelStep(policy: SecurityPolicy, offer: LabelOffer, asked: ChosenParts, language: string): LabelStep {
  const { rules, bounds } = offer;
  // Without what the label must hold in any case, to tell what a value alone
  // allows from what it may not go with.
  const unbound: LabelBounds = { ...bounds, requirements: bounds.requirements.map((requirement) => ({ ...requirement, least: 0 })) };
  const phraseOf = (category: TagCategory): string => categoryPhrase(category, language);
  const phrasesOf = (categories: Iterable<TagCategory>): string[] => inPolicyOrder(policy, new Set(categories)).map(phraseOf);

  // The categories of a label on offer that holds the parts given, and none
  // of those left out.
  const completion = (parts: LabelParts, within: LabelBounds = bounds, leftOut: ReadonlySet<TagCategory> = NONE): ReadonlySet<TagCategory> | null =>
    rules.completion(parts, leftOut.size === 0 ? within : { ...within, barred: union(within.barred, leftOut) }) ?? asItIsWith(offer.asItIs, parts, leftOut);

  // What the label must hold in any case that those parts cannot go with.
  const clashingWithBounds = (parts: LabelParts): TagCategory[] =>
    bounds.requirements
      .filter((requirement) => completion(parts, { ...unbound, requirements: [...unbound.requirements, requirement] }) === null)
      .flatMap(({ among }) => [...among]);

  const notWith = (categories: readonly TagCategory[]): Refusal => (categories.length === 0 ? { rule: 'no-label' } : { rule: 'not-with', values: phrasesOf(categories) });

  // A classification on offer or refused, null when the person may never give
  // it there.
  const classificationChoice = (classification: SecurityClassification): ClassificationChoice | null => {
    const choice = (refusal: Refusal | null): ClassificationChoice => ({ name: classification.name, marking: classificationMarkingText(classification, language), refusal });
    if (classification.hierarchy < bounds.lowest || classification.hierarchy > bounds.highest) {
      return null;
    }
    if (classification.obsolete) {
      return choice({ rule: 'obsolete' });
    }
    const parts = { classification, categories: NONE };
    if (completion(parts) !== null) {
      return choice(null);
    }
    return completion(parts, unbound) === null ? null : choice(notWith(clashingWithBounds(parts)));
  };
  const classifications = [...policy.classifications]
    .sort((left, right) => left.hierarchy - right.hierarchy)
    .map(classificationChoice)
    .filter((choice) => choice !== null);

  const { classification } = asked;
  if (classification === null || completion({ classification, categories: NONE }) === null) {
    const gone = classification === null ? [] : [classificationMarkingText(classification, language)];
    return { choices: { classification: null, categories: [] }, dropped: [...gone, ...phrasesOf(asked.categories)], classifications, tagSets: [], missing: [], label: null };
  }

  const holding = (categories: ReadonlySet<TagCategory>): LabelParts => ({ classification, categories });
  let picked = NONE;
  const dropped: TagCategory[] = [];
  for (const category of inPolicyOrder(policy, asked.categories)) {
    const extended = union(picked, new Set([category]));
    if (completion(holding(extended)) === null) {
      dropped.push(category);
    } else {
      picked = extended;
    }
  }
  // A category that every label on offer with the other choices holds is
  // chosen, and stays: one completion holds them all.
  const fixed = new Set([...(completion(holding(picked)) ?? NONE)].filter((category) => completion(holding(without(picked, category)), bounds, new Set([category])) === null));
  const chosen = union(picked, fixed);

  const reasonOf = (requirement: Requirement): Reason => {
    if (requirement.rule === 'at-least') {
      return { rule: requirement.rule, by: requirement.by.name, count: requirement.least };
    }
    const { rule, by } = requirement;
    return { rule, by: by === null ? null : 'hierarchy' in by ? classificationMarkingText(by, language) : phraseOf(by) };
  };
  const reasonToHold = (category: TagCategory): Reason => {
    const [kept] = [...chosen].filter((one) => bounds.barred.has(one));
    if (kept !== undefined) {
      return { rule: 'as-it-is', by: phraseOf(kept) };
    }
    const others = without(chosen, category);
    const requirement = rules.requirementsOn(holding(others), bounds).find(({ among, least }) => among.has(category) && heldAmong(among, others) < least);
    return requirement === undefined ? { rule: 'required', by: null } : reasonOf(requirement);
  };

  // Why a category forms no label with the others.
  const refusalOf = (category: TagCategory, others: ReadonlySet<TagCategory>): Refusal => {
    if (category.obsolete) {
      return { rule: 'obsolete' };
    }
    if (bounds.barred.has(category)) {
      return { rule: 'as-it-is' };
    }
    const heldAsTheyAre = [...others].filter((one) => bounds.barred.has(one));
    if (heldAsTheyAre.length > 0) {
      return notWith(heldAsTheyAre);
    }
    const alone = holding(new Set([category]));
    if (completion(alone, unbound) === null) {
      return category.requiredClass !== null && !sameName(category.requiredClass, classification.name)
        ? { rule: 'only-at', classification: classificationMarkingText(requireClassification(policy, category.requiredClass), language) }
        : { rule: 'not-at', classification: classificationMarkingText(classification, language) };
    }
    const clashing = [...[...others].filter((other) => completion(holding(new Set([category, other])), unbound) === null), ...clashingWithBounds(alone)];
    const tagSet = rules.tagSetOf(category);
    const most = mostOf(tagSet);
    return clashing.length === 0 && tagSet.categories.filter((one) => others.has(one)).length >= most ? { rule: 'at-most', count: most } : notWith(clashing);
  };

  const mayEverHold = (category: TagCategory): boolean =>
    category.obsolete
      ? !bounds.barred.has(category)
      : rules.classifications.some((candidate) => completion({ classification: candidate, categories: new Set([category]) }, unbound) !== null);

  const tagSetChoice = (tagSet: CategoryTagSet): TagSetChoice => {
    const shown = tagSet.categories.filter(mayEverHold);
    const single = shown.length > 1 && (mostOf(tagSet) === 1 || rules.requirementsOn(holding(NONE), bounds).some(({ most, among }) => most === 1 && shown.every((category) => category.obsolete || among.has(category))));
    const ofTagSet = new Set(tagSet.categories);
    const elsewhere = (categories: ReadonlySet<TagCategory>): ReadonlySet<TagCategory> => new Set([...categories].filter((category) => !ofTagSet.has(category)));
    return {
      name: tagSet.name,
      single,
      mayBeEmpty: completion(holding(elsewhere(picked)), bounds, ofTagSet) !== null,
      categories: shown.map((category) => {
        const isChosen = chosen.has(category);
        const isPossible = isChosen || completion(holding(union(single ? elsewhere(picked) : picked, new Set([category])))) !== null;
        return {
          name: category.name,
          marking: phraseOf(category),
          chosen: isChosen,
          fixed: fixed.has(category) ? reasonToHold(category) : null,
          refusal: isPossible ? null : refusalOf(category, single ? elsewhere(chosen) : chosen),
        };
      }),
    };
  };

  const missing = rules
    .requirementsOn(holding(chosen), bounds)
    .filter(({ among, least }) => heldAmong(among, chosen) < least)
    .map((requirement) => {
      const possible = [...requirement.among].filter((category) => chosen.has(category) || completion(holding(union(chosen, new Set([category])))) !== null);
      const tagSets = new Set(possible.map((category) => rules.tagSetOf(category).name));
      const [tagSet = null] = tagSets;
      return { ...reasonOf(requirement), tagSet: tagSets.size === 1 ? tagSet : null, values: phrasesOf(possible) };
    });

  const validation = validateLabel(policy, { classification: classification.name, categories: byTagSet(policy, chosen) });
  return {
    choices: { classification: classification.name, categories: byTagSet(policy, picked) },
    dropped: phrasesOf(dropped),
    classifications,
    tagSets: policy.tagSets.map(tagSetChoice).filter(({ categories }) => categories.length > 0),
    missing: missing.filter((one, index) => missing.findIndex((other) => JSON.stringify(other) === JSON.stringify(one)) === index),
    label: validation.valid && offer.allows(validation.label) ? validation.label : null,
  };
}

// The classification and the categories of a valid label.
export function partsOf(policy: SecurityPolicy, label: Label): LabelParts {
  return {
    classification: requireClassification(policy, label.classification),
    categories: new Set(
      label.categories.flatMap(({ tagSet, values }) => {
        const found = requireTagSet(policy, tagSet);
        return values.map((value) => requireCategory(found, value));
      }),
    ),
  };
}

// The label in force, when it holds the parts given and none of those left
// out.
function asItIsWith(asItIs: LabelParts | null, { classification, categories }: LabelParts, leftOut: ReadonlySet<TagCategory>): ReadonlySet<TagCategory> | null {
  const holds =
    asItIs !== null &&
    asItIs.classification === classification &&
    [...categories].every((category) => asItIs.categories.has(category)) &&
    ![...leftOut].some((category) => asItIs.categories.has(category));
  return holds ? asItIs.categories : null;
}

function byTagSet(policy: SecurityPolicy, categories: ReadonlySet<TagCategory>): LabelRequest['categories'] {
  return policy.tagSets
    .map((tagSet) => ({ tagSet: tagSet.name, values: tagSet.categories.filter((category) => categories.has(category)).map((category) => category.name) }))
    .filter(({ values }) => values.length > 0);
}

function inPolicyOrder(policy: SecurityPolicy, categories: ReadonlySet<TagCategory>): TagCategory[] {
  return policy.tagSets.flatMap((tagSet) => tagSet.categories).filter((category) => categories.has(category));
}

function union(left: ReadonlySet<TagCategory>, right: ReadonlySet<TagCategory>): ReadonlySet<TagCategory> {
  return new Set([...left, ...right]);
}

function without(categories: ReadonlySet<TagCategory>, removed: TagCategory): ReadonlySet<TagCategory> {
  return new Set([...categories].filter((category) => category !== removed));
}
