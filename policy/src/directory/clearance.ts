import { categoryMarkingText, classificationMarkingText } from '../marking.ts';
import { categoryNamed, classificationNamed, policyNamed, tagSetNamed } from '../spif/lookup.ts';
import type { SecurityPolicy } from '../spif/model.ts';

// A category a clearance holds, named by its tag set and its own name.
export interface HeldCategory {
  tagSet: string;
  name: string;
}

// The terms of a clearance as a request gives them, before its security
// policy has checked them.
export interface ClearanceTermsRequest {
  classification: string;
  // Each "<tag set>:<category>".
  categories: string[];
}

// Where an entry of the directory came from: entered by an administrator, or
// read from the seed files at the service's start; later received from an
// identity provider, which delivers a clearance in a claim, or from a
// directory that holds clearances (ADR 0019).
export const CLEARANCE_SOURCES = ['administrator', 'seed', 'identity-provider', 'directory'] as const;
export type ClearanceSource = (typeof CLEARANCE_SOURCES)[number];

// A person as the directory knows them: the issuer of their identity, as the
// tokens the portal receives name it, behind a broker the broker's, and the
// subject that issuer names them by.
export interface SubjectIdentifier {
  issuer: string;
  subject: string;
}

// Who a clearance belongs to, and where it came from. The subject is null
// while the clearance is pending: granted before the person's first sign-in,
// it waits under their issuer and e-mail address, and is attached to their
// subject at that sign-in.
export interface ClearanceHolder {
  issuer: string;
  subject: string | null;
  email: string;
  name: string;
  nationality: string | null;
  source: ClearanceSource;
}

// Who a clearance or a request belongs to, and where it came from.
export function clearanceHolder({ issuer, subject, email, name, nationality, source }: ClearanceHolder): ClearanceHolder {
  return { issuer, subject, email, name, nationality, source };
}

// A clearance as a seed file or an administrator gives it.
export interface ClearanceRequest extends ClearanceTermsRequest, ClearanceHolder {
  policy: string;
  validFrom: Date;
  validUntil: Date;
}

// What a clearance lets its holder read under its security policy: the
// highest classification and the categories held, every name spelled as the
// SPIF does, since OpenTDF matches names exactly.
export interface ClearanceTerms {
  classification: string;
  categories: HeldCategory[];
}

// What one person may read under one security policy. The nationality is
// shown to administrators only: no access rule reads it.
export interface Clearance extends ClearanceTerms, ClearanceHolder {
  policy: string;
  validFrom: Date;
  validUntil: Date;
}

// A clearance the directory holds, with the identifier it gives the entry.
export interface DirectoryEntry extends Clearance {
  id: string;
}

export type ClearanceCheck = { ok: true; clearance: Clearance } | { ok: false; error: string };

export type ClearanceTermsCheck = { ok: true; terms: ClearanceTerms } | { ok: false; error: string };

// OpenTDF's entity resolution turns the clearances valid now into two claims
// (see deploy/opentdf/opentdf.yaml): "classifications", each
// "<policy>:<classification>", and "categories", each
// "<policy>:<tag set>:<category>", both lists joined by commas. Names can
// therefore hold no comma, and qualifiers no colon.
const LIST_SEPARATOR = ',';
const QUALIFIER_SEPARATOR = ':';

export const CLASSIFICATIONS_CLAIM = 'classifications';
export const CATEGORIES_CLAIM = 'categories';

// How the directory writes a held category: "<tag set>:<category>".
export function categoryText(category: HeldCategory): string {
  return `${category.tagSet}${QUALIFIER_SEPARATOR}${category.name}`;
}

// Reads back how the directory writes a held category, with the names as
// written. Tag set names hold no colon, which checkClearance makes sure of.
export function heldCategoryOf(text: string): HeldCategory | null {
  const separator = text.indexOf(QUALIFIER_SEPARATOR);
  return separator <= 0 ? null : { tagSet: text.slice(0, separator), name: text.slice(separator + 1) };
}

// An entry as the directory's API shows it: categories as the directory
// writes them, dates in ISO 8601.
export interface ClearanceView {
  id: string;
  issuer: string;
  subject: string | null;
  email: string;
  name: string;
  nationality: string | null;
  policy: string;
  classification: string;
  categories: string[];
  validFrom: string;
  validUntil: string;
  source: ClearanceSource;
}

export function clearanceView(entry: DirectoryEntry): ClearanceView {
  return {
    id: entry.id,
    ...clearanceHolder(entry),
    policy: entry.policy,
    classification: entry.classification,
    categories: entry.categories.map(categoryText),
    validFrom: entry.validFrom.toISOString(),
    validUntil: entry.validUntil.toISOString(),
  };
}

