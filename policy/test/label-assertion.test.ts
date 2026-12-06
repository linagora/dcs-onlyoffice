import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { BindingSigner } from '../src/binding-signature.ts';
import { buildPolicyServer } from '../src/server.ts';
import { type Authority, authority, DAY_MS, issued, NOW, revocationList, type Signer } from './certificates.ts';
import { MemoryClearanceStore } from './clearance-store.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const DEMO_SEEDS = path.join(import.meta.dirname, '..', '..', 'deploy', 'directory', 'seeds');
const SECRET = 'fictional-label-assertion-secret';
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

// The label assertion the panel puts in an envelope, in the statement format
// it writes, xml-structured, or in xml, which panels wrote before.
function labelAssertion(labelXml: string, format: 'xml-structured' | 'xml' = 'xml-structured'): Assertion {
  return { id: 'portion-label', type: 'handling', scope: 'tdo', appliesToState: 'unencrypted', statement: { format, schema: LABEL_SCHEMA, value: labelXml } };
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

// The binding settings of a policy service besides its key, its certificate
// and its secret.
interface BindingSettings {
  trustAnchors?: string;
  revocationLists?: string;
  previousCertificates?: string;
}

// What a policy service publishes as the keys that check the bindings it
// signs, and what it logs of the previous signing certificates it sets aside.
interface Started {
  keys: unknown;
  setAside: unknown[];
}

const SET_ASIDE_FIELDS = ['position', 'subject', 'serialNumber', 'reason'];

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

  // A policy service that signs bindings with that key and certificate, given
  // these other binding settings, and that writes its log lines to `logLines`
  // when given them.
  async function policyService(signer: BindingSigner, settings: BindingSettings = {}, logLines: string[] | null = null): Promise<FastifyInstance> {
    return buildPolicyServer({
      spifDirectory: DEMO_SPIFS,
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: DEMO_SEEDS },
      bindingSignature: { secret: SECRET, signer, ...settings },
      now: () => NOW,
      logger: logLines === null ? false : { stream: { write: (line) => logLines.push(line) } },
    });
  }

  async function signingServer(name: string): Promise<FastifyInstance> {
    return policyService({ privateKey: await readFile(path.join(keys, `${name}.key`), 'utf8'), certificate: await readFile(path.join(keys, `${name}.pem`), 'utf8') });
  }

  // The ADatP-4774 XML of a label, which names the caller as its originator.
  async function labelXmlFor(person: Person, code: string): Promise<string> {
    const response = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/labels/adatp4774', headers: identity(person), payload: { code } });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    assert.ok(typeof body === 'object' && body !== null && 'xml' in body && typeof body.xml === 'string', 'expected an answer with XML');
    return body.xml;
  }

  async function askSignature(person: Person | null, body: object, service: FastifyInstance = server) {
    return service.inject({ method: 'POST', url: '/labels/assertion-signature', headers: person === null ? {} : identity(person), payload: body });
  }

  // In xml-structured, as the panel writes it, or in xml, as a panel opened
  // before xml-structured still does.
  it('signs the binding of a label its originator may read, with the binding key, as an ES256 JWS, in either statement format', async () => {
    for (const format of ['xml-structured', 'xml'] as const) {
      const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE), format);
      const signingInput = signingInputOf(assertion);

      const response = await askSignature(ALICE, { assertion, signingInput });

      assert.equal(response.statusCode, 200, format);
      const signature = Buffer.from(response.json<{ signature: string }>().signature, 'base64url');
      // R || S, 32 bytes each (RFC 7518, section 3.4).
      assert.equal(signature.length, 64, format);
      assert.ok(verify('sha256', Buffer.from(signingInput), { key: certificate, dsaEncoding: 'ieee-p1363' }, signature), format);
    }
  });

  it("gives the public key of the binding key's certificate, alone without previous signing certificates", async () => {
    const response = await server.inject({ method: 'GET', url: '/labels/assertion-keys' });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { keys: [{ alg: 'ES256', publicKey: publicKeyOf(certificate) }] });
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
    const otherFormat = labelAssertion(assertion.statement.value, 'xml');
    const signingInputs = [
      // Hashed for another label, or for the same label in the other format.
      signingInputOf(otherLabel),
      signingInputOf(otherFormat),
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
    // The other way round: an assertion in xml, hashed in xml-structured.
    const response = await askSignature(ALICE, { assertion: otherFormat, signingInput: signingInputOf(assertion) });
    assert.equal(response.statusCode, 422);
  });

  it('refuses any assertion but the portion label one, as the panel writes it', async () => {
    const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE));
    const others = [
      { ...assertion, id: 'other-label' },
      { ...assertion, appliesToState: 'encrypted' },
      { ...assertion, statement: { ...assertion.statement, format: 'json' } },
      { ...assertion, statement: { ...assertion.statement, format: 'json-structured' } },
      { ...assertion, statement: { ...assertion.statement, format: 'string' } },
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

  describe('after a change of signing key', () => {
    let demo: Authority;
    let other: Authority;
    let current: Signer;

    before(async () => {
      demo = await authority('Fictional demo signing authority');
      other = await authority('Fictional other authority');
      current = await issued(demo, '10');
    });

    // What a policy service that signs with the current certificate, which
    // the demo authority issued, and that trusts the demo authority unless
    // told otherwise, publishes and logs when it starts with these settings.
    async function startedWith(settings: BindingSettings): Promise<Started> {
      const logLines: string[] = [];
      const service = await policyService(current, { trustAnchors: demo.pem, ...settings }, logLines);
      try {
        const response = await service.inject({ method: 'GET', url: '/labels/assertion-keys' });
        assert.equal(response.statusCode, 200);
        return { keys: response.json(), setAside: setAsideIn(logLines) };
      } finally {
        await service.close();
      }
    }

    // The answer that gives the keys of these certificates, in this order.
    function keysOf(...signers: Signer[]): unknown {
      return { keys: signers.map((signer) => ({ alg: 'ES256', publicKey: publicKeyOf(signer.certificate) })) };
    }

    it("gives the current certificate's key first, then those of the previous signing certificates, in their order", async () => {
      const [first, second] = [await issued(demo, '11'), await issued(demo, '12')];

      assert.deepEqual(await startedWith({ previousCertificates: `${first.certificate}${second.certificate}` }), {
        keys: keysOf(current, first, second),
        setAside: [],
      });
    });

    it('sets aside, with a log line, a previous signing certificate that no configured authority issued', async () => {
      const [foreign, kept] = [await issued(other, '21'), await issued(demo, '22')];

      assert.deepEqual(await startedWith({ previousCertificates: `${foreign.certificate}${kept.certificate}` }), {
        keys: keysOf(current, kept),
        setAside: [{ position: 1, subject: 'CN=Fictional binding signer 21', serialNumber: '21', reason: 'No trusted authority issued it' }],
      });
    });

    it('sets aside, with a log line, a previous signing certificate that a configured list revokes', async () => {
      const [revoked, kept] = [await issued(demo, '31'), await issued(demo, '32')];
      const revocationLists = await revocationList(demo, [revoked.serialNumber]);

      assert.deepEqual(await startedWith({ previousCertificates: `${revoked.certificate}${kept.certificate}`, revocationLists }), {
        keys: keysOf(current, kept),
        setAside: [{ position: 1, subject: 'CN=Fictional binding signer 31', serialNumber: '31', reason: 'A binding revocation list revokes it' }],
      });
    });

    it('sets every previous signing certificate aside without trust anchors, with a log line each', async () => {
      const [first, second] = [await issued(demo, '41'), await issued(demo, '42')];

      assert.deepEqual(await startedWith({ previousCertificates: `${first.certificate}${second.certificate}`, trustAnchors: '' }), {
        keys: keysOf(current),
        setAside: [
          { position: 1, subject: 'CN=Fictional binding signer 41', serialNumber: '41', reason: 'No certificate authority is trusted to have issued it' },
          { position: 2, subject: 'CN=Fictional binding signer 42', serialNumber: '42', reason: 'No certificate authority is trusted to have issued it' },
        ],
      });
    });

    it('keeps an expired previous signing certificate, since a binding carries no signing time', async () => {
      const expired = await issued(demo, '51', { notBefore: new Date(NOW.getTime() - 400 * DAY_MS), notAfter: new Date(NOW.getTime() - 30 * DAY_MS) });

      assert.deepEqual(await startedWith({ previousCertificates: expired.certificate }), { keys: keysOf(current, expired), setAside: [] });
    });

    it('starts, setting aside with a log line a previous signing certificate that cannot be read or whose key ES256 cannot use', async () => {
      const [p384, kept] = [await issued(demo, '61', { namedCurve: 'P-384' }), await issued(demo, '62')];
      const unreadable = '-----BEGIN CERTIFICATE-----\nbm90IGEgY2VydGlmaWNhdGU=\n-----END CERTIFICATE-----\n';

      assert.deepEqual(await startedWith({ previousCertificates: `${unreadable}${p384.certificate}${kept.certificate}` }), {
        keys: keysOf(current, kept),
        setAside: [
          { position: 1, subject: null, serialNumber: null, reason: 'It cannot be read' },
          { position: 2, subject: 'CN=Fictional binding signer 61', serialNumber: '61', reason: 'Its key is not an EC P-256 key, which ES256 needs' },
        ],
      });
      assert.deepEqual(await startedWith({ previousCertificates: 'not a certificate' }), {
        keys: keysOf(current),
        setAside: [{ position: 1, subject: null, serialNumber: null, reason: 'It cannot be read' }],
      });
    });

    it('signs bindings with the current key alone', async () => {
      const previous = await issued(demo, '71');
      const service = await policyService(current, { trustAnchors: demo.pem, previousCertificates: previous.certificate });
      const assertion = labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE));
      const signingInput = signingInputOf(assertion);

      try {
        const response = await askSignature(ALICE, { assertion, signingInput }, service);

        assert.equal(response.statusCode, 200);
        const signature = Buffer.from(response.json<{ signature: string }>().signature, 'base64url');
        const signedWith = (signer: Signer) => verify('sha256', Buffer.from(signingInput), { key: signer.certificate, dsaEncoding: 'ieee-p1363' }, signature);
        assert.deepEqual([signedWith(current), signedWith(previous)], [true, false]);
      } finally {
        await service.close();
      }
    });
  });
});

// The public key of a certificate, as PEM, as OpenSSL gives it.
function publicKeyOf(certificate: string): string {
  return execFileSync('openssl', ['x509', '-noout', '-pubkey'], { input: certificate, encoding: 'utf8' });
}

// What JSON log lines say of each previous signing certificate set aside.
function setAsideIn(logLines: readonly string[]): unknown[] {
  return logLines.flatMap((line) => {
    const entry: unknown = JSON.parse(line);
    if (typeof entry !== 'object' || entry === null || !('msg' in entry) || entry.msg !== 'A previous signing certificate is set aside') {
      return [];
    }
    return [Object.fromEntries(Object.entries(entry).filter(([name]) => SET_ASIDE_FIELDS.includes(name)))];
  });
}
