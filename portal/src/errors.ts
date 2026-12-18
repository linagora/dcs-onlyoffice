import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { acceptsPage, sendMessagePage } from './pages.ts';

const GENERIC_ANSWER = 'The portal could not answer';

// The errors that no route answers itself. One that the request caused, such
// as a body that does not parse, keeps its message; any other answers a
// generic message with the request's identifier, under the status it
// declares, else 500, and the log alone holds its detail. A browser gets a
// page, a script JSON.
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(async (error: unknown, request, reply) => {
    const status = statusOf(error);
    if (status < 500 && error instanceof Error) {
      return sendErrorAnswer(request, reply, status, { title: 'Request refused', message: error.message, requestId: null });
    }
    request.log.error({ err: error }, GENERIC_ANSWER);
    return sendErrorAnswer(request, reply, status, { title: 'Something went wrong', message: GENERIC_ANSWER, requestId: request.id });
  });
}

interface ErrorAnswer {
  title: string;
  message: string;
  requestId: string | null;
}

function sendErrorAnswer(request: FastifyRequest, reply: FastifyReply, status: number, { title, message, requestId }: ErrorAnswer): FastifyReply {
  if (acceptsPage(request)) {
    return sendMessagePage(reply, status, title, requestId === null ? message : `${message}. Reference: ${requestId}.`);
  }
  return reply.code(status).send(requestId === null ? { error: message } : { error: message, requestId });
}

// The error status that an error declares, as Fastify's own do; 500 for any
// other.
function statusOf(error: unknown): number {
  const declared = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
  return declared >= 400 && declared < 600 ? declared : 500;
}
