import type { AlternativeKind } from './binding-signature.ts';
import { type Label, type LabelRequest, validateLabel } from './labels.ts';
import { atOrigination, type CategoryRequirement, type PolicyCategory, receptionsOf } from './spif/equivalences.ts';
import { categoryNamed, classificationNamed, sameName, tagSetNamed } from './spif/lookup.ts';
import type { SecurityPolicy } from './spif/model.ts';

// What the equivalences give a label under another policy: its alternative
// label there (ADatP-4774.4), or why they give none.
export type LabelAlternative = { ok: true; label: Label } | { ok: false; refusal: EquivalenceRefusal };

// Why the equivalences give a label no alternative label under the other
// policy: the values it holds that have no equivalent there, its
// classification by its name and each category as "<tag set>:<value>"; the
// categories an equivalence requires of the alternative label, one of which
// the label would have to choose; or the rules of the other policy that the
// alternative label would break.
export type EquivalenceRefusal =
  | { reason: 'no-equivalent'; values: string[] }
  | { reason: 'unmade-choice'; choices: string[] }
  | { reason: 'invalid'; errors: string[] };

// The place of a document, as its releases see it: the policy that governs
// it, and, in a mission space, the policies under which its profile says the
// mission's documents may be released; null outside missions.
export interface ReleasePlace {
  governing: SecurityPolicy;
  missionReleasePolicies: readonly SecurityPolicy[] | null;
}

// The policies a document whose labels are under `documentPolicy` may be
// released under: in a mission space, those its profile designates besides
// the governing one; outside missions, each policy loaded toward which the
// SPIF of `documentPolicy` declares equivalences. Never the policy that
// governs the place, under which readers get an alternative label of their
// own when the labels are under another (receptionAlternative), nor
// `documentPolicy` itself.
export function releaseTargets(policies: readonly SecurityPolicy[], documentPolicy: SecurityPolicy, place: ReleasePlace): SecurityPolicy[] {
  const candidates =
    place.missionReleasePolicies ??
    policies.filter((policy) => documentPolicy.equivalentPolicies.some(({ name, oid }) => sameName(name, policy.name) && oid === policy.oid));
  return candidates.filter((policy) => policy !== place.governing && policy !== documentPolicy);
}

// The labels of a document, under the policy of its originator labels: its
// document label, its base label, and its portion labels in their order.
export interface DocumentLabels {
  policy: SecurityPolicy;
  document: Label;
  base: Label;
  portions: readonly Label[];
}

// A document's alternative labels under one policy.
export interface AlternativeLabelSet {
  policy: SecurityPolicy;
  document: Label;
  base: Label;
  portions: Label[];
}

// Why a document gets no alternative labels under a policy: the equivalences
// give one of its labels none, or the policy is not one its place lets it be
// released under.
export type AlternativeRefusal = EquivalenceRefusal | { reason: 'not-a-target' };

// What a document gets under one policy, by its name: its alternative labels,
// or why it gets none.
export type AlternativeOutcome =
  | { policy: string; kind: AlternativeKind; issued: AlternativeLabelSet }
  | { policy: string; kind: AlternativeKind; refusal: AlternativeRefusal };

// The alternative labels a document gets at each save (ADR 0026): under each
// policy it is released under, among those its place lets it be, through the
// equivalences applied at origination; and under the policy that governs its
// place when its labels are under another, read as at reception. A label that
// gets no alternative label leaves the document without alternative labels
// under that policy, and says why.
export function alternativesOf(policies: readonly SecurityPolicy[], labels: DocumentLabels, place: ReleasePlace, releases: readonly string[]): AlternativeOutcome[] {
  const targets = releaseTargets(policies, labels.policy, place);
  const outcomes = releases.map((name): AlternativeOutcome => {
    const target = targets.find((policy) => sameName(policy.name, name));
    return target === undefined ? { policy: name, kind: 'release', refusal: { reason: 'not-a-target' } } : outcomeOf('release', target, releaseAlternative(labels.policy, target), labels);
  });
  if (labels.policy !== place.governing) {
    outcomes.push(outcomeOf('governing', place.governing, receptionAlternative(place.governing, labels.policy), labels));
  }
  return outcomes;
}

function outcomeOf(kind: AlternativeKind, policy: SecurityPolicy, alternativeOf: (label: Label) => LabelAlternative, labels: DocumentLabels): AlternativeOutcome {
  const document = alternativeOf(labels.document);
  const base = alternativeOf(labels.base);
  const portions = labels.portions.map(alternativeOf);
  const refusals = [document, base, ...portions].flatMap((alternative) => (alternative.ok ? [] : [alternative.refusal]));
  if (!document.ok || !base.ok || refusals.length > 0) {
    return { policy: policy.name, kind, refusal: mergedRefusal(refusals) };
  }
  return { policy: policy.name, kind, issued: { policy, document: document.label, base: base.label, portions: portions.flatMap((portion) => (portion.ok ? [portion.label] : [])) } };
}

// The refusals of a document's labels as one: the values without an
// equivalent that any of them holds, each once, unless one is refused for
// another reason.
function mergedRefusal(refusals: readonly EquivalenceRefusal[]): EquivalenceRefusal {
  const other = refusals.find(({ reason }) => reason !== 'no-equivalent');
  if (other !== undefined) {
    return other;
  }
  return { reason: 'no-equivalent', values: [...new Set(refusals.flatMap((refusal) => (refusal.reason === 'no-equivalent' ? refusal.values : [])))] };
}

