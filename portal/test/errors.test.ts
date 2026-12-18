import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fastify, type FastifyInstance, type InjectOptions } from 'fastify';
import { registerErrorHandler } from '../src/errors.ts';

// What a failing call says, which no browser may read.
const INTERNAL_DETAIL = 'connect ECONNREFUSED fictional-policy.internal:3001';
const REQUEST_ID = 'fictional-request-7';

// A field of a JSON object, null when the value is no object or lacks it.
function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value ? (value as Record<string, unknown>)[name] : null; // SAFETY: an object that holds the field
}

// An application with the portal's handling of errors, and routes that fail,
// declare an unavailable service or read a JSON body; its log lines go to
// `logLines`.
function appWithErrorHandling(logLines: string[]): FastifyInstance {
  const app = fastify({
    logger: {
      stream: {
        write: (line: string) => {
          logLines.push(line);
        },
      },
    },
    genReqId: () => REQUEST_ID,
  });
  registerErrorHandler(app);
  app.get('/failing', async () => {
    throw new Error(INTERNAL_DETAIL);
  });
  app.get('/unavailable', async () => {
    throw Object.assign(new Error(INTERNAL_DETAIL), { statusCode: 503 });
  });
  app.post('/reading', async (request) => ({ read: request.body }));
  return app;
}

// The answer of an application with the portal's handling of errors to a
// request, and its log lines.
async function answerTo(request: InjectOptions): Promise<{ statusCode: number; type: string; body: string; logLines: string[] }> {
  const logLines: string[] = [];
  const app = appWithErrorHandling(logLines);
  try {
    const response = await app.inject(request);
    return { statusCode: response.statusCode, type: String(response.headers['content-type']), body: response.body, logLines };
  } finally {
    await app.close();
  }
}

describe('errors that the portal does not handle', () => {
  it('shows a browser a generic page with the request identifier, which the log holds with the detail', async () => {
    const answer = await answerTo({ method: 'GET', url: '/failing', headers: { accept: 'text/html,application/xhtml+xml' } });

    assert.equal(answer.statusCode, 500);
    assert.match(answer.type, /^text\/html/);
    assert.match(answer.body, new RegExp(REQUEST_ID));
    assert.doesNotMatch(answer.body, /fictional-policy/);
    const logged = answer.logLines.map((line): unknown => JSON.parse(line));
    assert.ok(
      logged.some((entry) => fieldOf(entry, 'reqId') === REQUEST_ID && fieldOf(fieldOf(entry, 'err'), 'message') === INTERNAL_DETAIL),
      'the log holds the detail under the request identifier',
    );
  });

  it('answers a script with a generic message and the request identifier', async () => {
    const answer = await answerTo({ method: 'GET', url: '/failing', headers: { accept: 'application/json' } });

    assert.deepEqual([answer.statusCode, JSON.parse(answer.body)], [500, { error: 'The portal could not answer', requestId: REQUEST_ID }]);
  });

  it('keeps the status that an error declares, with the generic message', async () => {
    const answer = await answerTo({ method: 'GET', url: '/unavailable', headers: { accept: 'application/json' } });

    assert.deepEqual([answer.statusCode, JSON.parse(answer.body)], [503, { error: 'The portal could not answer', requestId: REQUEST_ID }]);
  });

  it('keeps the message of an error that the request caused', async () => {
    const answer = await answerTo({
      method: 'POST',
      url: '/reading',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      payload: '{ not json',
    });

    assert.equal(answer.statusCode, 400);
    assert.match(String(fieldOf(JSON.parse(answer.body), 'error')), /not valid JSON/);
  });
});
