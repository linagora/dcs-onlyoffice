import { sameName, tagSetNamed } from './lookup.ts';
import type {
  CategoryTagSet,
  EquivalenceApplied,
  EquivalentPolicy,
  RequiredCategoryRule,
  SecurityClassification,
  SecurityPolicy,
  TagCategory,
} from './model.ts';
import { SpifError } from './spif-error.ts';

// A category of a policy, with its tag set.
export interface PolicyCategory {
  tagSet: CategoryTagSet;
  category: TagCategory;
}

// The categories a label must hold for an equivalence to read it, as a
// clearance meets them: each restrictive one, and one of the permissive ones.
// Informative categories restrict no reader.
export interface CategoryRequirement {
  restrictive: PolicyCategory[];
  permissive: PolicyCategory[];
}

// A classification of the other policy that a SPIF reads at reception, as the
// highest of its own classifications equivalent to it there, with what the
// equivalences that read it require of the label.
export interface ClassificationReading {
  classification: SecurityClassification;
  readAs: SecurityClassification;
  requirements: CategoryRequirement[];
}

// A category of the other policy that a SPIF reads at reception, as those of
// its own equivalent to it there, all of the same type.
export interface CategoryReading {
  category: PolicyCategory;
  readAs: PolicyCategory[];
}

// How a policy's SPIF, the reader, reads, when deciding for one of its
// people, the labels of another policy loaded beside it: the equivalences
// applied at reception ("decrypt" or "both", ADatP-4774.1 section 3.6).
// Classifications go from the lowest, categories in the other policy's order.
export interface Reception {
  reader: SecurityPolicy;
  labelPolicy: SecurityPolicy;
  requirements: CategoryRequirement[];
  classifications: ClassificationReading[];
  categories: CategoryReading[];
}

// Refuses, as a SPIF that does not load, the equivalences toward a policy
// loaded that would not read its labels: one that names a value it lacks, one
// that gives its classifications in another order, when a label is issued or
// read, or one that reads its categories as categories of another type at
// reception. Equivalences toward a policy that is not loaded wait for it.
export function checkEquivalences(policies: SecurityPolicy[]): void {
  receptionsOf(policies);
}

// How each policy's SPIF reads the labels of each policy loaded beside it
// that it declares equivalences toward.
export function receptionsOf(policies: SecurityPolicy[]): Reception[] {
  return policies.flatMap((reader) =>
    reader.equivalentPolicies.flatMap((equivalent) => {
      const labelPolicy = loadedPolicyOf(equivalent, policies, reader);
      return labelPolicy === null ? [] : [receptionOf(reader, equivalent, labelPolicy)];
    }),
  );
}

// The policy loaded that an equivalent policy designates by its name and OID,
// null when none is; a policy loaded that has only one of them is not it.
function loadedPolicyOf(equivalent: EquivalentPolicy, policies: SecurityPolicy[], reader: SecurityPolicy): SecurityPolicy | null {
  const byOid = policies.find((policy) => policy.oid === equivalent.oid) ?? null;
  const byName = policies.find((policy) => sameName(policy.name, equivalent.name)) ?? null;
  const other = byOid ?? byName;
  if (other !== null && byOid !== byName) {
    throw new SpifError(`${reader.sourceFile}: the equivalent policy ${equivalent.name} (${equivalent.oid}) is not policy ${other.name} (${other.oid}), loaded from ${other.sourceFile}`);
  }
  return other;
}

