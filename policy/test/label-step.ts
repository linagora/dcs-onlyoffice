import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { type Person, relayHeaders } from './client.ts';

// What the tests of labels chosen step by step share: the question the panel
// asks at each step, and the answer in a form a test can quote.

interface Reason {
  rule: string;
  by: string | null;
  count?: number;
}

interface Refusal {
  rule: string;
  classification?: string;
  values?: string[];
  count?: number;
}

export interface Choices {
  classification: string | null;
  categories: { tagSet: string; values: string[] }[];
}

export interface Step {
  choices: Choices;
  classifications: { name: string; marking: string; refusal: Refusal | null }[];
  tagSets: {
    name: string;
    single: boolean;
    mayBeEmpty: boolean;
    categories: { name: string; marking: string; chosen: boolean; fixed: Reason | null; refusal: Refusal | null }[];
  }[];
  dropped: string[];
  missing: (Reason & { tagSet: string | null; values: string[] })[];
  label: { code: string; marking: { text: string } } | null;
  readable: boolean;
  raisingOnly: boolean;
}

// Who asks, of which policy, for which part of a document, or for the base
// label of an uploaded file, in the space of a mission when given.
export interface Asked {
  person: Person;
  administrator?: boolean;
  policy: string;
  role: 'base' | 'portion' | 'upload';
  current?: string | null;
  mission?: string;
  lang?: string;
}

// The choice of a classification and of categories, each written
// "<tag set>:<category>".
export function choosing(classification: string | null, ...categories: string[]): Choices {
  const chosen: Choices['categories'] = [];
  for (const category of categories) {
    const [tagSet = '', value = ''] = category.split(':');
    const group = chosen.find((existing) => existing.tagSet === tagSet);
    if (group === undefined) {
      chosen.push({ tagSet, values: [value] });
    } else {
      group.values.push(value);
    }
  }
  return { classification, categories: chosen };
}

// The service's answer to a step, whatever its status.
export async function askedStep(server: FastifyInstance, asked: Asked, choices: unknown): Promise<{ status: number; body: unknown }> {
  const query = new URLSearchParams({ ...(asked.mission === undefined ? {} : { mission: asked.mission }), ...(asked.lang === undefined ? {} : { lang: asked.lang }) });
  const response = await server.inject({
    method: 'POST',
    url: `/policies/${asked.policy}/labels/steps?${query.toString()}`,
    headers: { ...relayHeaders(asked.person), ...(asked.administrator === true ? { 'x-user-groups': 'dcs-maquette-admin' } : {}) },
    payload: { role: asked.role, current: asked.current ?? null, choices },
  });
  return { status: response.statusCode, body: response.json() };
}

export async function stepOf(server: FastifyInstance, asked: Asked, choices: Choices | null): Promise<Step> {
  const { status, body } = await askedStep(server, asked, choices);
  assert.equal(status, 200, JSON.stringify(body));
  return body as Step; // SAFETY: the service's answer to a step; each test compares the fields it names
}

// A question on whole labels: for which purpose, instead of which label in
// force, in the space of a mission when given.
export interface OfferQuestion {
  role: Asked['role'];
  current?: string | null;
  mission?: string;
}

// The service's answer on whole labels, whatever its status.
export async function askedOffer(server: FastifyInstance, asked: Asked, codes: unknown): Promise<{ status: number; body: unknown }> {
  const headers = { ...relayHeaders(asked.person), ...(asked.administrator === true ? { 'x-user-groups': 'dcs-maquette-admin' } : {}) };
  return offerAnswer(server, asked.policy, asked, headers, codes);
}

async function offerAnswer(server: FastifyInstance, policy: string, question: OfferQuestion, headers: Record<string, string>, codes: unknown): Promise<{ status: number; body: unknown }> {
  const query = new URLSearchParams(question.mission === undefined ? {} : { mission: question.mission });
  const response = await server.inject({
    method: 'POST',
    url: `/policies/${policy}/labels/offered?${query.toString()}`,
    headers,
    payload: { role: question.role, current: question.current ?? null, codes },
  });
  return { status: response.statusCode, body: response.json() };
}

// Whether the service offers each label, by its code, in a 200 answer.
function offeredFlags({ status, body }: { status: number; body: unknown }): boolean[] {
  assert.equal(status, 200, JSON.stringify(body));
  const { offered } = body as { offered: boolean[] }; // SAFETY: the service's answer on whole labels, one flag for each code
  return offered;
}

// Those of the codes given whose labels the person may give in answer to the
// question.
export async function offeredAmong(server: FastifyInstance, asked: Asked, codes: readonly string[]): Promise<string[]> {
  const offered = offeredFlags(await askedOffer(server, asked, codes));
  return codes.filter((_code, index) => offered[index] === true);
}

// A label of a policy as the service lists it.
export interface ListedLabel {
  code: string;
  classification: string;
  categories: { tagSet: string; values: string[] }[];
}

// The labels of a policy small enough to list them that the rules on whole
// labels offer for a question, asked with those headers, in the order of
// the list.
export async function offeredLabels(server: FastifyInstance, policy: string, question: OfferQuestion, headers: Record<string, string>): Promise<ListedLabel[]> {
  const listed = await server.inject({ method: 'GET', url: `/policies/${policy}/labels`, headers });
  assert.equal(listed.statusCode, 200, listed.body);
  const labels = listed.json() as ListedLabel[]; // SAFETY: the service's list of labels; each test compares the fields it names
  const offered = offeredFlags(await offerAnswer(server, policy, question, headers, labels.map(({ code }) => code)));
  return labels.filter((_label, index) => offered[index] === true);
}

// Their codes.
export async function offeredCodes(server: FastifyInstance, policy: string, question: OfferQuestion, headers: Record<string, string>): Promise<string[]> {
  return (await offeredLabels(server, policy, question, headers)).map(({ code }) => code);
}

// The classifications a step shows, those it refuses with their rule.
export function classificationsOf(step: Step): string[] {
  return step.classifications.map(({ name, refusal }) => `${name}${refusalText(refusal)}`);
}

// The categories a step shows, by tag set: the chosen ones between brackets,
// with why when the author may not remove them, and the refused ones with the
// rule they break.
export function categoriesOf(step: Step): Record<string, string[]> {
  return Object.fromEntries(
    step.tagSets.map(({ name, categories }) => [
      name,
      categories.map((category) => {
        const shown = category.chosen ? `[${category.name}]` : category.name;
        return `${shown}${category.fixed === null ? '' : ` ${reasonText(category.fixed)}`}${refusalText(category.refusal)}`;
      }),
    ]),
  );
}

// What a step still asks for: why, and the values among which to choose.
export function missingOf(step: Step): string[] {
  return step.missing.map(({ values, ...reason }) => `${reasonText(reason)}: ${values.join(' or ')}`);
}

function reasonText({ rule, by, count }: Reason): string {
  const counted = count === undefined ? rule : `${rule} ${count}`;
  return by === null ? counted : `${counted} by ${by}`;
}

function refusalText(refusal: Refusal | null): string {
  if (refusal === null) {
    return '';
  }
  const detail = refusal.classification ?? refusal.values?.join(' and ') ?? refusal.count;
  return `, ${refusal.rule}${detail === undefined ? '' : ` ${detail}`}`;
}
