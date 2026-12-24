import { XMLSerializer } from '@xmldom/xmldom';
import { xmlLabelCodec } from '../adatp4774.ts';
import type { DesignatedLabel } from '../label-codec.ts';
import { validateLabel } from '../labels.ts';
import { categoryNamed, sameName, tagSetNamed } from '../spif/lookup.ts';
import type { SecurityPolicy } from '../spif/model.ts';
import { childElements, childrenNamed } from '../xml.ts';
import { PROFILE_NAMESPACE } from './assemble.ts';
import { profileDocument } from './document.ts';
import { ProfileError } from './errors.ts';
import type { PolicyDesignation } from './settings.ts';

// What a mission takes from the security policies its profile designates,
// which the service loads (ADR 0021).

// What a profile says of its mission's place in the governing policy: the
// mission's context value, the nations its documents may be released to,
// and the dates between which it is open.
export interface MissionTerms extends MissionValues {
  validity: { notBefore: Date; notAfter: Date };
}

// The policy that governs a mission, as the service loads it, and what the
// mission takes from it.
export interface GoverningPolicy {
  policy: SecurityPolicy;
  terms: MissionTerms;
}

// The policies a profile designates besides the governing one are those
// under which the mission's documents may be released.
export type PolicyCheck = { ok: true; governing: GoverningPolicy; releasePolicies: SecurityPolicy[] } | { ok: false; reason: string };

// The policy that governs the mission of a profile, among those the service
// loads, and what the mission takes from it, once every policy the profile
// designates, governing or not, is loaded with the version and the digest
// it designates, and `spifProblem` finds nothing wrong with the signature of
// its SPIF. A file that is not a mission profile throws a ProfileError.
export async function checkedPolicies(xml: string, policies: readonly SecurityPolicy[], spifProblem: (policy: SecurityPolicy) => Promise<string | null>): Promise<PolicyCheck> {
  const designations = designationsOf(xml);
  const [governing, ...others] = designations.filter((designation) => designation.governing);
  if (governing === undefined || others.length > 0) {
    return { ok: false, reason: 'The profile must designate exactly one governing policy' };
  }
  const governingPolicy = loadedAsDesignated(governing, policies);
  if (!governingPolicy.ok) {
    return governingPolicy;
  }
  const releasePolicies: SecurityPolicy[] = [];
  for (const designation of [governing, ...designations.filter((designated) => designated !== governing)]) {
    const loaded = loadedAsDesignated(designation, policies);
    const problem = loaded.ok ? await spifProblem(loaded.policy) : loaded.reason;
    if (problem !== null) {
      return { ok: false, reason: problem };
    }
    if (loaded.ok && designation !== governing) {
      releasePolicies.push(loaded.policy);
    }
  }
  const { policy } = governingPolicy;
  const terms = missionTermsOf(xml);
  const values = missionValuesIn(policy, terms);
  if (!values.ok) {
    return values;
  }
  const labelProblem = profileLabelProblem(profileLabelOf(xml), policy);
  return labelProblem === null ? { ok: true, governing: { policy, terms: { ...terms, ...values.named } }, releasePolicies } : { ok: false, reason: labelProblem };
}

// A mission's context value and release nations, as the profile tool and
// the instances read them.
export interface MissionValues {
  context: { tagSet: string; value: string };
  release: { tagSet: string; nations: string[] };
}

// A mission's context value and release nations, named as the SPIF of the
// policy that governs the mission names them, as clearances name their
// categories, once each is a category of the policy that grants access:
// one of a tag set that is not informative, which the policy does not mark
// obsolete; or why one is not.
export function missionValuesIn(policy: SecurityPolicy, { context, release }: MissionValues): { ok: true; named: MissionValues } | { ok: false; reason: string } {
  const contextValue = grantingCategory(policy, "The mission's context value", context.tagSet, context.value);
  if (!contextValue.ok) {
    return contextValue;
  }
  const nations = [];
  for (const nation of release.nations) {
    const granted = grantingCategory(policy, 'The release nation', release.tagSet, nation);
    if (!granted.ok) {
      return granted;
    }
    nations.push(granted.category);
  }
  // Checked by each nation's category, unless the mission lists none.
  const releaseTagSet = tagSetNamed(policy, release.tagSet);
  if (releaseTagSet === null || releaseTagSet.type === 'INFORMATIVE') {
    return { ok: false, reason: `The release tag set ${release.tagSet} is not a tag set of the governing policy ${policy.name} that grants access` };
  }
  return { ok: true, named: { context: { tagSet: contextValue.tagSet, value: contextValue.category }, release: { tagSet: releaseTagSet.name, nations } } };
}

// The profile's own label, as an ADatP-4774 originator label, null when the
// profile holds none that can be read.
export function profileLabelOf(xml: string): DesignatedLabel | null {
  const { profile } = profileDocument(xml);
  const [label] = childrenNamed(profile, PROFILE_NAMESPACE, 'Label');
  const [originatorLabel] = label === undefined ? [] : childElements(label);
  return originatorLabel === undefined ? null : xmlLabelCodec.read('originator', new XMLSerializer().serializeToString(originatorLabel));
}