function receptionOf(reader: SecurityPolicy, equivalent: EquivalentPolicy, labelPolicy: SecurityPolicy): Reception {
  const refused = (reason: string): SpifError => new SpifError(`${reader.sourceFile}: ${reason}`);
  const requirementsOf = (rules: RequiredCategoryRule[], of: string): CategoryRequirement[] =>
    rules.map((rule) => {
      const designated = rule.groups.flatMap((group) => {
        const tagSet = tagSetNamed(labelPolicy, group.tagSet);
        if (tagSet === null) {
          throw refused(`${of} requires a category of tag set ${group.tagSet}, which ${labelPolicy.name} does not have`);
        }
        if (group.lacv === null) {
          return tagSet.categories.map((category) => ({ tagSet, category }));
        }
        const category = tagSet.categories.find((candidate) => candidate.lacv === group.lacv);
        if (category === undefined) {
          throw refused(`${of} requires category ${group.lacv} of ${labelPolicy.name}'s ${tagSet.name}, which it does not have`);
        }
        return [{ tagSet, category }];
      });
      return {
        restrictive: designated.filter(({ tagSet }) => tagSet.type === 'RESTRICTIVE'),
        permissive: designated.filter(({ tagSet }) => tagSet.type === 'PERMISSIVE'),
      };
    });

  const classifications = new Map<SecurityClassification, ClassificationReading>();
  const issued: { own: SecurityClassification; classification: SecurityClassification }[] = [];
  for (const own of reader.classifications) {
    for (const equivalence of own.equivalents.filter(({ policy }) => sameName(policy, equivalent.name))) {
      const classification = labelPolicy.classifications.find((candidate) => candidate.lacv === equivalence.lacv);
      if (classification === undefined) {
        throw refused(`classification ${own.name} is equivalent to classification ${equivalence.lacv} of ${labelPolicy.name}, which it does not have`);
      }
      const requirements = requirementsOf(equivalence.requiredCategories, `the equivalent of classification ${own.name} under ${labelPolicy.name}`);
      if (atOrigination(equivalence.applied)) {
        issued.push({ own, classification });
      }
      if (!atReception(equivalence.applied)) {
        continue;
      }
      // Read as several classifications, it reads as the highest.
      const reading = classifications.get(classification);
      classifications.set(classification, {
        classification,
        readAs: reading === undefined || reading.readAs.hierarchy < own.hierarchy ? own : reading.readAs,
        requirements: [...(reading?.requirements ?? []), ...requirements],
      });
    }
  }
  const ordered = [...classifications.values()].sort((left, right) => left.classification.hierarchy - right.classification.hierarchy);
  ordered.forEach((reading, index) => {
    const lower = ordered[index - 1];
    if (lower !== undefined && lower.readAs.hierarchy > reading.readAs.hierarchy) {
      throw refused(
        `${labelPolicy.name}'s ${lower.classification.name} reads as ${lower.readAs.name}, above ${reading.readAs.name}, as which its higher ${reading.classification.name} reads`,
      );
    }
  });
  // A label issued keeps the order of classifications too, which the
  // alternative label of a higher one would otherwise reverse.
  for (const lower of issued) {
    const higher = issued.find(({ own, classification }) => own.hierarchy > lower.own.hierarchy && classification.hierarchy < lower.classification.hierarchy);
    if (higher !== undefined) {
      throw refused(
        `classification ${lower.own.name} is equivalent to ${labelPolicy.name}'s ${lower.classification.name} when a label is issued, above ${higher.classification.name}, to which its higher ${higher.own.name} is then`,
      );
    }
  }

  const categories = new Map<TagCategory, CategoryReading>();
  for (const ownTagSet of reader.tagSets) {
    for (const own of ownTagSet.categories) {
      for (const equivalence of own.equivalents.filter(({ policy, discarded }) => sameName(policy, equivalent.name) && !discarded)) {
        const of = `category ${ownTagSet.name}:${own.name}`;
        const tagSet = labelPolicy.tagSets.find((candidate) => candidate.oid === equivalence.tagSetOid);
        if (tagSet === undefined) {
          throw refused(`${of} is equivalent to a category of tag set ${equivalence.tagSetOid}, which ${labelPolicy.name} does not have`);
        }
        const category = tagSet.categories.find((candidate) => candidate.lacv === equivalence.lacv);
        if (category === undefined) {
          throw refused(`${of} is equivalent to category ${equivalence.lacv} of ${labelPolicy.name}'s ${tagSet.name}, which it does not have`);
        }
        if (equivalence.type !== tagSet.type) {
          throw refused(`${of} is equivalent to ${labelPolicy.name}'s ${tagSet.name}:${category.name} as a ${typeName(equivalence.type)} category, which it is not`);
        }
        if (!atReception(equivalence.applied)) {
          continue;
        }
        if (ownTagSet.type !== tagSet.type) {
          throw refused(`${of}, ${typeName(ownTagSet.type)}, reads ${labelPolicy.name}'s ${typeName(tagSet.type)} ${tagSet.name}:${category.name} at reception`);
        }
        const reading = categories.get(category);
        categories.set(category, { category: { tagSet, category }, readAs: [...(reading?.readAs ?? []), { tagSet: ownTagSet, category: own }] });
      }
    }
  }
  return {
    reader,
    labelPolicy,
    requirements: requirementsOf(equivalent.requiredCategories, `the equivalent policy ${equivalent.name}`),
    classifications: ordered,
    // In the other policy's order.
    categories: labelPolicy.tagSets.flatMap((tagSet) => tagSet.categories.flatMap((category) => categories.get(category) ?? [])),
  };
}

function atReception(applied: EquivalenceApplied): boolean {
  return applied !== 'encrypt';
}

// Whether an equivalence applies when a label is issued for the other policy:
// "encrypt" or "both" (ADatP-4774.1 section 3.6).
export function atOrigination(applied: EquivalenceApplied): boolean {
  return applied !== 'decrypt';
}

function typeName(type: CategoryTagSet['type']): string {
  return type.toLowerCase();
}
