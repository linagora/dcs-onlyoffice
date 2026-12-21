// In-memory model of an Open XML SPIF (schema 2.1), reduced to what label
// validation and marking need.

export type CategoryType = 'RESTRICTIVE' | 'PERMISSIVE' | 'INFORMATIVE';

export type RuleOperation = 'onlyOne' | 'oneOrMore' | 'all';

export interface MarkingPhrase {
  phrase: string;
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

export interface SecurityClassification {
  name: string;
  lacv: number;
  hierarchy: number;
  color: string | null;
  obsolete: boolean;
  markings: MarkingPhrase[];
  requiredCategories: RequiredCategoryRule[];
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
}

export interface CategoryTagSet {
  name: string;
  oid: string;
  codeArc: string;
  type: CategoryType;
  singleSelection: boolean;
  maxSelection: number | null;
  categories: TagCategory[];
  qualifiers: MarkingQualifier[];
}

// Informative category added to a document label when some of its portions
// are more restrictive than its unprotected content (clear-parts rule).
export interface RollupIndicator {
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
  // Where OpenTDF keeps the attributes derived from the policy (ADR 0003).
  attributeNamespace: string | null;
  classifications: SecurityClassification[];
  tagSets: CategoryTagSet[];
  policyPhrase: string | null;
  qualifiers: MarkingQualifier[];
  sourceFile: string;
}
