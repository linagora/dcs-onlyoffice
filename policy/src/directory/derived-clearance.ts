import { type CategoryRequirement, type PolicyCategory, type Reception, receptionsOf } from '../spif/equivalences.ts';
import { classificationNamed, sameName } from '../spif/lookup.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import { type Clearance, type ClearanceTerms, categoryText, type HeldCategory, heldCategoryOf, type SubjectIdentifier } from './clearance.ts';
import { fieldOf } from './record.ts';

// A clearance a person holds, as a derivation reads it: under which policy,
// what it lets them read, and when.
export type HeldClearance = Pick<Clearance, 'policy' | 'classification' | 'categories' | 'validFrom' | 'validUntil'>;

// What a clearance held under one policy lets its holder read under another,
// through the equivalences that the SPIF of the policy it is held under
// applies at reception (ADR 0025), for as long as that clearance is valid.
export interface DerivedClearance extends ClearanceTerms {
  policy: string;
  // The policy of the clearance it derives from.
  derivedFrom: string;
  validFrom: Date;
  validUntil: Date;
}

// The clearances derived from those a person holds, attached to them, valid
// or not: one for each other policy their SPIFs read, unless the person holds
// one under it, which prevails.
export type ClearanceDerivation = (held: readonly HeldClearance[]) => DerivedClearance[];

// A derived clearance as the directory's API shows it: categories as the
// directory writes them, dates in ISO 8601.
export interface DerivedClearanceView {
  policy: string;
  derivedFrom: string;
  classification: string;
  categories: string[];
  validFrom: string;
  validUntil: string;
}

export function derivedView(derived: DerivedClearance): DerivedClearanceView {
  return {
    policy: derived.policy,
    derivedFrom: derived.derivedFrom,
    classification: derived.classification,
    categories: derived.categories.map(categoryText),
    validFrom: derived.validFrom.toISOString(),
    validUntil: derived.validUntil.toISOString(),
  };
}

// A clearance derived for a person, whom the directory knows by the issuer
// and subject of their identity.
export interface DerivedEntry extends DerivedClearance, SubjectIdentifier {}

export function derivedEntryView({ issuer, subject, ...derived }: DerivedEntry): SubjectIdentifier & DerivedClearanceView {
  return { issuer, subject, ...derivedView(derived) };
}

// A derived clearance as a view gives it back; one the view does not give
// whole is not one the service wrote.
export function derivedOfView(view: unknown): DerivedClearance {
  const field = (name: string): unknown => fieldOf(view, name);
  const [policy, derivedFrom, classification, validFrom, validUntil] = ['policy', 'derivedFrom', 'classification', 'validFrom', 'validUntil'].map(field);
  const categories = field('categories');
  const held = Array.isArray(categories) ? categories.map((text: unknown) => (typeof text === 'string' ? heldCategoryOf(text) : null)) : null;
  if (
    typeof policy !== 'string' ||
    typeof derivedFrom !== 'string' ||
    typeof classification !== 'string' ||
    typeof validFrom !== 'string' ||
    typeof validUntil !== 'string' ||
    held === null ||
    held.some((category) => category === null)
  ) {
    throw new Error('Unexpected derived clearance');
  }
  return {
    policy,
    derivedFrom,
    classification,
    categories: held.filter((category): category is HeldCategory => category !== null),
    validFrom: new Date(validFrom),
    validUntil: new Date(validUntil),
  };
}

// Why a person's derived clearances changed: a change of a clearance they
// hold, or the policies the service loaded at its start.
export const DERIVED_CHANGE_CAUSES = ['held-clearance', 'policies'] as const;
export type DerivedChangeCause = (typeof DERIVED_CHANGE_CAUSES)[number];

export function isDerivedChangeCause(text: string): text is DerivedChangeCause {
  return DERIVED_CHANGE_CAUSES.some((cause) => cause === text);
}

// A change of the clearances derived for a person under one policy, which
// the directory keeps until the portal has journaled it: the clearances
// before and after, and the person's e-mail address and name, as a clearance
// they hold gives them, null when they hold none any more.
export interface DerivedChange {
  id: string;
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
  policy: string;
  cause: DerivedChangeCause;
  before: DerivedClearance[];
  after: DerivedClearance[];
}

export function derivedChangeView(change: DerivedChange): Omit<DerivedChange, 'before' | 'after'> & { before: DerivedClearanceView[]; after: DerivedClearanceView[] } {
  return { ...change, before: change.before.map(derivedView), after: change.after.map(derivedView) };
}

