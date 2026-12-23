import type { Browser, Page } from '@playwright/test';
import { DEMO_ACCOUNTS, type DemoAccount, signInEach } from './support/accounts.ts';
import { ALICE_OUTSIDE_MISSIONS, ALLIANCE_LABELS, BOB_OUTSIDE_MISSIONS, codesOf, OUTSIDE_MISSION_CODES } from './support/demo-labels.ts';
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
// dan has none under DEMO-FR, and erin's has ended.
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

// Under DEMO-ALLIANCE, the clearance each account holds, or derives through
// the equivalences of DEMO-FR (ADR 0025), which the directory grants today:
// alice's DIFFUSION RESTREINTE released to NATO derives ALLIANCE RESTRICTED
// released to the alliance, without EYES ONLY, to which SPÉCIAL FRANCE is
// equivalent only when a label is issued; chloe's NON PROTÉGÉ derives ALLIANCE
// UNCLASSIFIED; bob holds ALLIANCE UNCLASSIFIED, which prevails over the
// clearance he would derive; dan holds his; erin's derived clearance ended
// with the one it derives from.
const ALLIANCE_CLEARANCES: { account: DemoAccount; clearance: Clearance | null }[] = [
  { account: DEMO_ACCOUNTS.alice, clearance: { classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'] } },
  { account: DEMO_ACCOUNTS.bob, clearance: { classification: 'ALLIANCE UNCLASSIFIED', categories: [] } },
  { account: DEMO_ACCOUNTS.chloe, clearance: { classification: 'ALLIANCE UNCLASSIFIED', categories: [] } },
  { account: DEMO_ACCOUNTS.dan, clearance: { classification: 'ALLIANCE RESTRICTED', categories: ['Special Handling:EYES ONLY', 'Releasable To:ALLIANCE'] } },
  { account: DEMO_ACCOUNTS.erin, clearance: null },
];

// The rollup indicator, which document labels carry: the informative category
// MORE RESTRICTIVE PORTIONS (lacv 1) of the tag set Composition (arc 3), last
// in the SPIF's order, in both demo policies.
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

// The labels of DEMO-ALLIANCE, every one of which is decided on, and those
// each account may read.
const ALLIANCE_CODES = withRollup(codesOf(Object.values(ALLIANCE_LABELS)));
const { unclassified, restricted, releasable } = ALLIANCE_LABELS;
const READABLE_UNDER_ALLIANCE: Record<string, string[]> = {
  alice: withRollup([unclassified.code, restricted.code, releasable.code]),
  bob: withRollup([unclassified.code]),
  chloe: withRollup([unclassified.code]),
  dan: ALLIANCE_CODES,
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

// The labels decided on, too many to decide on every one: those outside any
// mission's space that the demo policy's version 2 listed, a few releases to
// the nations its version 3 added, and labels in a Context value; each as an
// author gives it, and as a document label, with the rollup indicator.
const LABEL_CODES = withRollup([...OUTSIDE_MISSION_CODES, ...IN_CONTEXT]);

async function attributesOf(page: Page, code: string): Promise<string[]> {
  const policy = code.split(':')[0] ?? '';
  return arrayField(await callPolicy(page, `/policies/${policy}/labels/attributes`, { code }), 'attributes').map(String);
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
    const policy = code.split(':')[0] ?? '';
    if (field(await callPolicy(page, `/policies/${policy}/access-decision`, { code, clearance }), 'granted') === true) {
      readable.push(code);
    }
  }
  return readable.sort();
}

// What OpenTDF and the policy service let each account read of those labels,
// once every account has signed in.
async function readableForBoth(
  page: Page,
  browser: Browser,
  clearances: { account: DemoAccount; clearance: Clearance | null }[],
  codes: string[],
): Promise<{ opentdf: Record<string, string[]>; policy: Record<string, string[]> }> {
  // OpenTDF finds a clearance by the subject that a sign-in attaches it to.
  await signInEach(browser, clearances.map(({ account }) => account));
  const attributes = new Map<string, string[]>();
  for (const code of codes) {
    attributes.set(code, await attributesOf(page, code));
  }
  const opentdf: Record<string, string[]> = {};
  const policy: Record<string, string[]> = {};
  for (const { account, clearance } of clearances) {
    opentdf[account.login] = await readableForOpentdf(page, account, attributes);
    policy[account.login] = await readableForPolicy(page, clearance, codes);
  }
  return { opentdf, policy };
}

test("OpenTDF's decision is the security policy's access decision for every account, on labels of every kind", async ({ page, browser }) => {
  const { opentdf, policy } = await readableForBoth(page, browser, CLEARANCES, LABEL_CODES);

  expect(opentdf).toEqual(policy);
  expect(keptOf(policy, (code) => !/\/4\./.test(code))).toEqual(READABLE_OUTSIDE_MISSIONS);
  expect(keptOf(policy, (code) => IN_CONTEXT.includes(code))).toEqual(READABLE_IN_CONTEXT);
});

// OpenTDF reads the clearances derived through equivalences beside those held
// (ADR 0025).
test("OpenTDF's decision is the security policy's access decision on the alliance's labels, under clearances held or derived", async ({ page, browser }) => {
  const { opentdf, policy } = await readableForBoth(page, browser, ALLIANCE_CLEARANCES, ALLIANCE_CODES);

  expect(opentdf).toEqual(policy);
  expect(policy).toEqual(READABLE_UNDER_ALLIANCE);
});
