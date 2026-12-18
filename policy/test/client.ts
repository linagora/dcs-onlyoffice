import type { FastifyInstance } from 'fastify';
import { buildPolicyServer, type PolicyServerOptions } from '../src/server.ts';

// The secret that the policy service's clients, the portal and the
// provisioning job, hold in the tests.
export const CLIENT_SECRET = 'fictional-policy-client-secret';

// The header of a call from one of them.
export const asClient: Record<string, string> = { authorization: `Bearer ${CLIENT_SECRET}` };

// A person whom the portal relay names to the policy service.
export interface Person {
  id: string;
  name: string;
  email: string;
}

// The headers of the portal relay, which calls for a person with the client
// secret, the free text URI-encoded.
export function relayHeaders(person: Person): Record<string, string> {
  return {
    ...asClient,
    'x-user-id': encodeURIComponent(person.id),
    'x-user-name': encodeURIComponent(person.name),
    'x-user-email': encodeURIComponent(person.email),
  };
}

// The policy service, which its clients call with their secret.
export async function policyServer(options: Omit<PolicyServerOptions, 'clientSecret'>): Promise<FastifyInstance> {
  return buildPolicyServer({ ...options, clientSecret: CLIENT_SECRET });
}
