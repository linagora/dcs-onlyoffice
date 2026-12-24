import { requireCategory, requireClassification, requireTagSet, type Label, valuesIn } from './labels.ts';
import type {
  CategoryTagSet,
  MarkingPhrase,
  MarkingQualifier,
  QualifierCode,
  SecurityClassification,
  SecurityPolicy,
  TagCategory,
} from './spif/model.ts';

export interface Marking {
  text: string;
  color: string | null;
}

// Same composition as spiffing: policy (or its replacement phrase), then the
// classification, unless the label leaves it out, then each tag set's values
// between its prefix and suffix.
export function renderMarking(policy: SecurityPolicy, label: Label, language: string): Marking {
  const classification = requireClassification(policy, label.classification);
  const held = heldCategories(policy, label);
  const parts: string[] = [];
  const policyPart = replacementPhrase(policy, classification, held, language) ?? policy.name;
  if (policyPart !== '') {
    parts.push(policyPart);
  }
  if (!leavesClassificationOut(classification, held, language)) {
    parts.push(phraseFor(classification.markings, classification.name, language));
  }
  for (const labelCategory of label.categories) {
    const tagSet = requireTagSet(policy, labelCategory.tagSet);
    const values = labelCategory.values.map((value) => shownPhrase(requireCategory(tagSet, value), language)).filter((phrase) => phrase !== '');
    if (values.length > 0) {
      const prefix = qualifierFor(tagSet.qualifiers, 'prefix', language) ?? '';
      const separator = qualifierFor(tagSet.qualifiers, 'separator', language) ?? '/';
      const suffix = qualifierFor(tagSet.qualifiers, 'suffix', language) ?? '';
      parts.push(`${prefix}${values.join(separator)}${suffix}`);
    }
  }
  return { text: parts.join(qualifierFor(policy.qualifiers, 'separator', language) ?? ' '), color: classification.color };
}

// How a marking words a classification, for a choice offered to an
// administrator: its name stands in for a phrase the marking leaves out, so
// that no choice is blank.
export function classificationMarkingText(classification: SecurityClassification, language: string): string {
  return phraseFor(classification.markings, classification.name, language) || classification.name;
}

// How a marking that holds one category alone words it, between its tag set's
// prefix and suffix, for a choice offered to an administrator; the tag set and
// category names stand in for a phrase the marking leaves out.
export function categoryMarkingText(tagSet: CategoryTagSet, category: TagCategory, language: string): string {
  const phrase = shownPhrase(category, language);
  if (phrase === '') {
    return `${tagSet.name}: ${category.name}`;
  }
  const prefix = qualifierFor(tagSet.qualifiers, 'prefix', language) ?? '';
  const suffix = qualifierFor(tagSet.qualifiers, 'suffix', language) ?? '';
  return `${prefix}${phrase}${suffix}`;
}

// How a marking words a category, without its tag set's prefix and suffix, for
// a choice offered under the tag set's name; the category's name stands in for
// a phrase the marking leaves out.
export function categoryPhrase(category: TagCategory, language: string): string {
  return shownPhrase(category, language) || category.name;
}

// What a marking shows of a category, empty when it shows nothing of it.
function shownPhrase(category: TagCategory, language: string): string {
  return hasCode(category.markings, 'noMarkingDisplay') ? '' : phraseFor(category.markings, category.name, language);
}

// The categories that a label holds, in the SPIF's order.
function heldCategories(policy: SecurityPolicy, label: Label): TagCategory[] {
  return policy.tagSets.flatMap((tagSet) => {
    const values = valuesIn(label, tagSet.name).map((value) => requireCategory(tagSet, value));
    return tagSet.categories.filter((category) => values.includes(category));
  });
}

// Whether a marking leaves the classification out: the classification's own
// marking data say so, in any language, or those of one of the label's
// categories do for the requested language, the only ones spiffing reads.
function leavesClassificationOut(classification: SecurityClassification, held: readonly TagCategory[], language: string): boolean {
  return hasCode(classification.markings, 'suppressClassName') || held.some(({ markings }) => hasCode(markingsFor(markings, language), 'suppressClassName'));
}

// An element's marking data for the requested language: those in that
// language, else those without one, never those in another.
function markingsFor(markings: MarkingPhrase[], language: string): MarkingPhrase[] {
  const localized = markings.filter(inLanguage(language));
  return localized.length > 0 ? localized : markings.filter((marking) => marking.language === null);
}

// The phrase that replaces the policy's name in the marking of a label: the
// classification's, else that of the first category that the label holds, in
// the SPIF's order, and that carries one, else the SPIF's own, which spiffing
// puts first; null when none does.
function replacementPhrase(policy: SecurityPolicy, classification: SecurityClassification, held: readonly TagCategory[], language: string): string | null {
  for (const { markings, name } of [classification, ...held]) {
    const phrase = replacementFor(markings, name, language);
    if (phrase !== null) {
      return phrase;
    }
  }
  return replacementFor(policy.markings, policy.name, language);
}

// The replacement phrase in the requested language, else the one without a
// language, never one in another language; null when there is none. An empty
// phrase removes the policy's name, an absent one stands for the element's.
function replacementFor(markings: MarkingPhrase[], name: string, language: string): string | null {
  const replacements = markings.filter(replacesPolicy);
  const chosen = replacements.find(inLanguage(language)) ?? replacements.find((marking) => marking.language === null);
  return chosen === undefined ? null : (chosen.phrase ?? name);
}

// A phrase in the requested language wins, then a language-neutral phrase, then
// the name itself; phrases in other languages are never used, nor those that
// replace the policy's name, which are no phrase of the element's own.
function phraseFor(markings: MarkingPhrase[], name: string, language: string): string {
  if (hasCode(markings, 'noNameDisplay')) {
    return '';
  }
  const own = markings.filter((marking) => !replacesPolicy(marking));
  const localized = own.find(inLanguage(language))?.phrase ?? '';
  if (localized !== '') {
    return localized;
  }
  const neutral = own.find((marking) => marking.language === null && (marking.phrase ?? '') !== '');
  return neutral?.phrase ?? name;
}

function replacesPolicy(marking: MarkingPhrase): boolean {
  return marking.codes.includes('replacePolicy');
}

// A qualifier in the requested language wins, then a language-neutral one,
// then the first one given: unlike a phrase, a qualifier has no name to fall
// back on, and a marking that drops its prefix says something else. An empty
// qualifier in a language is kept, so that language can do without one.
function qualifierFor(qualifiers: MarkingQualifier[], code: QualifierCode, language: string): string | null {
  const candidates = qualifiers.filter((qualifier) => qualifier.code === code);
  const chosen =
    candidates.find(inLanguage(language)) ?? candidates.find((qualifier) => qualifier.language === null) ?? candidates[0];
  return chosen?.text ?? null;
}

function inLanguage(language: string): (item: { language: string | null }) => boolean {
  return (item) => item.language?.toLowerCase() === language.toLowerCase();
}

function hasCode(markings: MarkingPhrase[], code: string): boolean {
  return markings.some((marking) => marking.codes.includes(code));
}
