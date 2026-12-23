import type { SecurityPolicy } from '../spif/model.ts';
import type { Clearance, ClearanceTerms, SubjectIdentifier } from './clearance.ts';
import { unionOf } from './derived-clearance.ts';
import type { ClearanceStore } from './store.ts';

// The clearance a person holds now under a policy, if any, found by the
// issuer and subject of their identity. An entry grants nothing outside its
// validity period, which OpenTDF's entity resolution reads the same way: from
// its first instant to before its last.
export async function currentHeldClearanceOf(store: ClearanceStore, person: SubjectIdentifier, policy: string, now: Date): Promise<Clearance | null> {
  const entry = await store.clearanceOf(person, policy);
  return entry !== null && isValidAt(entry, now) ? entry : null;
}

// What a person may read now under a policy: the clearance they hold under
// it, attached to them, if valid; holding none, whatever its validity, the
// clearances derived for them under it that are valid now, together, as
// OpenTDF's entity resolution reads them (ADR 0025).
export async function currentClearanceOf(store: ClearanceStore, person: SubjectIdentifier, policy: SecurityPolicy, now: Date): Promise<ClearanceTerms | null> {
  const entry = await store.clearanceOf(person, policy.name);
  if (entry !== null) {
    return isValidAt(entry, now) ? entry : null;
  }
  return unionOf(policy, (await store.derivedOf(person, policy.name)).filter((derived) => isValidAt(derived, now)));
}

function isValidAt({ validFrom, validUntil }: { validFrom: Date; validUntil: Date }, now: Date): boolean {
  return validFrom <= now && now < validUntil;
}
