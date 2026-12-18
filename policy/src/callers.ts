import type { FastifyInstance } from 'fastify';
import { holdsOneOf } from './bearer.ts';

// The one route that anybody may call.
export const HEALTH_ROUTE = '/healthz';

// The secrets of the service's callers: the clients', which the portal and
// the provisioning job hold, and those of signing and of the clearance
// directory's administration, which the portal alone holds and which guard
// their own routes besides.
export interface CallerSecrets {
  client: string;
  signing: string | null;
  administration: string | null;
}

// The service answers the components of the stack that hold one of these
// secrets only: every route but the health check refuses another caller with
// 401, before it reads who the caller says they are. The client secret must
// differ from the others, so that it opens none of their routes.
export function registerCallerCheck(app: FastifyInstance, secrets: CallerSecrets): void {
  const others = [secrets.signing, secrets.administration].filter((secret): secret is string => secret !== null && secret !== '');
  if (secrets.client === '' || others.includes(secrets.client)) {
    throw new Error("The client secret must be set, and must differ from the secrets of signing and of the clearance directory's administration");
  }
  const acceptedSecrets = [secrets.client, ...others];
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url === HEALTH_ROUTE || holdsOneOf(request, acceptedSecrets)) {
      return undefined;
    }
    return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'Only the components of the stack may call the policy service' });
  });
}
