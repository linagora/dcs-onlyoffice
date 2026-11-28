import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildPolicyServer } from '../src/server.ts';
import { MemoryClearanceStore } from './clearance-store.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const DEMO_SEEDS = path.join(import.meta.dirname, '..', '..', 'deploy', 'directory', 'seeds');
const SECRET = 'fictional-label-assertion-secret';
const NOW = new Date('2026-09-28T09:00:00.000Z');
const LABEL_SCHEMA = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';

// Codes of the demo SPIF's labels.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const SPECIAL_FRANCE = 'DEMO-FR:2/1.1';

// The demo seed's people, as the portal's relay names them. Alice may read
// SPECIAL FRANCE, Bob may not.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const BOB = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };
type Person = typeof ALICE;

interface Assertion {
  id: string;
  type: string;
  scope: string;
  appliesToState: string;
  statement: { format: string; schema: string; value: string };
}

function identity(person: Person): Record<string, string> {
  return {
    'x-user-id': encodeURIComponent(person.id),
    'x-user-name': encodeURIComponent(person.name),
    'x-user-email': encodeURIComponent(person.email),
  };
}

// The label assertion the panel puts in an envelope.
function labelAssertion(labelXml: string): Assertion {
  return { id: 'portion-label', type: 'handling', scope: 'tdo', appliesToState: 'unencrypted', statement: { format: 'xml', schema: LABEL_SCHEMA, value: labelXml } };
}

