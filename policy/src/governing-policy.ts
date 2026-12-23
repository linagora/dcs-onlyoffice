import { policyNamed } from './spif/lookup.ts';
import type { SecurityPolicy } from './spif/model.ts';

// The policy that governs outside missions (ADR 0025): the one the
// deployment names, which a service that loads several policies needs, or
// else the only one it loads. Its default label is the one a document without
// a base label counts under, and the panel works with its labels.
export function governingPolicyOf(policies: readonly SecurityPolicy[], named: string | null): SecurityPolicy {
  if (named !== null) {
    const policy = policyNamed([...policies], named);
    if (policy === null) {
      throw new Error(`GOVERNING_POLICY names ${named}, which the service does not load`);
    }
    return policy;
  }
  const [only, ...others] = policies;
  if (only === undefined) {
    throw new Error('The service loads no policy');
  }
  if (others.length > 0) {
    const names = policies.map(({ name }) => name);
    throw new Error(`The service loads several policies, ${names.slice(0, -1).join(', ')} and ${names.at(-1)}: GOVERNING_POLICY must name the one that governs outside missions`);
  }
  return only;
}
