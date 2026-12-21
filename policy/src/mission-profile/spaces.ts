import type { ClearanceTerms } from '../directory/clearance.ts';
import type { Label } from '../labels.ts';
import { sameName } from '../spif/lookup.ts';
import type { SecurityPolicy } from '../spif/model.ts';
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

// Why a label cannot play that role in a document of the mission's space, or
// outside any mission when the mission is null; null when it can.
export function labelProblem(policy: SecurityPolicy, mission: OpenMission | null, role: LabelRole, label: Label): string | null {
  return mission === null ? outsideProblem(policy, role, label) : spaceProblem(policy, mission, role, label);
}

// Whether the label choices offer a label for that role in a document of the
// mission's space, or outside any mission when the mission is null, where they
// offer no value of the tag set of the national context, the national context
// itself included.
export function offeredFor(policy: SecurityPolicy, mission: OpenMission | null, role: LabelRole, label: Label): boolean {
  if (mission !== null) {
    return spaceProblem(policy, mission, role, label) === null;
  }
  const { nationalContext } = policy;
  return nationalContext === null || valuesIn(label, nationalContext.tagSet).length === 0;
}

function spaceProblem(policy: SecurityPolicy, mission: OpenMission, role: LabelRole, label: Label): string | null {
  const governing = mission.governing.policy;
  const { context, release } = mission.governing.terms;
  const which = role === 'base' ? 'The base label' : 'A portion label';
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
  const which = role === 'base' ? 'The base label' : 'A portion label';
  return `${which} holds ${missionValues.join(', ')} of ${nationalContext.tagSet}, which only a document of a mission's space holds`;
}

// The values a label holds in a tag set.
function valuesIn(label: Label, tagSet: string): string[] {
  return label.categories.filter((category) => sameName(category.tagSet, tagSet)).flatMap((category) => category.values);
}
