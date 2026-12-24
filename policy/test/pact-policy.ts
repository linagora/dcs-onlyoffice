import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { MemoryClearanceStore } from './clearance-store.ts';
import { asClient, DEMO_ISSUER, policyServer } from './client.ts';
import { ALICE, BOB } from './large-policy.ts';

// A fictional policy, PACT, whose labels hold at least one value of Context
// (minSelection 1, at most 2) and two of Releasable To (minSelection 2), and
// whose markings replace its name: TOP SECRET carries the replacement phrase
// APEX in every language, the context value PARTNERS PACT/PARTNERS in every
// language, MISSION PACT/MISSION in English only. The context values never
// show among a marking's categories.
const PACT_SPIF = path.join(import.meta.dirname, 'fixtures', 'pact', 'pact.spif.xml');

const PACT_SETTINGS = {
  policy: { name: 'PACT', oid: '2.25.232505754085851540970076950476589271081' },
  attributeNamespace: 'pact.dcs.test',
  rollupIndicator: { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' },
};

// A folder holding the SPIF, as issued unless altered, and the settings
// beside it, with those given besides.
export async function folderWithPactSpif(altered: (spif: string) => string = (spif) => spif, settings: Record<string, unknown> = {}): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'dcs-pact-spif-'));
  await writeFile(path.join(folder, 'pact.spif.xml'), altered(await readFile(PACT_SPIF, 'utf8')));
  await writeFile(path.join(folder, 'pact.spif.json'), JSON.stringify({ ...PACT_SETTINGS, ...settings }));
  return folder;
}

// Alice is cleared up to TOP SECRET for every value; Bob up to SECRET, for
// the context value PACT and the nation XAA alone, fewer nations than a label
// holds: a clearance is no label, and minimums do not bear on it.
const CLEARANCES = [
  { person: ALICE, classification: 'TOP SECRET', categories: ['Context:PACT', 'Context:PARTNERS', 'Context:MISSION', 'Releasable To:XAA', 'Releasable To:XBB', 'Releasable To:XCC'] },
  { person: BOB, classification: 'SECRET', categories: ['Context:PACT', 'Releasable To:XAA'] },
];

// The policy service, loading the policy of that folder alone, with those
// clearances.
export async function pactPolicyServer(spifDirectory: string): Promise<FastifyInstance> {
  const seeds = await mkdtemp(path.join(tmpdir(), 'dcs-pact-seeds-'));
  const clearances = CLEARANCES.map(({ person, classification, categories }) => ({
    email: person.email,
    name: person.name,
    subject: person.id,
    policy: 'PACT',
    classification,
    categories,
    validFrom: '2026-01-01T00:00:00Z',
    validUntil: '2036-01-01T00:00:00Z',
  }));
  await writeFile(path.join(seeds, 'pact.json'), JSON.stringify({ clearances }));
  return policyServer({ spifDirectory, clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: seeds, issuer: DEMO_ISSUER } });
}

export interface LabelRequest {
  classification: string;
  categories: { tagSet: string; values: string[] }[];
}

export interface Validation {
  valid: boolean;
  errors?: string[];
  label?: { code: string; marking: { text: string } };
}

// A label of the classification given, for the nations XAA and XBB, with the
// context values given.
export function pactLabel(classification: string, ...context: string[]): LabelRequest {
  return { classification, categories: [{ tagSet: 'Context', values: context }, { tagSet: 'Releasable To', values: ['XAA', 'XBB'] }] };
}

// The policy service's validation of a label under PACT, with its marking in
// the language given.
export async function validatedUnderPact(server: FastifyInstance, label: LabelRequest, language = 'en'): Promise<Validation> {
  const response = await server.inject({ headers: asClient, method: 'POST', url: `/policies/PACT/labels/validate?lang=${language}`, payload: label });
  assert.equal(response.statusCode, 200);
  return response.json<Validation>();
}

// The marking, in the language given, of a label that is valid under PACT.
export async function markingUnderPact(server: FastifyInstance, label: LabelRequest, language: string): Promise<string> {
  const answer = await validatedUnderPact(server, label, language);
  assert.equal(answer.valid, true, JSON.stringify(answer));
  return answer.label?.marking.text ?? '';
}
