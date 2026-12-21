import { requireCategory, requireClassification, requireTagSet, type Label } from './labels.ts';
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
// classification, then each tag set's values between its prefix and suffix.
export function renderMarking(policy: SecurityPolicy, label: Label, language: string): Marking {
  const classification = requireClassification(policy, label.classification);
  const parts: string[] = [];
  const policyPart = policy.policyPhrase ?? policy.name;
  if (policyPart !== '') {
    parts.push(policyPart);
  }
  if (!hasCode(classification.markings, 'suppressClassName')) {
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

// A phrase in the requested language wins, then a language-neutral phrase, then
// the name itself; phrases in other languages are never used.
function phraseFor(markings: MarkingPhrase[], name: string, language: string): string {
  if (hasCode(markings, 'noNameDisplay')) {
    return '';
  }
  const localized = markings.find(inLanguage(language));
  if (localized !== undefined && localized.phrase !== '') {
    return localized.phrase;
  }
  const neutral = markings.find((marking) => marking.language === null && marking.phrase !== '');
  return neutral?.phrase ?? name;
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