// RFC 8785 for the JSON an assertion holds, objects and strings: members in
// the order of their names' UTF-16 code units.
function canonicalJson(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), 'expected an object or a string');
  const members = Object.entries(value).sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));
  return `{${members.map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`).join(',')}}`;
}

function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

interface Payload {
  assertionHash: string;
  assertionSig: string;
}

interface SigningInputChanges {
  header?: string;
  aggregateHash?: Buffer;
  change?: (payload: Payload) => Record<string, string>;
}

// The signing input the OpenTDF SDK (4.3.0) writes for an assertion's binding:
// the JWS header and a payload holding the assertion's hash, and the
// envelope's aggregate hash followed by that hash, which `change` may alter.
function signingInputOf(assertion: Assertion, { header = '{"alg":"ES256"}', aggregateHash = randomBytes(32), change = (payload) => ({ ...payload }) }: SigningInputChanges = {}): string {
  const assertionHash = createHash('sha256').update(canonicalJson(assertion)).digest('hex');
  const assertionSig = Buffer.concat([aggregateHash, Buffer.from(assertionHash, 'hex')]).toString('base64');
  return `${base64url(header)}.${base64url(JSON.stringify(change({ assertionHash, assertionSig })))}`;
}

describe('the signature of portion label assertions', () => {
  let server: FastifyInstance;
  let keys = '';
  let certificate = '';

  before(async () => {
    keys = await mkdtemp(path.join(tmpdir(), 'assertion-keys-'));
    for (const { name, curve } of [
      { name: 'signer', curve: 'prime256v1' },
      { name: 'p384-signer', curve: 'secp384r1' },
    ]) {
      execFileSync('openssl', ['ecparam', '-name', curve, '-genkey', '-noout', '-out', path.join(keys, `${name}.key`)]);
      execFileSync('openssl', ['req', '-new', '-x509', '-key', path.join(keys, `${name}.key`), '-out', path.join(keys, `${name}.pem`), '-days', '30', '-subj', `/CN=Fictional ${name}`]);
    }
    certificate = await readFile(path.join(keys, 'signer.pem'), 'utf8');
    server = await signingServer('signer');
  });

  after(async () => {
    await server.close();
    await rm(keys, { recursive: true, force: true });
  });

  async function signingServer(name: string): Promise<FastifyInstance> {
    return buildPolicyServer({
      spifDirectory: DEMO_SPIFS,
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: DEMO_SEEDS },
      bindingSignature: {
        secret: SECRET,
        signer: { privateKey: await readFile(path.join(keys, `${name}.key`), 'utf8'), certificate: await readFile(path.join(keys, `${name}.pem`), 'utf8') },
      },
      now: () => NOW,
    });
  }

  // The ADatP-4774 XML of a label, which names the caller as its originator.
  async function labelXmlFor(person: Person, code: string): Promise<string> {
    const response = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/labels/adatp4774', headers: identity(person), payload: { code } });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    assert.ok(typeof body === 'object' && body !== null && 'xml' in body && typeof body.xml === 'string', 'expected an answer with XML');
    return body.xml;
  }

  async function askSignature(person: Person | null, body: object) {
    return server.inject({ method: 'POST', url: '/labels/assertion-signature', headers: person === null ? {} : identity(person), payload: body });
  }

  it('signs the binding of a label its originator may read, with the binding key, as an ES256 JWS', async () => {
    const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE));
    const signingInput = signingInputOf(assertion);

    const response = await askSignature(ALICE, { assertion, signingInput });

    assert.equal(response.statusCode, 200);
    const signature = Buffer.from(response.json<{ signature: string }>().signature, 'base64url');
    // R || S, 32 bytes each (RFC 7518, section 3.4).
    assert.equal(signature.length, 64);
    assert.ok(verify('sha256', Buffer.from(signingInput), { key: certificate, dsaEncoding: 'ieee-p1363' }, signature));
  });

  it("gives the public key of the binding key's certificate", async () => {
    const response = await server.inject({ method: 'GET', url: '/labels/assertion-key' });

    assert.equal(response.statusCode, 200);
    const publicKey = execFileSync('openssl', ['x509', '-in', path.join(keys, 'signer.pem'), '-noout', '-pubkey'], { encoding: 'utf8' });
    assert.deepEqual(response.json(), { alg: 'ES256', publicKey });
  });

  it('refuses a header that names a key, or another algorithm', async () => {
    const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE));
    const jwk = '{"alg":"ES256","jwk":{"kty":"EC","crv":"P-256","x":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU","y":"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"}}';

    for (const header of [jwk, '{"alg":"HS256"}', '{"alg":"ES256","crit":["b64"],"b64":false}', '{ "alg": "ES256" }']) {
      const response = await askSignature(ALICE, { assertion, signingInput: signingInputOf(assertion, { header }) });
      assert.equal(response.statusCode, 422, header);
    }
  });

  it('refuses a payload that does not hash the assertion, or that holds anything else', async () => {
    const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE));
    const otherLabel = labelAssertion(await labelXmlFor(ALICE, DIFFUSION_RESTREINTE));
    const signingInputs = [
      // Hashed for another label.
      signingInputOf(otherLabel),
      // An assertionSig without the aggregate hash, or ending with another hash.
      signingInputOf(assertion, { aggregateHash: Buffer.alloc(0) }),
      signingInputOf(assertion, { change: ({ assertionHash }) => ({ assertionHash, assertionSig: randomBytes(64).toString('base64') }) }),
      // Fields the SDK does not write, or in another order.
      signingInputOf(assertion, { change: (payload) => ({ ...payload, exp: '4102444800' }) }),
      signingInputOf(assertion, { change: ({ assertionHash, assertionSig }) => ({ assertionSig, assertionHash }) }),
    ];

    for (const signingInput of signingInputs) {
      const response = await askSignature(ALICE, { assertion, signingInput });
      assert.equal(response.statusCode, 422, signingInput);
    }
  });

  it('refuses any assertion but the portion label one, as the panel writes it', async () => {
    const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE));
    const others = [
      { ...assertion, id: 'other-label' },
      { ...assertion, appliesToState: 'encrypted' },
      { ...assertion, statement: { ...assertion.statement, format: 'json' } },
      { ...assertion, binding: { method: 'jws', signature: '' } },
    ];

    for (const other of others) {
      const response = await askSignature(ALICE, { assertion: other, signingInput: signingInputOf(other) });
      assert.equal(response.statusCode, 400, JSON.stringify(other));
    }
  });

  it('refuses a statement that is no valid originator label', async () => {
    const assertion = labelAssertion('<label>DIFFUSION RESTREINTE</label>');

    const response = await askSignature(ALICE, { assertion, signingInput: signingInputOf(assertion) });

    assert.equal(response.statusCode, 422);
  });

  it('refuses a label that names someone else as its originator, or a caller without a name', async () => {
    const assertion = labelAssertion(await labelXmlFor(BOB, DIFFUSION_RESTREINTE));

    for (const caller of [ALICE, null]) {
      const response = await askSignature(caller, { assertion, signingInput: signingInputOf(assertion) });
      assert.equal(response.statusCode, 403, caller?.id ?? 'no caller');
    }
  });

  it("refuses a label the originator's clearance does not let them read", async () => {
    const assertion = labelAssertion(await labelXmlFor(BOB, SPECIAL_FRANCE));

    const response = await askSignature(BOB, { assertion, signingInput: signingInputOf(assertion) });

    assert.equal(response.statusCode, 403);
  });

  it('does not start with a binding key that ES256 cannot use', async () => {
    await assert.rejects(signingServer('p384-signer'), /EC P-256/);
  });
});
