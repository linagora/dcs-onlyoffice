import type { FastifyInstance } from 'fastify';
import { requireSession } from './auth/routes.ts';
import type { DocumentAccessCheck } from './document-access.ts';
import { findDocument } from './documents.ts';
import type { PolicyService } from './policy-service.ts';
import { sendUpstreamResponse } from './upstream-response.ts';

const RELAY_PREFIX = '/api/policy';

export interface PolicyRelayOptions {
  policyService: PolicyService;
  documentsDirectory: string;
  documentAccess: DocumentAccessCheck;
}

// A stored document's portion locks, which only the people who may open the
// document take or see.
const DOCUMENT_PATH = /^\/documents\/([^/]+)\//;

// The policy service answers its clients only, the browser not among them.
// The relay forwards the plugin's calls, with the client secret, and tells
// the service who is asking.
export function registerPolicyRelay(app: FastifyInstance, options: PolicyRelayOptions): FastifyInstance {
  app.route({
    method: ['GET', 'POST'],
    url: `${RELAY_PREFIX}/*`,
    handler: async (request, reply) => {
      const { user } = requireSession(request);
      // The relayed path must stay a path of the policy service.
      const target = options.policyService.addressOf(request.url.slice(RELAY_PREFIX.length));
      if (target === null) {
        return reply.code(400).send({ error: 'Invalid policy path' });
      }
      const documentId = DOCUMENT_PATH.exec(target.pathname)?.[1] ?? null;
      if (documentId !== null) {
        const document = await findDocument(options.documentsDirectory, decodeURIComponent(documentId));
        const decision = document === null ? null : await options.documentAccess.decideOne(user, document);
        // A document that does not exist gets the answer of one the person
        // may not open, so that the answers tell nobody which documents exist.
        if (decision === null || !decision.open) {
          return reply.code(403).send({ error: 'Access denied' });
        }
      }
      const posted = request.method === 'POST';
      const response = await options.policyService.call(`${target.pathname}${target.search}`, {
        method: posted ? 'POST' : 'GET',
        body: posted ? (request.body ?? {}) : null,
        user,
      });
      return sendUpstreamResponse(reply, response);
    },
  });
  return app;
}
