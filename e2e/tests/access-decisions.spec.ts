import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, type DemoAccount, signInEach } from './support/accounts.ts';
import { ALICE_OUTSIDE_MISSIONS, BOB_OUTSIDE_MISSIONS, codesOf } from './support/demo-labels.ts';
import { expect, test } from './support/fixtures.ts';
import { arrayField, field } from './support/json.ts';
import { callPlatform, requestAccessToken } from './support/opentdf.ts';

const GET_DECISIONS = 'authorization.v2.AuthorizationService/GetDecisionMultiResource';

interface Clearance {
  classification: string;
  categories: string[];
}

// The policy service decides for the clearance it is given, while OpenTDF reads
// the clearance directory: the test gives each account's clearance in the demo
// seed (deploy/directory/seeds/demo.json) as the directory grants it today.
// dan has none, and erin's has ended.
const CLEARANCES: { account: DemoAccount; clearance: Clearance | null }[] = [
  {
    account: DEMO_ACCOUNTS.alice,
    clearance: {
      classification: 'DIFFUSION RESTREINTE',
      categories: ['Special Handling:SPECIAL FRANCE', 'Context:NATIONAL', 'Context:NORTHWIND 26', 'Releasable To:NATO', 'Releasable To:FRA'],
    },
  },
  {
    account: DEMO_ACCOUNTS.bob,
    clearance: { classification: 'DIFFUSION RESTREINTE', categories: ['Context:NORTHWIND 26', 'Releasable To:NATO', 'Releasable To:GBR'] },
  },
  { account: DEMO_ACCOUNTS.chloe, clearance: { classification: 'NON PROTEGE', categories: [] } },
  { account: DEMO_ACCOUNTS.dan, clearance: null },
  { account: DEMO_ACCOUNTS.erin, clearance: null },
];

// The rollup indicator, which document labels carry: the informative category
// MORE RESTRICTIVE PORTIONS (lacv 1) of the tag set Composition (arc 3), last
// in the SPIF's order.
const ROLLUP_INDICATOR = '/3.1';

// With the rollup indicator too, which grants and refuses nothing.
function withRollup(codes: string[]): string[] {
  return [...codes, ...codes.map((code) => `${code}${ROLLUP_INDICATOR}`)].sort();
}

// The labels outside any mission's space, which hold no value of Context
// (arc 4), that each account may read, by code.
const READABLE_OUTSIDE_MISSIONS: Record<string, string[]> = {
  alice: withRollup(codesOf(ALICE_OUTSIDE_MISSIONS)),
  bob: withRollup(codesOf(BOB_OUTSIDE_MISSIONS)),
  chloe: withRollup(['DEMO-FR:1']),
  dan: [],
  erin: [],
};

// Labels in a Context value: NORTHWIND 26 alone at NON PROTÉGÉ, NATIONAL,
// NORTHWIND 26 or SOUTHERN CROSS 27 at DIFFUSION RESTREINTE, NATIONAL with
// SPÉCIAL FRANCE, and NORTHWIND 26 released to GBR, or to FRA and GBR.
const IN_CONTEXT = ['DEMO-FR:1/4.2', 'DEMO-FR:2/4.1', 'DEMO-FR:2/4.2', 'DEMO-FR:2/4.3', 'DEMO-FR:2/1.1/4.1', 'DEMO-FR:2/4.2/2.3', 'DEMO-FR:2/4.2/2.2+3'];
// Those each account may read: a value of Context and one of Releasable To
// that the label holds is enough, as for any permissive tag set.
const READABLE_IN_CONTEXT: Record<string, string[]> = {
  alice: ['DEMO-FR:1/4.2', 'DEMO-FR:2/1.1/4.1', 'DEMO-FR:2/4.1', 'DEMO-FR:2/4.2', 'DEMO-FR:2/4.2/2.2+3'],
  bob: ['DEMO-FR:1/4.2', 'DEMO-FR:2/4.2', 'DEMO-FR:2/4.2/2.2+3', 'DEMO-FR:2/4.2/2.3'],
  chloe: [],
  dan: [],
  erin: [],
};

// Of each account's readable codes, those that `keep` keeps.
function keptOf(readable: Record<string, string[]>, keep: (code: string) => boolean): Record<string, string[]> {
  return Object.fromEntries(Object.entries(readable).map(([login, codes]) => [login, codes.filter(keep)]));
}

// Calls the policy service through the portal's relay, as the plugin does.
async function callPolicy(page: Page, path: string, body: unknown = null): Promise<unknown> {
  const answer = await page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(`/api/policy${path}`, {
        method: body === null ? 'GET' : 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: body === null ? null : JSON.stringify(body),
      });
      const json: unknown = await response.json();
      return { status: response.status, body: json };
    },
    { path, body },
  );
  expect(answer.status).toBe(200);
  return answer.body;
}

// Every valid label: those offered to authors, and the same as document labels.
async function labelCodes(page: Page): Promise<string[]> {
  const answer = await callPolicy(page, '/policies/DEMO-FR/labels');
  const offered = (Array.isArray(answer) ? answer : []).map((label: unknown) => String(field(label, 'code')));
  return [...offered, ...offered.map((code) => `${code}${ROLLUP_INDICATOR}`)];
}

async function attributesOf(page: Page, code: string): Promise<string[]> {
  return arrayField(await callPolicy(page, '/policies/DEMO-FR/labels/attributes', { code }), 'attributes').map(String);
}

// The labels OpenTDF lets the account read, asked with the account's own token.
async function readableForOpentdf(page: Page, account: DemoAccount, attributes: Map<string, string[]>): Promise<string[]> {
  const token = await requestAccessToken(page, account);
  const answer = await callPlatform(page, GET_DECISIONS, token, {
    entityIdentifier: { withRequestToken: true },
    action: { name: 'read' },
    resources: [...attributes].map(([code, fqns]) => ({ ephemeralId: code, attributeValues: { fqns } })),
  });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return arrayField(answer.body, 'resourceDecisions')
    .filter((decision) => field(decision, 'decision') === 'DECISION_PERMIT')
    .map((decision) => String(field(decision, 'ephemeralResourceId')))
    .sort();
}

async function readableForPolicy(page: Page, clearance: Clearance | null, codes: string[]): Promise<string[]> {
  const readable: string[] = [];
  for (const code of codes) {
    if (field(await callPolicy(page, '/policies/DEMO-FR/access-decision', { code, clearance }), 'granted') === true) {
      readable.push(code);
    }
  }
  return readable.sort();
}

test("OpenTDF's decision is the security policy's access decision for every account and label", async ({ page, browser }) => {
  // OpenTDF finds a clearance by the subject that a sign-in attaches it to.
  await signInEach(browser, CLEARANCES.map(({ account }) => account));
  const codes = await labelCodes(page);
  const attributes = new Map<string, string[]>();
  for (const code of codes) {
    attributes.set(code, await attributesOf(page, code));
  }
  const opentdf: Record<string, string[]> = {};
  const policy: Record<string, string[]> = {};

  for (const { account, clearance } of CLEARANCES) {
    opentdf[account.login] = await readableForOpentdf(page, account, attributes);
    policy[account.login] = await readableForPolicy(page, clearance, codes);
  }

  expect(opentdf).toEqual(policy);
  expect(keptOf(policy, (code) => !/\/4\./.test(code))).toEqual(READABLE_OUTSIDE_MISSIONS);
  expect(keptOf(policy, (code) => IN_CONTEXT.includes(code))).toEqual(READABLE_IN_CONTEXT);
});
