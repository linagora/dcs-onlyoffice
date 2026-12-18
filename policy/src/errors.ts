import type { FastifyInstance } from 'fastify';

const GENERIC_ANSWER = 'The policy service could not answer';

// The errors that no route answers itself. One that the request caused, such
// as a body that does not parse, keeps its message; any other answers a
// generic message with the request's identifier, under the status it
// declares, as a token out of reach does, else 500, and the log alone holds
// its detail.
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(async (error: unknown, request, reply) => {
    const status = statusOf(error);
    if (status < 500 && error instanceof Error) {
      return reply.code(status).send({ error: error.message });
    }
    request.log.error({ err: error }, GENERIC_ANSWER);
    return reply.code(status).send({ error: GENERIC_ANSWER, requestId: request.id });
  });
}

// The error status that an error declares, as Fastify's own do; 500 for any
// other.
function statusOf(error: unknown): number {
  const declared = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
  return declared >= 400 && declared < 600 ? declared : 500;
}
