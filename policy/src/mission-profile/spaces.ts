import type { ClearanceTerms } from '../directory/clearance.ts';
import { type LabelBounds, NO_BOUNDS } from '../label-rules.ts';
import { type Label, labelCode, valuesIn } from '../labels.ts';
import { sameName } from '../spif/lookup.ts';
import type { CategoryTagSet, SecurityPolicy, TagCategory } from '../spif/model.ts';
import type { OpenMission } from './registry.ts';

// A mission's space (ADR 0022). A document belongs to an open mission through
// its space: its base label holds the mission's context value and no other
// value of its tag set, each portion label that value or the national
// context, which seals the portion for nationals only, and no label releases
// it to a nation that the mission's profile does not list; a label without
// release stays allowed. A document outside any mission holds no mission's
// context value: a value of the tag set of its policy's national context,
// the national context aside.

// The part a label plays in a document: its base label, which covers its
// content in clear, or the label of one of its portions.
export type LabelRole = 'base' | 'portion';

// Whether a caller's clearance holds an open mission's context value, under
// the policy that governs the mission.
export function holdsContextValue(clearance: ClearanceTerms | null, { governing: { terms } }: OpenMission): boolean {
  return clearance?.categories.some((held) => sameName(held.tagSet, terms.context.tagSet) && sameName(held.name, terms.context.value)) ?? false;
}

// A label, under the policy it belongs to.
export interface PolicyLabel {
  policy: SecurityPolicy;
  label: Label;
}

// Why a document's labels cannot be those of a document where it stands: in
// the space of a mission that is not open, or beyond the mission's terms; or,
// outside any mission, a mission's context value.
export interface PlaceRefusal {
  reason: 'mission-not-open' | 'mission-terms';
  error: string;
}

// The mission a request's query names, with `?mission=`, null for none; not
// ok when it names several.
export function requestedMission(value: unknown): { ok: true; id: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    return { ok: true, id: null };
  }
  return typeof value === 'string' ? { ok: true, id: value } : { ok: false, error: 'Expected at most one mission' };
}

// The open mission of that identifier, among the open ones; null when none
// is.
export function openMissionOf(open: readonly OpenMission[], id: string): OpenMission | null {
  return open.find((candidate) => candidate.id === id) ?? null;
}

// Why a document's labels, its base label when given and its portion labels,
// cannot be those of a document of the space of that mission, among the open
// ones, or of one outside any mission when it is null; null when they can.
export function placeRefusal(open: readonly OpenMission[], missionId: string | null, base: PolicyLabel | null, portions: readonly PolicyLabel[]): PlaceRefusal | null {
  const mission = missionId === null ? null : openMissionOf(open, missionId);
  if (missionId !== null && mission === null) {
    return { reason: 'mission-not-open', error: `The mission ${missionId} is not open` };
  }
  const labels = [...(base === null ? [] : [{ role: 'base' as const, ...base }]), ...portions.map((portion) => ({ role: 'portion' as const, ...portion }))];
  for (const { role, policy, label } of labels) {
    const problem = labelProblem(policy, mission, role, label);
    if (problem !== null) {
      return { reason: 'mission-terms', error: problem };
    }
  }
  return null;
}

// Why a label cannot play that role in a document of the mission's space, or
// outside any mission when the mission is null; null when it can.
function labelProblem(policy: SecurityPolicy, mission: OpenMission | null, role: LabelRole, label: Label): string | null {
  return mission === null ? outsideProblem(policy, role, label) : spaceProblem(policy, mission, role, label);
}

// Whether the label choices offer a label for that role in a document of the
// mission's space, or outside any mission when the mission is null, where they
// offer no value of the tag set of the national context, the national context
// itself included, but keep the current label when a document there may hold
// it.
export function offeredFor(policy: SecurityPolicy, mission: OpenMission | null, role: LabelRole, label: Label, current: Label | null): boolean {
  if (mission !== null) {
    return spaceProblem(policy, mission, role, label) === null;
  }
  const { nationalContext } = policy;
  if (nationalContext === null || valuesIn(label, nationalContext.tagSet).length === 0) {
    return true;
  }
  return current !== null && labelCode(policy, label) === labelCode(policy, current) && outsideProblem(policy, role, label) === null;
}