// The policies under which a person's derived clearances differ, with those
// before and after.
export function derivedChangesBetween(before: readonly DerivedClearance[], after: readonly DerivedClearance[]): Pick<DerivedChange, 'policy' | 'before' | 'after'>[] {
  const policies = [...new Set([...before, ...after].map(({ policy }) => policy))].sort();
  return policies.flatMap((policy) => {
    const was = before.filter((derived) => derived.policy === policy);
    const is = after.filter((derived) => derived.policy === policy);
    const same = was.length === is.length && was.every((one) => is.some((other) => sameDerivedClearance(one, other)));
    return same ? [] : [{ policy, before: was, after: is }];
  });
}

function sameDerivedClearance(one: DerivedClearance, other: DerivedClearance): boolean {
  const texts = ({ categories }: DerivedClearance): string => categories.map(categoryText).sort().join('\n');
  return (
    one.policy === other.policy &&
    one.derivedFrom === other.derivedFrom &&
    one.classification === other.classification &&
    texts(one) === texts(other) &&
    one.validFrom.getTime() === other.validFrom.getTime() &&
    one.validUntil.getTime() === other.validUntil.getTime()
  );
}

// The clearance that those derived under a policy give together, null for
// none: the highest of their classifications, and all their categories, as
// OpenTDF entitles a person to every value of each.
export function unionOf(policy: SecurityPolicy, derived: readonly DerivedClearance[]): ClearanceTerms | null {
  const ranked = derived.flatMap((one) => {
    const classification = classificationNamed(policy, one.classification);
    return classification === null ? [] : [{ one, hierarchy: classification.hierarchy }];
  });
  const highest = ranked.reduce<(typeof ranked)[number] | null>((best, candidate) => (best === null || candidate.hierarchy > best.hierarchy ? candidate : best), null);
  if (highest === null) {
    return null;
  }
  const categories = derived.flatMap(({ categories: held }) => held);
  return {
    classification: highest.one.classification,
    categories: categories.filter((category, index) => categories.findIndex((other) => categoryText(other) === categoryText(category)) === index),
  };
}

export function clearanceDerivation(policies: SecurityPolicy[]): ClearanceDerivation {
  const receptions = receptionsOf(policies);
  return (held) =>
    held.flatMap((clearance) =>
      receptions
        .filter(({ reader, labelPolicy }) => sameName(reader.name, clearance.policy) && !held.some((other) => sameName(other.policy, labelPolicy.name)))
        .flatMap((reception) => {
          const terms = derivedTerms(reception, clearance);
          return terms === null
            ? []
            : [{ policy: reception.labelPolicy.name, derivedFrom: reception.reader.name, ...terms, validFrom: clearance.validFrom, validUntil: clearance.validUntil }];
        }),
    );
}

// The highest classification of the other policy read at reception as one at
// or below the held one, whose equivalences' requirements the categories
// derived meet, with those categories: each read as categories the clearance
// holds, all of them restrictive or one of them permissive. Null when no
// classification is derived, or when the categories derived do not meet the
// requirements of the equivalent policy itself. No mission's context value is
// derived: missions come from the clearances a person holds alone.
function derivedTerms(reception: Reception, clearance: HeldClearance): ClearanceTerms | null {
  const highest = classificationNamed(reception.reader, clearance.classification);
  if (highest === null) {
    return null;
  }
  const held = ({ tagSet, category }: PolicyCategory): boolean =>
    clearance.categories.some((one) => sameName(one.tagSet, tagSet.name) && sameName(one.name, category.name));
  const categories = reception.categories
    .filter(({ category, readAs }) => !isMissionValue(reception.labelPolicy, category) && readsAsHeld(readAs, held))
    .map(({ category }) => category);
  const derived = (wanted: PolicyCategory): boolean => categories.some(({ category }) => category === wanted.category);
  const meets = (requirements: CategoryRequirement[]): boolean =>
    requirements.every(({ restrictive, permissive }) => restrictive.every(derived) && (permissive.length === 0 || permissive.some(derived)));
  if (!meets(reception.requirements)) {
    return null;
  }
  const classification = reception.classifications.filter(({ readAs, requirements }) => readAs.hierarchy <= highest.hierarchy && meets(requirements)).at(-1);
  return classification === undefined
    ? null
    : { classification: classification.classification.name, categories: categories.map(({ tagSet, category }) => ({ tagSet: tagSet.name, name: category.name })) };
}

// A mission's context value is a value of the tag set of its policy's
// national context other than the national context itself (ADR 0022).
function isMissionValue(policy: SecurityPolicy, { tagSet, category }: PolicyCategory): boolean {
  const { nationalContext } = policy;
  return nationalContext !== null && sameName(tagSet.name, nationalContext.tagSet) && !sameName(category.name, nationalContext.category);
}

function readsAsHeld(readAs: PolicyCategory[], held: (category: PolicyCategory) => boolean): boolean {
  switch (readAs[0]?.tagSet.type) {
    case 'RESTRICTIVE':
      return readAs.every(held);
    case 'PERMISSIVE':
      return readAs.some(held);
    default:
      return false;
  }
}
