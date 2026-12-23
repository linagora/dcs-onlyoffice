// In-memory model of an Open XML SPIF (schema 2.1), reduced to what label
// validation and marking need.

import type { Label } from '../labels.ts';

export type CategoryType = 'RESTRICTIVE' | 'PERMISSIVE' | 'INFORMATIVE';

export type RuleOperation = 'onlyOne' | 'oneOrMore' | 'all';

export interface MarkingPhrase {
  // Null when the markingData gives none: its element's name then stands for
  // it, as the SPIF schema says.
  phrase: string | null;
  language: string | null;
  codes: string[];
}

export type QualifierCode = 'prefix' | 'separator' | 'suffix';

// Text before, between or after the values of a tag set, or between the parts
// of a whole marking. A qualifier with a language serves the markings in that
// language only: SPIF 2.1 allows xml:lang on each qualifier.
export interface MarkingQualifier {
  code: QualifierCode;
  text: string;
  language: string | null;
}

// A group designates one category of a tag set (lacv) or the whole tag set.
export interface CategoryGroup {
  tagSet: string;
  lacv: number | null;
}

export interface RequiredCategoryRule {
  operation: RuleOperation;
  groups: CategoryGroup[];
}

// When an equivalence may be applied, considering the clearance of a
// recipient (ADatP-4774.1 section 3.6): by the originator before sending
// (encrypt), by the recipient before opening (decrypt), or by both.
export type EquivalenceApplied = 'encrypt' | 'decrypt' | 'both';

// A policy that the SPIF declares equivalences toward, by its name and OID,
// with the categories that every label under it equivalent to one of the
// SPIF's must hold: their groups name its tag sets, not the SPIF's.
export interface EquivalentPolicy {
  name: string;
  oid: string;
  requiredCategories: RequiredCategoryRule[];
}

// The classification of an equivalent policy, by its lacv, that a
// classification is equivalent to, with the categories that the equivalent
// label must hold, in the equivalent policy's tag sets.
export interface EquivalentClassification {
  policy: string;
  lacv: number;
  applied: EquivalenceApplied;
  requiredCategories: RequiredCategoryRule[];
}

// The category of an equivalent policy that a category is equivalent to: the
// lacv of a category of the tag set it designates by its OID, whose type it
// gives. A discarded one makes the category equivalent to none.
export interface EquivalentCategory {
  policy: string;
  tagSetOid: string;
  type: CategoryType;
  lacv: number;
  applied: EquivalenceApplied;
  discarded: boolean;
}

export interface SecurityClassification {
  name: string;
  lacv: number;
  hierarchy: number;
  color: string | null;
  obsolete: boolean;
  markings: MarkingPhrase[];
  requiredCategories: RequiredCategoryRule[];
  equivalents: EquivalentClassification[];
}

export interface TagCategory {
  name: string;
  lacv: number;
  obsolete: boolean;
  markings: MarkingPhrase[];
  excludedClasses: string[];
  requiredClass: string | null;
  requiredCategories: RequiredCategoryRule[];
  excludedCategories: CategoryGroup[];
  equivalents: EquivalentCategory[];
}

export interface CategoryTagSet {
  name: string;
  oid: string;
  codeArc: string;
  type: CategoryType;
  singleSelection: boolean;
  maxSelection: number | null;
  // The least number of its values that every label holds, 0 for none.
  minSelection: number;
  categories: TagCategory[];
  qualifiers: MarkingQualifier[];
}

// Informative category added to a document label when some of its portions
// are more restrictive than its unprotected content (clear-parts rule).
export interface RollupIndicator {
  tagSet: string;
  category: string;
}

// The national context of a policy, against the context value of each of its
// missions: a category of a tag set that grants access, which a portion of a
// mission's document may carry instead of its mission's value, so that only
// the people cleared for it read the portion.
export interface NationalContext {
  tagSet: string;
  category: string;
}

// A SPIF as its authority issued it: the SHA-256 digest of its bytes, in
// lowercase hexadecimal, by which a mission profile designates it, and its
// text, which its signature, if it carries one, covers whole.
export interface IssuedSpif {
  sha256: string;
  xml: string;
}

export interface SecurityPolicy {
  name: string;
  oid: string;
  // The SPIF's version, which a mission profile designates it by with its
  // OID: 1 for a SPIF that gives none, as the SPIF schema's default.
  version: string;
  issued: IssuedSpif;
  rollupIndicator: RollupIndicator | null;
  // The category that stands for the national context, which the settings
  // beside the SPIF give (ADR 0022); null when they give none.
  nationalContext: NationalContext | null;
  // The default label, under which a document without a base label counts, as
  // the settings beside the SPIF give it (ADR 0023); null when they give none.
  defaultLabel: Label | null;
  // Where OpenTDF keeps the attributes derived from the policy (ADR 0003).
  attributeNamespace: string | null;
  classifications: SecurityClassification[];
  tagSets: CategoryTagSet[];
  // The SPIF's own markingData, whose replacePolicy phrases replace the
  // policy's name in markings.
  markings: MarkingPhrase[];
  qualifiers: MarkingQualifier[];
  // The policies whose labels the SPIF says how to read as its own, and its
  // own as theirs (ADatP-4774.1 section 3.6).
  equivalentPolicies: EquivalentPolicy[];
  sourceFile: string;
}
