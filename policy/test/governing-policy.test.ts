import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { asClient, EXAMPLE_POLICIES, type Person, policyServer, relayHeaders } from './client.ts';
import { equivalencesPolicyServer, folderWithEquivalences } from './equivalence-policies.ts';
import { DAN } from './large-policy.ts';

// The policy that governs outside missions (ADR 0025): the one a deployment
// names, which a service that loads several policies needs, and the only one
// otherwise. A document without a base label counts under its default label.

describe('the policy that governs outside missions', () => {
  const servers: FastifyInstance[] = [];
  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });
  const started = async (server: Promise<FastifyInstance>): Promise<FastifyInstance> => {
    servers.push(await server);
    return server;
  };

  const declared = async (server: FastifyInstance): Promise<{ name: string; governing: boolean }[]> => {
    const response = await server.inject({ method: 'GET', url: '/policies', headers: asClient });
    assert.equal(response.statusCode, 200);
    return response.json<{ name: string; governing: boolean }[]>().map(({ name, governing }) => ({ name, governing }));
  };

  // The policy of the label a document without a base label counts under,
  // for that person.
  const policyOfUnlabelled = async (server: FastifyInstance, person: Person): Promise<unknown> => {
    const response = await server.inject({ method: 'POST', url: '/labels/decisions', headers: relayHeaders(person), payload: { codes: [null] } });
    assert.equal(response.statusCode, 200, response.body);
    const [decision] = response.json<{ decisions: { label: { code: string } }[] }>().decisions;
    return decision?.label.code.split(':')[0];
  };

  it('is the one the deployment names, among the policies the service loads', async () => {
    const server = await started(equivalencesPolicyServer(await folderWithEquivalences(), { governingPolicy: 'LEAGUE' }));

    assert.deepEqual(await declared(server), [
      { name: 'HOMELAND', governing: false },
      { name: 'LEAGUE', governing: true },
    ]);
    assert.equal(await policyOfUnlabelled(server, DAN), 'LEAGUE');
  });

  it('is the only policy loaded, unnamed', async () => {
    const server = await started(policyServer(EXAMPLE_POLICIES));

    assert.deepEqual(await declared(server), [{ name: 'EXAMPLE', governing: true }]);
  });

  it('keeps a service that loads several policies from starting unnamed, or named but not loaded', async () => {
    const spifDirectory = await folderWithEquivalences();

    await assert.rejects(
      policyServer({ spifDirectory }),
      /^Error: The service loads several policies, HOMELAND and LEAGUE: GOVERNING_POLICY must name the one that governs outside missions$/,
    );
    await assert.rejects(policyServer({ spifDirectory, governingPolicy: 'ENTENTE' }), /^Error: GOVERNING_POLICY names ENTENTE, which the service does not load$/);
  });
});
