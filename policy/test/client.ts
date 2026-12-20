import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildPolicyServer, type PolicyServerOptions } from '../src/server.ts';

// The secret that the policy service's clients, the portal and the
// provisioning job, hold in the tests.
export const CLIENT_SECRET = 'fictional-policy-client-secret';

// The header of a call from one of them.
export const asClient: Record<string, string> = { authorization: `Bearer ${CLIENT_SECRET}` };

// The issuer of the demo seed's people, which the deployment's setting names:
// the stack's identity provider.
export const DEMO_ISSUER = 'https://idp.dcs.test/';

// A person whom the portal relay names to the policy service.
export interface Person {
  id: string;
  name: string;
  email: string;
}

// The headers of the portal relay, which calls for a person with the client
// secret, the free text URI-encoded: the person's subject goes as their id,
// beside the issuer of their identity.
export function relayHeaders(person: Person, issuer: string = DEMO_ISSUER): Record<string, string> {
  return {
    ...asClient,
    'x-user-issuer': encodeURIComponent(issuer),
    'x-user-id': encodeURIComponent(person.id),
    'x-user-name': encodeURIComponent(person.name),
    'x-user-email': encodeURIComponent(person.email),
  };
}

// The policy service, which its clients call with their secret.
export async function policyServer(options: Omit<PolicyServerOptions, 'clientSecret'>): Promise<FastifyInstance> {
  return buildPolicyServer({ ...options, clientSecret: CLIENT_SECRET });
}

// A policy service that loads the reference EXAMPLE SPIF alone. Loaded as
// issued, it names no rollup indicator: the service follows the
// high-water-mark rule, which needs none.
export const EXAMPLE_POLICIES: Pick<PolicyServerOptions, 'spifDirectory' | 'rollupRule'> = {
  spifDirectory: path.join(import.meta.dirname, 'fixtures', 'example'),
  rollupRule: 'high-water-mark',
};
