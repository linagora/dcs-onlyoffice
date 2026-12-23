import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { DirectoryEntry } from '../src/directory/clearance.ts';
import { fieldOf } from '../src/directory/record.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { asClient, DEMO_ISSUER, policyServer, relayHeaders } from './client.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
// What a failing database says, which no caller may read.
const INTERNAL_DETAIL = 'connection to fictional-database.internal:5432 refused';
const GENERIC_ANSWER = 'The policy service could not answer';

// A directory whose database fails once the service has started.
class FailingClearanceStore extends MemoryClearanceStore {
  override async clearanceOf(): Promise<DirectoryEntry | null> {
    throw new Error(INTERNAL_DETAIL);
  }
}

// A directory whose database says it is unavailable, as an error that
// declares its status does.
class UnavailableClearanceStore extends MemoryClearanceStore {
  override async clearanceOf(): Promise<DirectoryEntry | null> {
    throw Object.assign(new Error(INTERNAL_DETAIL), { statusCode: 503 });
  }
}

describe('errors that the policy service does not handle', () => {
  let failing: FastifyInstance;
  let unavailable: FastifyInstance;
  const logLines: string[] = [];
  const logger = {
    stream: {
      write: (line: string) => {
        logLines.push(line);
      },
    },
  };
  before(async () => {
    failing = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', clearanceDirectory: { store: new FailingClearanceStore(), seedFolder: null, issuer: DEMO_ISSUER }, logger });
    unavailable = await policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: { store: new UnavailableClearanceStore(), seedFolder: null, issuer: DEMO_ISSUER },
      logger,
    });
  });
  after(async () => {
    await failing.close();
    await unavailable.close();
  });

  // The first step of the label of a new portion of Alice's, which her
  // clearance in the directory bounds.
  async function firstPortionStep(server: FastifyInstance): Promise<{ statusCode: number; body: string; json: unknown }> {
    const response = await server.inject({
      method: 'POST',
      url: '/policies/DEMO-FR/labels/steps',
      headers: relayHeaders({ id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' }),
      payload: { role: 'portion', current: null, choices: null },
    });
    return { statusCode: response.statusCode, body: response.body, json: response.json() };
  }

  it('answers 500 with a generic message and a request identifier, which the log holds with the detail', async () => {
    const answer = await firstPortionStep(failing);
    const requestId = fieldOf(answer.json, 'requestId');

    assert.deepEqual([answer.statusCode, fieldOf(answer.json, 'error')], [500, GENERIC_ANSWER]);
    assert.ok(typeof requestId === 'string' && requestId !== '', 'the answer names the request');
    assert.doesNotMatch(answer.body, /fictional-database/);
    const logged = logLines.map((line): unknown => JSON.parse(line)).filter((entry) => fieldOf(entry, 'reqId') === requestId);
    assert.ok(
      logged.some((entry) => fieldOf(fieldOf(entry, 'err'), 'message') === INTERNAL_DETAIL),
      'the log holds the detail under the request identifier',
    );
  });

  it('keeps the status that an error declares, with the generic message', async () => {
    const answer = await firstPortionStep(unavailable);

    assert.deepEqual([answer.statusCode, fieldOf(answer.json, 'error')], [503, GENERIC_ANSWER]);
    assert.doesNotMatch(answer.body, /fictional-database/);
  });

  it('keeps the message of an error that the request caused', async () => {
    const response = await failing.inject({
      method: 'POST',
      url: '/labels/decisions',
      headers: { ...asClient, 'content-type': 'application/json' },
      payload: '{ not json',
    });

    assert.equal(response.statusCode, 400);
    assert.match(String(fieldOf(response.json(), 'error')), /not valid JSON/);
  });
});
