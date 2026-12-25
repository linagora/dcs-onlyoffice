import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { type Assertion, LABEL_SCHEMA, signingInputOf } from './assertion-signing-input.ts';
import { type Authority, authority, bindingSigner, DAY_MS, freshLists, intermediate, issued, NOW, type PemSigner, revocationList, STALE, type Signer, selfSigned } from './certificates.ts';
import { asClient, type Person, policyServer, relayHeaders } from './client.ts';
import { demoClearanceDirectory } from './demo-directory.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const SECRET = 'fictional-label-assertion-secret';

// Codes of the demo SPIF's labels.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const SPECIAL_FRANCE = 'DEMO-FR:2/1.1';

// The demo seed's people, as the portal's relay names them. Alice may read
// SPECIAL FRANCE, Bob may not.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const BOB = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };

// The label of SPECIAL FRANCE that Alice originates, in the JSON syntax of
// ADatP-4774.7, written by hand in its canonical form (RFC 8785): without
// white space, the members of each object in the order of their names.
const SPECIAL_FRANCE_JSON =
  '{"ocl":{"catl":[{"name":"Special Handling","type":"R","uri":"urn:oid:2.25.166231019600111174217682845337071458325.1","vals":["SPECIAL FRANCE"]}],' +
  `"cls":"DIFFUSION RESTREINTE","dcr":"2026-09-28T09:00:00Z","drv":"2031-09-28T00:00:00Z","orig":{"id":"${ALICE.email}","type":"rfc822"},` +
  '"pol":"DEMO-FR","puri":"urn:oid:2.25.166231019600111174217682845337071458325"}}';

// The label assertion the panel puts in an envelope, in a statement format it
// writes, xml-structured or json-structured, or in xml, which panels wrote
// before.
function labelAssertion(label: string, format: 'xml-structured' | 'json-structured' | 'xml' = 'xml-structured'): Assertion {
  return { id: 'portion-label', type: 'handling', scope: 'tdo', appliesToState: 'unencrypted', statement: { format, schema: LABEL_SCHEMA, value: label } };
}