// A choice of the administration page: the name the directory keeps, and how
// a marking in the page's language words it, since the names of a SPIF need
// not be those its markings show.
export interface ClearanceChoice {
  name: string;
  marking: string;
}

// What a clearance under a policy can hold: its classifications from the
// lowest, and the categories of its restrictive and permissive tag sets, named
// as the directory writes them.
export function clearanceChoicesOf(policy: SecurityPolicy, language: string): { classifications: ClearanceChoice[]; categories: ClearanceChoice[] } {
  return {
    classifications: [...policy.classifications]
      .sort((left, right) => left.hierarchy - right.hierarchy)
      .map((classification) => ({ name: classification.name, marking: classificationMarkingText(classification, language) })),
    categories: policy.tagSets
      .filter((tagSet) => tagSet.type !== 'INFORMATIVE')
      .flatMap((tagSet) =>
        tagSet.categories.map((category) => ({
          name: categoryText({ tagSet: tagSet.name, name: category.name }),
          marking: categoryMarkingText(tagSet, category, language),
        })),
      ),
  };
}

// The directory keeps email addresses in lower case.
export function normalizedEmail(email: string): string {
  return email.trim().toLowerCase();
}

// The value of the classifications claim that stands for a classification.
export function classificationClaim(policy: string, classification: string): string {
  return `${policy}${QUALIFIER_SEPARATOR}${classification}`;
}

// The value of the categories claim that stands for a held category.
export function categoryClaim(policy: string, category: HeldCategory): string {
  return `${policy}${QUALIFIER_SEPARATOR}${categoryText(category)}`;
}

export function checkClearance(request: ClearanceRequest, policies: SecurityPolicy[]): ClearanceCheck {
  const email = normalizedEmail(request.email);
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    return { ok: false, error: `${request.email} is not an email address` };
  }
  // Issuers and subjects are compared exactly, as OpenID Connect compares
  // them: the directory keeps them as given.
  if (request.issuer === '') {
    return { ok: false, error: `${email}: the clearance names no issuer` };
  }
  if (request.subject === '') {
    return { ok: false, error: `${email}: the clearance names an empty subject` };
  }
  const policy = policyNamed(policies, request.policy);
  if (policy === null) {
    return { ok: false, error: `${email}: unknown security policy ${request.policy}` };
  }
  const read = readClearanceTerms(policy, request);
  if (!read.ok) {
    return { ok: false, error: `${email}: ${read.error}` };
  }
  const { classification, categories } = read.terms;
  const qualifiers = [policy.name, ...categories.map((held) => held.tagSet)];
  const names = [...qualifiers, classification, ...categories.map((held) => held.name)];
  if (names.some((name) => name.includes(LIST_SEPARATOR)) || qualifiers.some((name) => name.includes(QUALIFIER_SEPARATOR))) {
    return { ok: false, error: `${email}: the clearance directory cannot hold names that contain its separators` };
  }
  if (!(request.validFrom < request.validUntil)) {
    return { ok: false, error: `${email}: the validity period ends before it starts` };
  }
  return {
    ok: true,
    clearance: { ...clearanceHolder(request), email, policy: policy.name, classification, categories, validFrom: request.validFrom, validUntil: request.validUntil },
  };
}

// Checks the terms of a clearance under a policy, and spells them as it does.
export function readClearanceTerms(policy: SecurityPolicy, request: ClearanceTermsRequest): ClearanceTermsCheck {
  const classification = classificationNamed(policy, request.classification);
  if (classification === null) {
    return { ok: false, error: `${policy.name} has no classification ${request.classification}` };
  }
  const categories: HeldCategory[] = [];
  for (const text of request.categories) {
    const written = heldCategoryOf(text);
    const tagSet = written === null ? null : tagSetNamed(policy, written.tagSet);
    const category = tagSet === null || written === null ? null : categoryNamed(tagSet, written.name);
    if (tagSet === null || category === null) {
      return { ok: false, error: `${policy.name} has no category ${text}` };
    }
    if (tagSet.type === 'INFORMATIVE') {
      return { ok: false, error: `the informative category ${tagSet.name}:${category.name} grants no access` };
    }
    if (!categories.some((held) => held.tagSet === tagSet.name && held.name === category.name)) {
      categories.push({ tagSet: tagSet.name, name: category.name });
    }
  }
  return { ok: true, terms: { classification: classification.name, categories } };
}