// The alternative label under the policy `to` of a label of the policy
// `from`, when a document is released under `to`: through the equivalences
// that the SPIF of `from` declares toward `to` and applies at origination
// ("encrypt" or "both", ADatP-4774.1 section 3.6).
export function releaseAlternative(from: SecurityPolicy, to: SecurityPolicy): (label: Label) => LabelAlternative {
  return (label) => {
    const missing: string[] = [];
    const classification = classificationNamed(from, label.classification);
    const equivalentClassification = classification?.equivalents.find(({ policy, applied }) => sameName(policy, to.name) && atOrigination(applied)) ?? null;
    const alternativeClassification = equivalentClassification === null ? null : (to.classifications.find(({ lacv }) => lacv === equivalentClassification.lacv) ?? null);
    if (alternativeClassification === null) {
      missing.push(label.classification);
    }
    const categories: LabelRequest['categories'] = [];
    for (const { tagSet: tagSetName, values } of label.categories) {
      const tagSet = tagSetNamed(from, tagSetName);
      for (const value of values) {
        const category = tagSet === null ? null : categoryNamed(tagSet, value);
        const equivalent = category?.equivalents.find(({ policy, applied }) => sameName(policy, to.name) && atOrigination(applied)) ?? null;
        // A value discarded has no equivalent, and is left out: the tag set and
        // lacv of its equivalence are not used.
        if (equivalent?.discarded === true) {
          continue;
        }
        const targetTagSet = equivalent === null ? null : (to.tagSets.find(({ oid }) => oid === equivalent.tagSetOid) ?? null);
        const target = equivalent === null ? null : (targetTagSet?.categories.find(({ lacv }) => lacv === equivalent.lacv) ?? null);
        if (targetTagSet === null || target === null) {
          missing.push(`${tagSetName}:${value}`);
          continue;
        }
        categories.push({ tagSet: targetTagSet.name, values: [target.name] });
      }
    }
    if (equivalentClassification === null || alternativeClassification === null || missing.length > 0) {
      return { ok: false, refusal: { reason: 'no-equivalent', values: missing } };
    }
    // The categories that the equivalence and the equivalent policy require
    // of the alternative label go into it.
    const declared = from.equivalentPolicies.find(({ name }) => sameName(name, to.name));
    for (const rule of [...equivalentClassification.requiredCategories, ...(declared?.requiredCategories ?? [])]) {
      const designated = rule.groups.flatMap(({ tagSet: tagSetName, lacv }) => {
        const tagSet = tagSetNamed(to, tagSetName);
        return (tagSet?.categories ?? []).filter((category) => lacv === null || category.lacv === lacv).map((category) => ({ tagSet: tagSet?.name ?? tagSetName, value: category.name }));
      });
      const held = designated.filter(({ tagSet, value }) => categories.some((category) => sameName(category.tagSet, tagSet) && category.values.some((one) => sameName(one, value))));
      const [only] = designated;
      if (rule.operation === 'all') {
        categories.push(...designated.filter((one) => !held.includes(one)).map(({ tagSet, value }) => ({ tagSet, values: [value] })));
      } else if (held.length === 0 && designated.length === 1 && only !== undefined) {
        categories.push({ tagSet: only.tagSet, values: [only.value] });
      } else if (held.length === 0) {
        return { ok: false, refusal: { reason: 'unmade-choice', choices: designated.map(({ tagSet, value }) => `${tagSet}:${value}`) } };
      }
    }
    const validation = validateLabel(to, { classification: alternativeClassification.name, categories });
    if (!validation.valid) {
      return { ok: false, refusal: { reason: 'invalid', errors: validation.errors } };
    }
    return { ok: true, label: validation.label };
  };
}

// The alternative label under the policy `reader` of a label of the policy
// `labelPolicy`, when a file labelled under it is uploaded to a place that
// `reader` governs: as the SPIF of `reader` reads it at reception ("decrypt"
// or "both"), the reading that derives clearances (ADR 0025). A
// classification whose equivalences require categories that the label does
// not hold has no equivalent for it.
export function receptionAlternative(reader: SecurityPolicy, labelPolicy: SecurityPolicy): (label: Label) => LabelAlternative {
  const reception = receptionsOf([reader, labelPolicy]).find((candidate) => candidate.reader === reader && candidate.labelPolicy === labelPolicy) ?? null;
  return (label) => {
    const holds = ({ tagSet, category }: PolicyCategory): boolean =>
      label.categories.some((held) => sameName(held.tagSet, tagSet.name) && held.values.some((value) => sameName(value, category.name)));
    const meets = (requirements: readonly CategoryRequirement[]): boolean =>
      requirements.every(({ restrictive, permissive }) => restrictive.every(holds) && (permissive.length === 0 || permissive.some(holds)));
    const missing: string[] = [];
    const reading =
      reception === null || !meets(reception.requirements)
        ? null
        : (reception.classifications.find(({ classification, requirements }) => sameName(classification.name, label.classification) && meets(requirements)) ?? null);
    if (reading === null) {
      missing.push(label.classification);
    }
    const categories: LabelRequest['categories'] = [];
    for (const { tagSet, values } of label.categories) {
      for (const value of values) {
        const read = reception?.categories.find(({ category }) => sameName(category.tagSet.name, tagSet) && sameName(category.category.name, value));
        if (read === undefined) {
          missing.push(`${tagSet}:${value}`);
          continue;
        }
        categories.push(...read.readAs.map((own) => ({ tagSet: own.tagSet.name, values: [own.category.name] })));
      }
    }
    if (reading === null || missing.length > 0) {
      return { ok: false, refusal: { reason: 'no-equivalent', values: missing } };
    }
    const validation = validateLabel(reader, { classification: reading.readAs.name, categories });
    return validation.valid ? { ok: true, label: validation.label } : { ok: false, refusal: { reason: 'invalid', errors: validation.errors } };
  };
}