// The binding settings of a policy service besides the key that signs bound
// labels, its certificate and its secret: the key that signs document label
// bindings is the tests' self-signed P-384 key unless given.
interface BindingSettings {
  bindingKey?: PemSigner;
  tokenCertificates?: string[];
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

describe('the signature of portion label assertions', () => {
  let server: FastifyInstance;
  let keys = '';
  let certificate = '';
  let bindingKey: PemSigner;

  before(async () => {
    bindingKey = await selfSigned('Fictional binding signer', 'P-384');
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

  // A policy service that signs bound labels with that key and certificate,
  // given these other binding settings, and that writes its log lines to
  // `logLines` when given them.
  async function policyService(signer: PemSigner, settings: BindingSettings = {}, logLines: string[] | null = null): Promise<FastifyInstance> {
    const { bindingKey: binding = bindingKey, tokenCertificates = [], ...others } = settings;
    return policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: await demoClearanceDirectory(),
      bindingSignature: {
        secret: SECRET,
        signer: bindingSigner(binding),
        boundLabelSigner: bindingSigner(signer),
        // The token keeps the certificates of both keys and their chains.
        tokenCertificates: [binding.certificate, ...(binding.chain ?? []), signer.certificate, ...(signer.chain ?? []), ...tokenCertificates],
        ...others,
      },
      now: () => NOW,
      logger: logLines === null ? false : { stream: { write: (line) => logLines.push(line) } },
    });
  }

  async function signingServer(name: string): Promise<FastifyInstance> {
    return policyService({ privateKey: await readFile(path.join(keys, `${name}.key`), 'utf8'), certificate: await readFile(path.join(keys, `${name}.pem`), 'utf8') });
  }

  // The ADatP-4774 XML of a label, which names the caller as its originator.
  async function labelXmlFor(person: Person, code: string): Promise<string> {
    const response = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/labels/adatp4774', headers: relayHeaders(person), payload: { code } });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    assert.ok(typeof body === 'object' && body !== null && 'xml' in body && typeof body.xml === 'string', 'expected an answer with XML');
    return body.xml;
  }

  async function askSignature(person: Person | null, body: object, service: FastifyInstance = server) {
    return service.inject({ method: 'POST', url: '/labels/assertion-signature', headers: person === null ? asClient : relayHeaders(person), payload: body });
  }

  it('answers no caller without the client secret, whoever it names', async () => {
    const { authorization: _, ...named } = relayHeaders(ALICE);
    const keys = await server.inject({ method: 'GET', url: '/labels/assertion-keys', headers: named });
    const signature = await server.inject({ method: 'POST', url: '/labels/assertion-signature', headers: named, payload: {} });

    assert.deepEqual([keys.statusCode, signature.statusCode], [401, 401]);
  });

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

  it('signs the binding of a label in JSON, which its readers read as the label it designates', async () => {
    const assertion = labelAssertion(SPECIAL_FRANCE_JSON, 'json-structured');
    const signingInput = signingInputOf(assertion);

    const signed = await askSignature(ALICE, { assertion, signingInput });
    const read = await server.inject({ method: 'POST', url: '/labels/parse', headers: asClient, payload: { xml: SPECIAL_FRANCE_JSON } });

    assert.equal(signed.statusCode, 200);
    const signature = Buffer.from(signed.json<{ signature: string }>().signature, 'base64url');
    assert.ok(verify('sha256', Buffer.from(signingInput), { key: certificate, dsaEncoding: 'ieee-p1363' }, signature));
    assert.equal(read.statusCode, 200);
    assert.equal(read.json<{ label: { code: string } }>().label.code, SPECIAL_FRANCE);
  });

  it("gives the public key of the binding key's certificate, alone without previous signing certificates", async () => {
    const response = await server.inject({ method: 'GET', url: '/labels/assertion-keys', headers: asClient });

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
      { ...assertion, statement: { ...assertion.statement, format: 'string' } },
      { ...assertion, binding: { method: 'jws', signature: '' } },
    ];

    for (const other of others) {
      const response = await askSignature(ALICE, { assertion: other, signingInput: signingInputOf(other) });
      assert.equal(response.statusCode, 400, JSON.stringify(other));
    }
  });

  it('refuses a statement that is no valid originator label in the syntax its format names', async () => {
    const assertions = [
      labelAssertion('<label>DIFFUSION RESTREINTE</label>'),
      labelAssertion('{"label":"DIFFUSION RESTREINTE"}', 'json-structured'),
      labelAssertion(SPECIAL_FRANCE_JSON, 'xml-structured'),
      labelAssertion(await labelXmlFor(ALICE, SPECIAL_FRANCE), 'json-structured'),
    ];

    for (const assertion of assertions) {
      const response = await askSignature(ALICE, { assertion, signingInput: signingInputOf(assertion) });
      assert.equal(response.statusCode, 422, JSON.stringify(assertion.statement));
    }
  });

  // ADatP-4774 lets a label carry them, and the policy service reads a label
  // that does, but the label authority does not bind what it does not read.
  it('refuses a label that carries a privacy mark, or an element of another namespace in its confidentiality information', async () => {
    const labelXml = await labelXmlFor(ALICE, DIFFUSION_RESTREINTE);
    const additions: [string, string][] = [
      ['</slab:Classification>', '</slab:Classification><slab:PrivacyMark>FICTIONAL PRIVACY MARK</slab:PrivacyMark>'],
      ['</slab:ConfidentialityInformation>', '<nat:Handling xmlns:nat="urn:example:fictional-national-extension">Fictional handling</nat:Handling></slab:ConfidentialityInformation>'],
    ];

    for (const [before, after] of additions) {
      const assertion = labelAssertion(labelXml.replace(before, after));
      assert.notEqual(assertion.statement.value, labelXml);
      const response = await askSignature(ALICE, { assertion, signingInput: signingInputOf(assertion) });
      assert.equal(response.statusCode, 422, after);
    }
  });

  // ADatP-4778.1, chapter 5, binds JSON in its canonical form (RFC 8785), and
  // the policy service reads a label in any other, or that holds more, but the
  // label authority binds nothing in it that it does not read.
  const otherForms: [string, (json: string) => string][] = [
    ['white space', (json) => json.replace('"cls":', '"cls": ')],
    ['its members in another order', (json) => json.replace(/("cls":"[^"]*"),("dcr":"[^"]*")/, '$2,$1')],
    ['a member given twice', (json) => json.replace('"cls":', '"cls":"NON PROTÉGÉ","cls":')],
    ['a character written as an escape', (json) => json.replace('SPECIAL', '\\u0053PECIAL')],
    ['a privacy mark', (json) => json.replace('"pol":', '"pm":"FICTIONAL PRIVACY MARK","pol":')],
    ['a member of its own', (json) => json.replace(/\}\}$/, ',"x-nat":"Fictional handling"}}')],
    ['an alternative label beside it', (json) => json.replace('{"ocl":', '{"acl":{"cls":"RESTRICTED","dcr":"2026-09-28T09:00:00Z","pol":"DEMO-ALLIANCE"},"ocl":')],
    ['a category said to be informative', (json) => json.replace('"type":"R"', '"type":"I"')],
    ["another tag set's identifier", (json) => json.replace(/(urn:oid:[0-9.]*)\.1"/, '$1.2"')],
  ];
  for (const [form, changed] of otherForms) {
    it(`refuses a label in JSON with ${form}`, async () => {
      const assertion = labelAssertion(changed(SPECIAL_FRANCE_JSON), 'json-structured');
      assert.notEqual(assertion.statement.value, SPECIAL_FRANCE_JSON);

      const response = await askSignature(ALICE, { assertion, signingInput: signingInputOf(assertion) });

      assert.equal(response.statusCode, 422);
    });
  }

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

  it('does not start with a key for bound labels that ES256 cannot use', async () => {
    await assert.rejects(signingServer('p384-signer'), /EC P-256/);
  });

  describe('after a change of the key that signs bound labels', () => {
    let demo: Authority;
    let other: Authority;
    let current: Signer;
    // The P-384 key that signs document label bindings, which the demo
    // authority issued too.
    let binding: Signer;
    // The demo authority's revocation list, which revokes nothing and is
    // fresh on the tests' clock.
    let demoList: string;

    before(async () => {
      demo = await authority('Fictional demo signing authority');
      other = await authority('Fictional other authority');
      current = await issued(demo, '10');
      binding = await issued(demo, '0f', { namedCurve: 'P-384' });
      demoList = await freshLists(demo);
    });

    // What a policy service that signs bound labels with the current
    // certificate, which the demo authority issued unless another is given,
    // and that trusts the demo authority, whose fresh list gives certificate
    // status, unless told otherwise, publishes and logs when it starts with
    // these settings.
    async function startedWith(settings: BindingSettings, signer: Signer = current, logLines: string[] = []): Promise<Started> {
      const service = await policyService(signer, { bindingKey: binding, trustAnchors: demo.pem, revocationLists: demoList, ...settings }, logLines);
      try {
        const response = await service.inject({ method: 'GET', url: '/labels/assertion-keys', headers: asClient });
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

    it('sets aside, with a log line, a previous signing certificate from which no certification path leads to a trust anchor', async () => {
      const [foreign, kept] = [await issued(other, '21'), await issued(demo, '22')];

      assert.deepEqual(await startedWith({ previousCertificates: `${foreign.certificate}${kept.certificate}` }), {
        keys: keysOf(current, kept),
        setAside: [{ position: 1, subject: 'CN=Fictional binding signer 21', serialNumber: '21', reason: 'No certification path leads from it to a trust anchor' }],
      });
    });

    it('keeps a previous signing certificate that an authority its token keeps issued, on the current key\'s chain or not, and sets aside one whose authority the token does not keep', async () => {
      const issuing = await intermediate(demo, '81');
      const former = await intermediate(demo, '82');
      const elsewhere = await intermediate(demo, '83');
      const throughChain = await issued(issuing, '84');
      const [onChain, offChain, foreign] = [await issued(issuing, '85'), await issued(former, '86'), await issued(elsewhere, '87')];

      assert.deepEqual(
        await startedWith(
          { previousCertificates: `${onChain.certificate}${offChain.certificate}${foreign.certificate}`, tokenCertificates: [former.pem], revocationLists: await freshLists(demo, issuing, former) },
          throughChain,
        ),
        {
          keys: keysOf(throughChain, onChain, offChain),
          setAside: [{ position: 3, subject: 'CN=Fictional binding signer 87', serialNumber: '87', reason: 'No certification path leads from it to a trust anchor' }],
        },
      );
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

      assert.deepEqual(await startedWith({ previousCertificates: `${first.certificate}${second.certificate}`, trustAnchors: '', revocationLists: '' }), {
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

    it('publishes no key whose certificate status no fresh list gives, which leaves none once the list of their authority is past its next update, and logs it of its own keys', async () => {
      const issuing = await intermediate(demo, '91');
      const [listed, unlisted] = [await issued(demo, '92'), await issued(issuing, '93')];
      const stale = await revocationList(demo, [], STALE);
      const logLines: string[] = [];

      assert.deepEqual(
        [
          await startedWith({ previousCertificates: `${unlisted.certificate}${listed.certificate}`, tokenCertificates: [issuing.pem] }),
          await startedWith({ previousCertificates: listed.certificate, revocationLists: stale }, current, logLines),
          entriesIn(logLines, 'The certificate status of a label authority key is unknown', ['key', 'subject', 'serialNumber', 'reason']),
        ],
        [
          { keys: keysOf(current, listed), setAside: [] },
          { keys: keysOf(), setAside: [] },
          [
            { key: 'binding signing certificate', subject: 'CN=Fictional binding signer 0f', serialNumber: '0F', reason: 'The revocation list that gives the certificate status is past its next update' },
            { key: 'bound label signing certificate', subject: 'CN=Fictional binding signer 10', serialNumber: '10', reason: 'The revocation list that gives the certificate status is past its next update' },
          ],
        ],
      );
    });

    it('signs bound labels with the current key alone', async () => {
      const previous = await issued(demo, '71');
      const service = await policyService(current, { bindingKey: binding, trustAnchors: demo.pem, revocationLists: demoList, previousCertificates: previous.certificate });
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
  return entriesIn(logLines, 'A previous signing certificate is set aside', SET_ASIDE_FIELDS);
}

// The log entries with this message, by these fields.
function entriesIn(logLines: readonly string[], message: string, fields: readonly string[]): unknown[] {
  return logLines.flatMap((line) => {
    const entry: unknown = JSON.parse(line);
    if (typeof entry !== 'object' || entry === null || !('msg' in entry) || entry.msg !== message) {
      return [];
    }
    return [Object.fromEntries(Object.entries(entry).filter(([name]) => fields.includes(name)))];
  });
}
