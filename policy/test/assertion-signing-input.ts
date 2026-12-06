import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

// The schema of the statement of a label assertion: STANAG 4774's.
export const LABEL_SCHEMA = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';

export interface Assertion {
  id: string;
  type: string;
  scope: string;
  appliesToState: string;
  statement: { format: string; schema: string; value: string };
}

// RFC 8785 for the JSON an assertion holds, objects and strings: members in
// the order of their names' UTF-16 code units.
export function canonicalJson(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'expected an object or a string');
  const members = Object.entries(value).sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));
  return `{${members.map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`).join(',')}}`;
}

export function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

export interface Payload {
  assertionHash: string;
  assertionSig: string;
}

export interface SigningInputChanges {
  header?: string;
  aggregateHash?: Buffer;
  change?: (payload: Payload) => Record<string, string>;
}

// The signing input the OpenTDF SDK (4.3.0) writes for an assertion's binding:
// the JWS header and a payload holding the assertion's hash, and the
// envelope's aggregate hash followed by that hash, which `change` may alter.
export function signingInputOf(assertion: Assertion, { header = '{"alg":"ES256"}', aggregateHash = randomBytes(32), change = (payload) => ({ ...payload }) }: SigningInputChanges = {}): string {
  const assertionHash = createHash('sha256').update(canonicalJson(assertion)).digest('hex');
  const assertionSig = Buffer.concat([aggregateHash, Buffer.from(assertionHash, 'hex')]).toString('base64');
  return `${base64url(header)}.${base64url(JSON.stringify(change({ assertionHash, assertionSig })))}`;
}
