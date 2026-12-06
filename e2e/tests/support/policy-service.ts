import type { Page } from '@playwright/test';
import { browserFetch } from './documents.ts';
import { arrayField, field, stringField } from './json.ts';

// What the policy service answers a signed-in person through the portal's
// relay, as the labelling panel and the upload page ask it. Nothing here reads
// the deployment's settings, deploy/.env included: a hosted stack's keys and
// policy are not there, and the demo's replay runs on one too.

// The public keys, as PEM, that check the label assertions the label authority
// signs: its signing key's first, then those of its previous signing
// certificates, which signed what was sealed before a change of key.
export async function labelAuthorityKeys(page: Page): Promise<string[]> {
  const body = await relayed(page, '/api/policy/labels/assertion-keys');
  const keys = arrayField(body, 'keys')
    .filter((key) => field(key, 'alg') === 'ES256')
    .flatMap((key) => stringField(key, 'publicKey') ?? []);
  if (keys.length === 0) {
    throw new Error('The policy service published no ES256 key of the label authority');
  }
  return keys;
}

// The marking of the label that an ADatP-4774 originator label designates, in
// the language the policy service renders markings in, and the colour of its
// classification, if the security policy gives one.
export async function markingOfLabel(page: Page, labelXml: string): Promise<{ text: string; color: string | null }> {
  const body = await relayed(page, '/api/policy/labels/parse', { xml: labelXml });
  const marking = field(field(body, 'label'), 'marking');
  const text = stringField(marking, 'text');
  if (text === null) {
    throw new Error('The policy service gave no marking for the label');
  }
  return { text, color: stringField(marking, 'color') };
}

// A path of the relay, asked with POST when given a body, else with GET.
async function relayed(page: Page, path: string, body: unknown = null): Promise<unknown> {
  const response = await browserFetch(page, path, body === null ? 'GET' : 'POST', body);
  if (response.status !== 200) {
    throw new Error(`${path} answered ${response.status}`);
  }
  return JSON.parse(response.body.toString('utf8'));
}