// Why the profile's own label is not a valid label of the governing policy,
// under which the profile is handled; null when it is one.
function profileLabelProblem(label: DesignatedLabel | null, policy: SecurityPolicy): string | null {
  if (label === null) {
    return 'The profile holds no ADatP-4774 label that can be read';
  }
  if (!sameName(label.policy, policy.name) || (label.policyUri !== null && label.policyUri !== `urn:oid:${policy.oid}`)) {
    return `The profile's label is a label of ${label.policy}, not of the governing policy ${policy.name}`;
  }
  const validation = validateLabel(policy, label.request);
  return validation.valid ? null : `The profile's label is not a valid label of the governing policy ${policy.name}: ${validation.errors.join('; ')}`;
}

// The tag set and the category of the governing policy that a value names,
// as the SPIF names them, when it is a category that grants access; or why
// it is none, of `what` the value is.
function grantingCategory(
  policy: SecurityPolicy,
  what: string,
  tagSetName: string,
  value: string,
): { ok: true; tagSet: string; category: string } | { ok: false; reason: string } {
  const tagSet = tagSetNamed(policy, tagSetName);
  const category = tagSet === null ? null : categoryNamed(tagSet, value);
  if (tagSet === null || category === null) {
    return { ok: false, reason: `${what} ${value} is not a category of ${tagSetName} in the governing policy ${policy.name}` };
  }
  if (tagSet.type === 'INFORMATIVE') {
    return { ok: false, reason: `${what} ${value} is a category of ${tagSet.name}, an informative tag set of the governing policy ${policy.name}` };
  }
  if (category.obsolete) {
    return { ok: false, reason: `${what} ${value} is an obsolete category of ${tagSet.name} in the governing policy ${policy.name}` };
  }
  return { ok: true, tagSet: tagSet.name, category: category.name };
}

// The policy the service loads that a profile designates, or why there is
// none as designated.
function loadedAsDesignated({ oid, version, sha256 }: PolicyDesignation, policies: readonly SecurityPolicy[]): { ok: true; policy: SecurityPolicy } | { ok: false; reason: string } {
  const policy = policies.find((loaded) => loaded.oid === oid);
  if (policy === undefined) {
    return { ok: false, reason: `The policy ${oid}, version ${version}, that the profile designates is not loaded` };
  }
  if (policy.version !== version) {
    return { ok: false, reason: `The policy ${policy.name} (${oid}) is loaded with version ${policy.version}, where the profile designates version ${version}` };
  }
  if (policy.issued.sha256 !== sha256) {
    return {
      ok: false,
      reason: `The policy ${policy.name} (${oid}), version ${version}, is loaded from a SPIF whose SHA-256 digest is ${policy.issued.sha256}, where the profile designates ${sha256}`,
    };
  }
  return { ok: true, policy };
}

// The policies a profile designates, in its order.
export function designationsOf(xml: string): PolicyDesignation[] {
  const { profile } = profileDocument(xml);
  return childrenNamed(profile, PROFILE_NAMESPACE, 'Policies')
    .flatMap((policies) => childrenNamed(policies, PROFILE_NAMESPACE, 'Policy'))
    .map((policy) => ({
      oid: policy.getAttribute('oid') ?? '',
      version: policy.getAttribute('version') ?? '',
      sha256: (policy.getAttribute('sha256') ?? '').toLowerCase(),
      governing: policy.getAttribute('governing') === 'true',
    }));
}

// What a profile says of its mission's context value, release nations and
// validity.
export function missionTermsOf(xml: string): MissionTerms {
  const { profile } = profileDocument(xml);
  const [mission] = childrenNamed(profile, PROFILE_NAMESPACE, 'Mission');
  const [context] = mission === undefined ? [] : childrenNamed(mission, PROFILE_NAMESPACE, 'Context');
  const [release] = mission === undefined ? [] : childrenNamed(mission, PROFILE_NAMESPACE, 'Release');
  const [validity] = mission === undefined ? [] : childrenNamed(mission, PROFILE_NAMESPACE, 'Validity');
  const notBefore = new Date(validity?.getAttribute('notBefore') ?? '');
  const notAfter = new Date(validity?.getAttribute('notAfter') ?? '');
  if (context === undefined || release === undefined || Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())) {
    throw new ProfileError("The profile does not give its mission's context value, release nations and validity");
  }
  return {
    context: { tagSet: context.getAttribute('tagSet') ?? '', value: context.getAttribute('value') ?? '' },
    release: {
      tagSet: release.getAttribute('tagSet') ?? '',
      nations: childrenNamed(release, PROFILE_NAMESPACE, 'Nation').map((nation) => nation.textContent ?? ''),
    },
    validity: { notBefore, notAfter },
  };
}
