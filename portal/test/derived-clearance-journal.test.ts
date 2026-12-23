import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { fastify, type FastifyInstance } from 'fastify';
import type { SubjectIdentifier } from '../src/auth/sessions.ts';
import { DerivedClearanceJournal } from '../src/derived-clearance-journal.ts';
import type { JournalEntry } from '../src/journal.ts';
import { PolicyService } from '../src/policy-service.ts';

const ISSUER = 'https://idp.dcs.test/';
const SECRET = 'fictional-administration-secret';
const PERIOD = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2036-01-01T00:00:00.000Z' };
const RESTRICTED = { derivedFrom: 'DEMO-FR', classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'], ...PERIOD };
const UNCLASSIFIED = { ...RESTRICTED, classification: 'ALLIANCE UNCLASSIFIED', categories: [] };
const ALICE = { subject: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const BOB = { subject: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };

// A change of the clearances derived for a person, as the policy service
// keeps it.
function change(id: number, person: typeof ALICE, cause: string, before: object[], after: object[]): Record<string, unknown> {
  const view = (terms: object): object => ({ policy: 'DEMO-ALLIANCE', ...terms });
  return { id: String(id), issuer: ISSUER, ...person, policy: 'DEMO-ALLIANCE', cause, before: before.map(view), after: after.map(view) };
}

describe('the journal of the changes of derived clearances', () => {
  const services: FastifyInstance[] = [];
  after(async () => {
    await Promise.all(services.map((service) => service.close()));
  });

  // A policy service that keeps the changes until told which the portal has
  // journaled, and gives them two at a time, to its administration secret
  // alone.
  const policyServiceKeeping = async (changes: Record<string, unknown>[]): Promise<{ url: string; kept: () => unknown[] }> => {
    let kept = [...changes];
    const service = fastify();
    service.addHook('onRequest', async (request, reply) => (request.headers.authorization === `Bearer ${SECRET}` ? undefined : reply.code(403).send()));
    service.get('/directory/derived-changes', async () => ({ changes: kept.slice(0, 2) }));
    service.delete<{ Querystring: { ids: string } }>('/directory/derived-changes', async (request, reply) => {
      const journaled = request.query.ids.split(',');
      kept = kept.filter(({ id }) => typeof id !== 'string' || !journaled.includes(id));
      return reply.code(204).send();
    });
    services.push(service);
    return { url: await service.listen({ host: '127.0.0.1', port: 0 }), kept: () => kept };
  };

  it('journals each change with its holder and its cause, says which it journaled, and checks the editing sessions of their people', async () => {
    const { url, kept } = await policyServiceKeeping([
      change(1, ALICE, 'held-clearance', [], [RESTRICTED]),
      change(2, BOB, 'policies', [RESTRICTED], [UNCLASSIFIED]),
      change(3, ALICE, 'held-clearance', [RESTRICTED], []),
    ]);
    const recorded: JournalEntry[] = [];
    const checked: SubjectIdentifier[] = [];
    const journal = new DerivedClearanceJournal({
      policyService: new PolicyService(url, 'fictional-client-secret'),
      administrationSecret: SECRET,
      journal: { record: (entry) => recorded.push(entry) },
      applyClearanceChange: async (person) => {
        checked.push(person);
      },
    });

    await journal.journalChanges();

    const entry = (person: typeof ALICE, cause: string, before: object[], afterwards: object[]): JournalEntry => ({
      category: 'clearance',
      level: 'info',
      message: 'Derived clearance changed',
      documentId: null,
      fields: { policy: 'DEMO-ALLIANCE', issuer: ISSUER, subject: person.subject, cause, before, after: afterwards },
      people: [{ role: 'holder', id: person.subject, name: person.name, email: person.email }],
    });
    assert.deepEqual(recorded, [
      entry(ALICE, 'held-clearance', [], [RESTRICTED]),
      entry(BOB, 'policies', [RESTRICTED], [UNCLASSIFIED]),
      entry(ALICE, 'held-clearance', [RESTRICTED], []),
    ]);
    assert.deepEqual(kept(), []);
    assert.deepEqual(
      [...new Set(checked.map(({ issuer, subject }) => `${issuer} ${subject}`))].sort(),
      [`${ISSUER} alice`, `${ISSUER} bob`],
    );
  });
});