// The same choices as bounds, for a label chosen step by step; the current
// label, which a document outside any mission may keep, is left aside. The
// policy governs the mission when there is one.
export function placeBounds(policy: SecurityPolicy, mission: OpenMission | null, role: LabelRole): LabelBounds {
  const { nationalContext } = policy;
  const holdsNationalContext = (tagSet: CategoryTagSet): boolean => nationalContext !== null && sameName(tagSet.name, nationalContext.tagSet);
  if (mission === null) {
    return { ...NO_BOUNDS, barred: new Set(policy.tagSets.filter(holdsNationalContext).flatMap((tagSet) => tagSet.categories)) };
  }
  const { context, release } = mission.governing.terms;
  const among = new Set<TagCategory>();
  const barred = new Set<TagCategory>();
  for (const tagSet of policy.tagSets) {
    const holdsMissionValue = sameName(tagSet.name, context.tagSet);
    const holdsContext = holdsMissionValue || holdsNationalContext(tagSet);
    const isRelease = sameName(tagSet.name, release.tagSet);
    for (const category of tagSet.categories) {
      const isMissionValue = holdsMissionValue && sameName(category.name, context.value);
      const isNational = role === 'portion' && holdsNationalContext(tagSet) && nationalContext !== null && sameName(category.name, nationalContext.category);
      if (isMissionValue || isNational) {
        among.add(category);
      } else if (holdsContext || (isRelease && !release.nations.some((listed) => sameName(listed, category.name)))) {
        barred.add(category);
      }
    }
  }
  return { ...NO_BOUNDS, barred, requirements: [{ rule: 'mission', by: null, among, least: 1, most: 1 }] };
}

function spaceProblem(policy: SecurityPolicy, mission: OpenMission, role: LabelRole, label: Label): string | null {
  const governing = mission.governing.policy;
  const { context, release } = mission.governing.terms;
  const which = labelOfRole(role);
  if (!sameName(policy.name, governing.name)) {
    return `${which} is a label of ${policy.name}, where ${governing.name} governs the mission`;
  }
  const national = governing.nationalContext;
  const held = [...valuesIn(label, context.tagSet).map((value) => ({ tagSet: context.tagSet, value }))];
  if (national !== null && !sameName(national.tagSet, context.tagSet)) {
    held.push(...valuesIn(label, national.tagSet).map((value) => ({ tagSet: national.tagSet, value })));
  }
  const holdsOnly = (tagSet: string, value: string): boolean => held.length === 1 && held.every((one) => sameName(one.tagSet, tagSet) && sameName(one.value, value));
  const mayHoldNational = role === 'portion' && national !== null;
  if (!holdsOnly(context.tagSet, context.value) && !(mayHoldNational && holdsOnly(national.tagSet, national.category))) {
    return mayHoldNational
      ? `${which} must hold the mission's context value, ${context.value}, or the national context, ${national.category}, and no other value of ${context.tagSet}`
      : `${which} must hold the mission's context value, ${context.value}, and no other value of ${context.tagSet}`;
  }
  const unlisted = valuesIn(label, release.tagSet).filter((nation) => !release.nations.some((listed) => sameName(listed, nation)));
  if (unlisted.length > 0) {
    return `${which} releases to ${unlisted.join(', ')}, which the mission's profile does not list`;
  }
  return null;
}

function outsideProblem(policy: SecurityPolicy, role: LabelRole, label: Label): string | null {
  const { nationalContext } = policy;
  if (nationalContext === null) {
    return null;
  }
  const missionValues = valuesIn(label, nationalContext.tagSet).filter((value) => !sameName(value, nationalContext.category));
  if (missionValues.length === 0) {
    return null;
  }
  return `${labelOfRole(role)} holds ${missionValues.join(', ')} of ${nationalContext.tagSet}, which only a document of a mission's space holds`;
}

// The label of that role, as a refusal names it.
function labelOfRole(role: LabelRole): string {
  return role === 'base' ? 'The base label' : 'A portion label';
}
