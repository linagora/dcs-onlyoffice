import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { verify, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { certificatesInToken, tokenSigner } from '@dcs/pkcs11';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import JSZip from 'jszip';
import pkcs11js from 'pkcs11js';
import type { KeyLabels } from '../src/label-authority-token.ts';
import { type Assertion, LABEL_SCHEMA, signingInputOf } from './assertion-signing-input.ts';
import { type Authority, authority, freshAround, intermediate, issuedFor, revocationList } from './certificates.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { asClient, CLIENT_SECRET, policyServer, relayHeaders } from './client.ts';
import { verifyWithXmlsec } from './xmlsec.ts';

const run = promisify(execFile);
const POLICY = path.join(import.meta.dirname, '..');
const DEMO_SPIFS = path.join(POLICY, '..', 'deploy', 'spif');
const DEMO_SEEDS = path.join(POLICY, '..', 'deploy', 'directory', 'seeds');
const TEMPLATE = path.join(POLICY, '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const PROVISIONING_JOB = path.join(POLICY, 'src', 'provision-token.ts');
const POLICY_SERVICE = path.join(POLICY, 'src', 'main.ts');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET = 'fictional-binding-signature-secret';
const BINDING_PART = 'customXml/item1.xml';
const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
// The labels of the label authority's keys unless the settings name others.
const KEY_LABELS: KeyLabels = { binding: 'binding-signer', boundLabel: 'bound-label-signer' };
const TOKEN_LABEL = 'Fictional label authority';
// A token of its own, which one test takes out of the policy service's reach.
const DISTANT_TOKEN_LABEL = 'Fictional distant token';
const PIN = 'fictional-user-pin';
const SO_PIN = 'fictional-security-officer-pin';
// A person of the demo seed, who may read DIFFUSION RESTREINTE.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
// SoftHSM's PKCS#11 library where Debian, Ubuntu and Alpine install it, then
// where Homebrew does.
const SOFTHSM_MODULES = [
  '/usr/lib/softhsm/libsofthsm2.so',
  '/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so',
  '/usr/lib/aarch64-linux-gnu/softhsm/libsofthsm2.so',
  '/opt/homebrew/lib/softhsm/libsofthsm2.so',
  '/usr/local/lib/softhsm/libsofthsm2.so',
];

function softHsmModule(): string {
  const found = [process.env.SOFTHSM2_MODULE ?? '', ...SOFTHSM_MODULES].find((candidate) => candidate !== '' && existsSync(candidate));
  if (found === undefined) {
    throw new Error('These tests need SoftHSM: brew install softhsm, or apt-get install softhsm2; SOFTHSM2_MODULE may name its PKCS#11 library');
  }
  return found;
}

function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function certificateBody(pem: string): string {
  return pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s/g, '');
}

// The certificates a binding's key information carries, in base64, in their
// order.
function carriedCertificates(bindingXml: string): string[] {
  return Array.from(bindingXml.matchAll(/<X509Certificate>([^<]*)<\/X509Certificate>/g), ([, body = '']) => body.replace(/\s/g, ''));
}

// What a process that failed wrote to its error output, and the code it
// exited with, null when it was stopped.
function stderrOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
}

function exitCodeOf(error: unknown): number | null {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'number' ? error.code : null;
}

// A SoftHSM configuration that keeps its tokens in a folder of its own.
async function softHsmConfiguration(directory: string): Promise<string> {
  const tokens = path.join(directory, 'tokens');
  await mkdir(tokens);
  const configuration = path.join(directory, 'softhsm2.conf');
  await writeFile(configuration, `directories.tokendir = ${tokens}\nobjectstore.backend = file\nlog.level = ERROR\n`);
  return configuration;
}

// The certificates of the label authority's keys, PEM, by the use of each.
interface Certificates {
  binding: string;
  boundLabel: string;
}

// The certificates the job writes, each after a line that names its key: the
// key that signs document label bindings, then the key that signs bound
// labels.
function certificatesOf(output: string, keyLabels: KeyLabels): Certificates {
  const written = Array.from(output.matchAll(/^Key "([^"\n]*)", which signs ([^\n]*):\n(-----BEGIN CERTIFICATE-----\n[^-]+-----END CERTIFICATE-----\n)/gm), ([, label, signs, certificate]) => ({ label, signs, certificate }));
  assert.deepEqual(
    written.map(({ label, signs }) => ({ label, signs })),
    [
      { label: keyLabels.binding, signs: 'document label bindings' },
      { label: keyLabels.boundLabel, signs: 'bound labels' },
    ],
  );
  return { binding: written[0]?.certificate ?? '', boundLabel: written[1]?.certificate ?? '' };
}

// The public keys that the job, finding no certificate for them, names to
// certify, by key label.
function publicKeysToCertifyIn(stderr: string): Map<string, string> {
  return new Map(
    Array.from(stderr.matchAll(/certify the public key of "([^"\n]*)"[^\n]*:\n(-----BEGIN PUBLIC KEY-----[^-]+-----END PUBLIC KEY-----)/g), ([, label = '', publicKey = '']) => [label, publicKey]),
  );
}

// How the job readies a token besides the keys' labels: which token, through
// which SoftHSM configuration, with which PIN, and the demo authority, or
// none, to certify the keys, or the certificates to keep; and the algorithm
// setting, whose signing algorithm sets the curve of the key that signs
// document label bindings.
interface Provisioning {
  tokenLabel?: string;
  configuration?: string;
  pin?: string;
  certifiedBy?: Authority | null;
  certificates?: Partial<Certificates>;
  algorithms?: string;
}

// How the policy service started from these tests reaches its token, which
// authority it trusts and which lists give certificate status, which
// algorithms it signs with, and where it writes its log lines.
interface Service {
  tokenLabel?: string;
  trustAnchors?: string;
  revocationLists?: string;
  previousCertificates?: string;
  algorithms?: string;
  logLines?: string[] | null;
}

// The revocation lists of each authority, revoking nothing, fresh on the
// real clock, which the policy service started from these tests keeps.
async function listsFreshToday(...authorities: Authority[]): Promise<string> {
  const dates = freshAround(new Date());
  return (await Promise.all(authorities.map((by) => revocationList(by, [], dates)))).join('');
}

describe('The label authority keys in a PKCS#11 token', () => {
  const module = softHsmModule();
  let directory: string;
  let configuration: string;
  // The folder in which SoftHSM keeps the distant token.
  let distantToken: string;
  let demoAuthority: Authority;
  let certificates: Certificates;
  let server: FastifyInstance;

  function tokenSettings(tokenLabel: string, pin: string, softHsm: string = configuration): NodeJS.ProcessEnv {
    return { ...process.env, SOFTHSM2_CONF: softHsm, PKCS11_MODULE: module, PKCS11_TOKEN_LABEL: tokenLabel, PKCS11_PIN: pin };
  }

  function keyLabelSettings({ binding, boundLabel }: KeyLabels): NodeJS.ProcessEnv {
    return { BINDING_SIGNING_KEY_LABEL: binding, BOUND_LABEL_SIGNING_KEY_LABEL: boundLabel };
  }

  // Runs the job that readies the token, with the keys it is to hold under
  // the labels given, the default ones otherwise, and gives the certificates
  // it writes.
  async function provisioningJob(labels: Partial<KeyLabels> = {}, provisioning: Provisioning = {}): Promise<Certificates> {
    const { tokenLabel = TOKEN_LABEL, configuration: softHsm = configuration, pin = PIN, certifiedBy = demoAuthority, certificates: given = {}, algorithms = '' } = provisioning;
    const keyLabels = { ...KEY_LABELS, ...labels };
    const { stdout } = await run(process.execPath, [PROVISIONING_JOB], {
      env: {
        ...tokenSettings(tokenLabel, pin, softHsm),
        ...keyLabelSettings(keyLabels),
        PKCS11_SO_PIN: SO_PIN,
        ALGORITHMS: algorithms,
        ...(certifiedBy === null ? {} : { BINDING_AUTHORITY_KEY: base64(certifiedBy.privateKey), BINDING_TRUST_ANCHORS: base64(certifiedBy.pem) }),
        ...(given.binding === undefined ? {} : { BINDING_SIGNING_CERTIFICATE: base64(given.binding) }),
        ...(given.boundLabel === undefined ? {} : { BOUND_LABEL_SIGNING_CERTIFICATE: base64(given.boundLabel) }),
      },
    });
    return certificatesOf(stdout, keyLabels);
  }

  // What the job says to certify when it holds no certificate for the keys
  // under those labels.
  async function publicKeysToCertify(keyLabels: KeyLabels): Promise<Certificates> {
    let named = new Map<string, string>();
    await assert.rejects(provisioningJob(keyLabels, { certifiedBy: null }), (error: unknown) => {
      named = publicKeysToCertifyIn(stderrOf(error));
      return true;
    });
    const publicKeys = { binding: named.get(keyLabels.binding) ?? '', boundLabel: named.get(keyLabels.boundLabel) ?? '' };
    assert.ok(publicKeys.binding !== '' && publicKeys.boundLabel !== '', 'the job names the public key of each key to certify');
    return publicKeys;
  }

  // The policy service, in this process, signing with the keys that the
  // token holds under the labels given, the default ones otherwise, as its
  // image starts it: it trusts the demo authority, whose fresh list gives
  // certificate status, unless told otherwise.
  async function signingServer(labels: Partial<KeyLabels> = {}, service: Service = {}): Promise<FastifyInstance> {
    const { tokenLabel = TOKEN_LABEL, trustAnchors = demoAuthority.pem, previousCertificates = '', algorithms = '', logLines = null } = service;
    const revocationLists = service.revocationLists ?? (await listsFreshToday(demoAuthority));
    const keyLabels = { ...KEY_LABELS, ...labels };
    const token = { module, tokenLabel, pin: PIN, holder: 'label authority' };
    return policyServer({
      spifDirectory: DEMO_SPIFS,
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: DEMO_SEEDS },
      bindingSignature: {
        secret: SECRET,
        signer: tokenSigner(token, keyLabels.binding),
        boundLabelSigner: tokenSigner(token, keyLabels.boundLabel),
        tokenCertificates: certificatesInToken(token),
        trustAnchors,
        revocationLists,
        previousCertificates,
      },
      algorithms,
      logger: logLines === null ? false : { stream: { write: (line) => logLines.push(line) } },
    });
  }

  // The policy service started as its image starts it, signing with the keys
  // that the token holds under those labels: it ends only when it cannot
  // start, or once it has run too long.
  async function startedService(keyLabels: KeyLabels, settings: Record<string, string> = {}): Promise<void> {
    await run(process.execPath, [POLICY_SERVICE], {
      env: {
        ...tokenSettings(TOKEN_LABEL, PIN),
        ...keyLabelSettings(keyLabels),
        BINDING_SIGNATURE_SECRET: SECRET,
        POLICY_CLIENT_SECRET: CLIENT_SECRET,
        SPIF_DIR: DEMO_SPIFS,
        DIRECTORY_DB_HOST: '',
        PORT: '0',
        ...settings,
      },
      timeout: 30_000,
    });
  }

  // Has the token close every session that this process holds with it, which
  // logs the process out of it too.
  function tokenDropsItsSessions(tokenLabel: string): void {
    const pkcs11 = new pkcs11js.PKCS11();
    pkcs11.load(module);
    try {
      pkcs11.C_Initialize();
    } catch {
      // The policy service, in this process, opened the library first.
    }
    const slot = pkcs11.C_GetSlotList(true).find((candidate) => pkcs11.C_GetTokenInfo(candidate).label.trim() === tokenLabel);
    assert.ok(slot !== undefined, `a slot holds the token "${tokenLabel}"`);
    pkcs11.C_CloseAllSessions(slot);
  }

  before(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'label-authority-token-'));
    configuration = await softHsmConfiguration(directory);
    demoAuthority = await authority('Fictional demo authority');
    // Both tokens exist, with their keys, before this process opens the
    // library: SoftHSM lists the tokens of its folder then.
    certificates = await provisioningJob();
    const tokens = path.join(directory, 'tokens');
    const before = await readdir(tokens);
    await provisioningJob({}, { tokenLabel: DISTANT_TOKEN_LABEL });
    const [distant] = (await readdir(tokens)).filter((name) => !before.includes(name));
    assert.ok(distant !== undefined, 'the job initialises a token of its own');
    distantToken = path.join(tokens, distant);
    process.env.SOFTHSM2_CONF = configuration;
    server = await signingServer();
  });
  after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });

  // What the policy service answers the portal that has it sign the binding
  // of a demo document labelled DIFFUSION RESTREINTE, as it stores a save, and
  // that document.
  async function signingAnswer(signer: FastifyInstance, binding: 'every part' | 'panel' = 'every part'): Promise<{ zip: JSZip; response: LightMyRequestResponse }> {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    const parts = Object.keys(zip.files).filter((name) => !zip.files[name]?.dir && name !== BINDING_PART);
    const computed = await signer.inject({
      method: 'POST',
      url: '/policies/DEMO-FR/document-label',
      headers: relayHeaders(ALICE),
      // The panel names no parts: its binding references six, whatever the
      // package holds.
      payload: { base: DIFFUSION_RESTREINTE, portions: [], ...(binding === 'panel' ? {} : { parts }) },
    });
    assert.equal(computed.statusCode, 200);
    zip.file(BINDING_PART, (computed.json() as { xml: string }).xml); // SAFETY: the answer asserted just above
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}" label="${DIFFUSION_RESTREINTE}"/>`);
    const response = await signer.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(await zip.generateAsync({ type: 'uint8array' })),
    });
    return { zip, response };
  }

  // That document with the binding the policy service signed, and that
  // binding.
  async function signedDocument(signer: FastifyInstance): Promise<{ docx: Uint8Array; bindingXml: string }> {
    const { zip, response } = await signingAnswer(signer);
    assert.equal(response.statusCode, 200);
    const { signed } = response.json() as { signed: { part: string; xml: string } }; // SAFETY: a 200 answer of the signing route carries the signed binding
    zip.file(signed.part, signed.xml);
    return { docx: await zip.generateAsync({ type: 'uint8array' }), bindingXml: signed.xml };
  }

  it('has the demo authority certify the keys it generates in the token: a P-384 key for document label bindings, a P-256 key for bound labels', () => {
    const issuer = new X509Certificate(demoAuthority.pem);
    const issued = [certificates.binding, certificates.boundLabel].map((pem) => {
      const certificate = new X509Certificate(pem);
      return { issued: certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey), curve: certificate.publicKey.asymmetricKeyDetails?.namedCurve, subject: certificate.subject };
    });

    assert.deepEqual(issued, [
      { issued: true, curve: 'secp384r1', subject: 'CN=DCS ONLYOFFICE demo binding signer' },
      { issued: true, curve: 'prime256v1', subject: 'CN=DCS ONLYOFFICE demo bound label signer' },
    ]);
  });

  it('signs a document label binding with the P-384 key in the token, with ecdsa-sha384', async () => {
    const { docx, bindingXml } = await signedDocument(server);

    assert.ok(bindingXml.includes(certificateBody(certificates.binding)), 'the binding carries the certificate the token keeps beside that key');
    assert.ok(bindingXml.includes(`<SignatureMethod Algorithm="${ECDSA_SHA384}"/>`), 'the binding is signed with ecdsa-sha384');
    // xmlsec1 trusts the demo authority, which issued that certificate.
    const verification = await verifyWithXmlsec(docx, bindingXml, demoAuthority.pem);
    assert.equal(verification.status, 0);
  });

  it('signs a bound label with the P-256 key in the token, as an ES256 JWS', async () => {
    const label = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/labels/adatp4774', headers: relayHeaders(ALICE), payload: { code: DIFFUSION_RESTREINTE } });
    assert.equal(label.statusCode, 200);
    const assertion: Assertion = {
      id: 'portion-label',
      type: 'handling',
      scope: 'tdo',
      appliesToState: 'unencrypted',
      statement: { format: 'xml-structured', schema: LABEL_SCHEMA, value: label.json<{ xml: string }>().xml },
    };
    const signingInput = signingInputOf(assertion);

    const response = await server.inject({ method: 'POST', url: '/labels/assertion-signature', headers: relayHeaders(ALICE), payload: { assertion, signingInput } });

    assert.equal(response.statusCode, 200);
    const signature = Buffer.from(response.json<{ signature: string }>().signature, 'base64url');
    // The certificate the job wrote checks it, as R || S (RFC 7518, section 3.4).
    assert.ok(verify('sha256', Buffer.from(signingInput), { key: certificates.boundLabel, dsaEncoding: 'ieee-p1363' }, signature));
  });

  it('publishes the P-256 key in the token as the one that checks bound labels', async () => {
    const response = await server.inject({ method: 'GET', url: '/labels/assertion-keys', headers: asClient });

    const { keys } = response.json() as { keys: { alg: string; publicKey: string }[] }; // SAFETY: the route's documented answer
    // OpenSSL reads the public key of the certificate the job wrote.
    assert.deepEqual(keys, [{ alg: 'ES256', publicKey: execFileSync('openssl', ['x509', '-pubkey', '-noout'], { input: certificates.boundLabel, encoding: 'utf8' }) }]);
  });

  it('keeps the keys and their certificates when it runs again', async () => {
    assert.deepEqual(await provisioningJob(), certificates);
  });

  it('gives a new key, with a certificate of its own, under a new label', async () => {
    const renewed = await provisioningJob({ binding: 'binding-signer-renewed' });
    const renewedServer = await signingServer({ binding: 'binding-signer-renewed' });
    try {
      const { docx, bindingXml } = await signedDocument(renewedServer);

      const spkiOf = (pem: string) => new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'pem' });
      assert.notEqual(spkiOf(renewed.binding), spkiOf(certificates.binding));
      assert.equal(renewed.boundLabel, certificates.boundLabel);
      assert.ok(bindingXml.includes(certificateBody(renewed.binding)), 'the binding carries the new certificate');
      assert.equal((await verifyWithXmlsec(docx, bindingXml, demoAuthority.pem)).status, 0);
    } finally {
      await renewedServer.close();
    }
  });

  it('generates the key that signs document label bindings on the curve of the algorithm the setting signs with, and the policy service signs with it', async () => {
    const algorithms = JSON.stringify({ bindingSignatures: { signWith: { signature: 'ecdsa-sha512', digest: 'sha512' } } });
    const provisioned = await provisioningJob({ binding: 'binding-signer-p521' }, { algorithms });
    const p521Server = await signingServer({ binding: 'binding-signer-p521' }, { algorithms });
    try {
      const { docx, bindingXml } = await signedDocument(p521Server);

      assert.equal(new X509Certificate(provisioned.binding).publicKey.asymmetricKeyDetails?.namedCurve, 'secp521r1');
      assert.ok(bindingXml.includes('<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha512"/>'), 'the binding is signed with ecdsa-sha512');
      const verification = await verifyWithXmlsec(docx, bindingXml, demoAuthority.pem);
      assert.equal(verification.status, 0);
    } finally {
      await p521Server.close();
    }
  });

  it('refuses to ready a key for an algorithm the label authority does not sign with', async () => {
    const algorithms = JSON.stringify({ bindingSignatures: { signWith: { signature: 'rsa-sha384' } } });
    await assert.rejects(provisioningJob({ binding: 'binding-signer-rsa' }, { algorithms }), (error: unknown) => {
      assert.match(stderrOf(error), /The label authority signs document label bindings with ecdsa-sha256, ecdsa-sha384 or ecdsa-sha512, not rsa-sha384/);
      return true;
    });
  });

  it('names the public keys to certify when no authority certifies them, and the policy service does not start with those keys', async () => {
    const uncertified = { binding: 'uncertified', boundLabel: 'uncertified-bound-label' };
    await publicKeysToCertify(uncertified);

    await assert.rejects(startedService(uncertified), (error: unknown) => {
      assert.equal(exitCodeOf(error), 1);
      assert.match(stderrOf(error), /holds no certificate for the key "uncertified"/);
      return true;
    });
  });

  it('keeps the certificates that another authority issued for the keys, and the policy service signs with them', async () => {
    const ownAuthority = await authority('Fictional own authority');
    const keyLabels = { binding: 'certified-elsewhere', boundLabel: 'certified-elsewhere-bound-label' };
    const publicKeys = await publicKeysToCertify(keyLabels);
    const issued = { binding: await issuedFor(ownAuthority, publicKeys.binding), boundLabel: await issuedFor(ownAuthority, publicKeys.boundLabel) };

    const kept = await provisioningJob(keyLabels, { certifiedBy: null, certificates: issued });
    assert.deepEqual([certificateBody(kept.binding), certificateBody(kept.boundLabel)], [certificateBody(issued.binding), certificateBody(issued.boundLabel)]);
    const ownServer = await signingServer(keyLabels, { trustAnchors: ownAuthority.pem, revocationLists: await listsFreshToday(ownAuthority) });
    try {
      const { docx, bindingXml } = await signedDocument(ownServer);

      assert.ok(bindingXml.includes(certificateBody(issued.binding)), 'the binding carries the certificate the other authority issued');
      assert.equal((await verifyWithXmlsec(docx, bindingXml, ownAuthority.pem)).status, 0);
    } finally {
      await ownServer.close();
    }
  });

  it('keeps the chain given with the certificates that an intermediate authority issued, for keys it already holds a certificate of too, and the bindings carry it up to and excluding the trust anchor', async () => {
    const root = await authority('Fictional own root authority');
    const issuing = await intermediate(root, '0a01');
    const keyLabels = { binding: 'certified-through-intermediate', boundLabel: 'certified-through-intermediate-bound-label' };
    const publicKeys = await publicKeysToCertify(keyLabels);
    const issued = { binding: await issuedFor(issuing, publicKeys.binding), boundLabel: await issuedFor(issuing, publicKeys.boundLabel) };
    // As an authority delivers them: each certificate, then its chain up to
    // the root.
    const delivered = { binding: [issued.binding, issuing.pem, root.pem].join(''), boundLabel: [issued.boundLabel, issuing.pem, root.pem].join('') };

    // The certificates alone, as before the token kept chains.
    const kept = await provisioningJob(keyLabels, { certifiedBy: null, certificates: issued });
    assert.deepEqual(await provisioningJob(keyLabels, { certifiedBy: null, certificates: delivered }), kept);
    const chainServer = await signingServer(keyLabels, { trustAnchors: root.pem, revocationLists: await listsFreshToday(root, issuing) });
    try {
      const { docx, bindingXml } = await signedDocument(chainServer);

      assert.deepEqual(carriedCertificates(bindingXml), [certificateBody(issued.binding), certificateBody(issuing.pem)]);
      assert.equal((await verifyWithXmlsec(docx, bindingXml, root.pem)).status, 0);
    } finally {
      await chainServer.close();
    }
  });

  it('keeps the chain of earlier keys, through which a previous certificate for bound labels still checks the labels it bound once another intermediate authority certifies the keys', async () => {
    const root = await authority('Fictional rotating root authority');
    const [former, later] = [await intermediate(root, '0b01'), await intermediate(root, '0b02')];
    const certifiedBy = async (issuing: Authority, keyLabels: KeyLabels): Promise<Certificates> => {
      const publicKeys = await publicKeysToCertify(keyLabels);
      const chain = [issuing.pem, root.pem].join('');
      return { binding: `${await issuedFor(issuing, publicKeys.binding)}${chain}`, boundLabel: `${await issuedFor(issuing, publicKeys.boundLabel)}${chain}` };
    };
    const earlierLabels = { binding: 'binding-signer-under-former', boundLabel: 'bound-label-signer-under-former' };
    const earlier = await provisioningJob(earlierLabels, { certifiedBy: null, certificates: await certifiedBy(former, earlierLabels) });
    const laterLabels = { binding: 'binding-signer-under-later', boundLabel: 'bound-label-signer-under-later' };
    const current = await provisioningJob(laterLabels, { certifiedBy: null, certificates: await certifiedBy(later, laterLabels) });

    // The token keeps the chain of the earlier keys, so the former authority
    // may sign a list.
    const rotated = await signingServer(laterLabels, { trustAnchors: root.pem, previousCertificates: earlier.boundLabel, revocationLists: await listsFreshToday(root, former, later) });
    try {
      const response = await rotated.inject({ method: 'GET', url: '/labels/assertion-keys', headers: asClient });

      const spkiOf = (pem: string) => new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'pem' }).toString();
      assert.deepEqual(response.json(), { keys: [current.boundLabel, earlier.boundLabel].map((pem) => ({ alg: 'ES256', publicKey: spkiOf(pem) })) });
    } finally {
      await rotated.close();
    }
  });

  it('refuses a certificate of another key, and names the public key to certify', async () => {
    const ownAuthority = await authority('Fictional own authority');
    const keyLabels = { binding: 'certified-wrongly', boundLabel: 'certified-wrongly-bound-label' };
    const publicKeys = await publicKeysToCertify(keyLabels);
    const elsewhere = await issuedFor(ownAuthority, new X509Certificate(certificates.binding).publicKey.export({ type: 'spki', format: 'pem' }).toString());

    await assert.rejects(provisioningJob(keyLabels, { certifiedBy: null, certificates: { binding: elsewhere } }), (error: unknown) => {
      assert.match(stderrOf(error), /another key, not the key "certified-wrongly"/);
      assert.ok(stderrOf(error).includes(publicKeys.binding), 'the job names the public key to certify');
      return true;
    });
  });

  // The one key of earlier versions, on P-256, signed both document label
  // bindings and bound labels, under the label that the key that signs
  // document label bindings keeps.
  it('refuses a key on another curve than its use needs, gives the certificate kept beside it, and the policy service does not start with it', async () => {
    const earlier = await provisioningJob({ binding: 'binding-signer-beside-earlier', boundLabel: 'earlier-signer' });

    await assert.rejects(provisioningJob({ binding: 'earlier-signer', boundLabel: 'bound-label-signer-after-earlier' }), (error: unknown) => {
      assert.match(stderrOf(error), /holds under "earlier-signer" a key on P-256, where the key that signs document label bindings must be on P-384: set BINDING_SIGNING_KEY_LABEL/);
      assert.ok(stderrOf(error).includes(earlier.boundLabel), 'the job gives the certificate kept beside that key');
      return true;
    });
    await assert.rejects(startedService({ binding: 'earlier-signer', boundLabel: KEY_LABELS.boundLabel }), (error: unknown) => {
      assert.equal(exitCodeOf(error), 1);
      assert.match(stderrOf(error), /Signing document label bindings with ecdsa-sha384 needs an EC P-384 key/);
      return true;
    });
  });

  it('does not start the policy service with a maximum age of revocation lists that is no positive number of hours', async () => {
    for (const maxAge of ['0', '-12', 'twelve']) {
      await assert.rejects(startedService(KEY_LABELS, { BINDING_STATUS_MAX_AGE_HOURS: maxAge }), (error: unknown) => {
        assert.equal(exitCodeOf(error), 1);
        assert.match(stderrOf(error), /BINDING_STATUS_MAX_AGE_HOURS must be a positive number of hours, or empty for no maximum age/);
        return true;
      });
    }
  });

  it('does not start the policy service without its client secret', async () => {
    await assert.rejects(startedService(KEY_LABELS, { POLICY_CLIENT_SECRET: '' }), (error: unknown) => {
      assert.equal(exitCodeOf(error), 1);
      assert.match(stderrOf(error), /POLICY_CLIENT_SECRET must be set/);
      return true;
    });
  });

  it('does not start the policy service with a setting of fetching certificate status that is neither true nor false', async () => {
    for (const fetching of ['allowed', 'yes']) {
      await assert.rejects(startedService(KEY_LABELS, { BINDING_STATUS_FETCH: fetching }), (error: unknown) => {
        assert.equal(exitCodeOf(error), 1);
        assert.match(stderrOf(error), /BINDING_STATUS_FETCH must be true or false/);
        return true;
      });
    }
  });

  it('does not start the policy service with an algorithm setting for a use it does not govern yet, with its token or without', async () => {
    const setting = JSON.stringify({ identityTokenSignatures: { accept: { signatures: ['rsa-sha384'] } } });
    const withTokenOrWithout: Record<string, string>[] = [{}, { PKCS11_MODULE: '' }];
    for (const token of withTokenOrWithout) {
      await assert.rejects(startedService(KEY_LABELS, { ...token, ALGORITHMS: setting }), (error: unknown) => {
        assert.equal(exitCodeOf(error), 1);
        assert.match(stderrOf(error), /The algorithm setting names a use the platform does not govern yet: "identityTokenSignatures"/);
        return true;
      });
    }
  });

  it('refuses one label for both keys', async () => {
    await assert.rejects(provisioningJob({ binding: 'one-signer', boundLabel: 'one-signer' }), (error: unknown) => {
      assert.match(stderrOf(error), /BINDING_SIGNING_KEY_LABEL and BOUND_LABEL_SIGNING_KEY_LABEL must name two keys/);
      return true;
    });
  });

  // Logging in to a token holds for every session of a process: the job,
  // which runs alone, shows a wrong PIN refused.
  it('will not open the token with a wrong PIN', async () => {
    await assert.rejects(provisioningJob({}, { pin: 'fictional-wrong-pin' }), (error: unknown) => {
      assert.match(stderrOf(error), /PIN_INCORRECT/);
      return true;
    });
  });

  // Two tokens under one label would leave the choice of key to the order of
  // their slots.
  it('will not choose between tokens that share a label', async () => {
    const shared = await softHsmConfiguration(await mkdtemp(path.join(directory, 'shared-')));
    for (const _ of ['first', 'second']) {
      await run('softhsm2-util', ['--init-token', '--free', '--label', TOKEN_LABEL, '--pin', PIN, '--so-pin', SO_PIN], { env: { ...process.env, SOFTHSM2_CONF: shared } });
    }

    await assert.rejects(provisioningJob({}, { configuration: shared }), (error: unknown) => {
      assert.match(stderrOf(error), /Several tokens are labelled "Fictional label authority"/);
      return true;
    });
  });

  // Some tokens drop the sessions they keep idle.
  it('signs again once the token has dropped its sessions', async () => {
    tokenDropsItsSessions(TOKEN_LABEL);

    const { docx, bindingXml } = await signedDocument(server);

    assert.equal((await verifyWithXmlsec(docx, bindingXml, demoAuthority.pem)).status, 0);
  });

  // The portal stores a save that the policy service cannot sign with the
  // binding it answers, unsigned, and logs it. SoftHSM does not find a token
  // again once it has lost its folder: nothing else in this process signs
  // with the distant token.
  it('answers, while its token is out of reach, that it cannot sign, with the binding unsigned and referencing every part present that Section 10.4 lists, and logs why', async () => {
    const logLines: string[] = [];
    const distantServer = await signingServer({}, { tokenLabel: DISTANT_TOKEN_LABEL, logLines });
    const away = path.join(directory, 'away');
    await rename(distantToken, away);
    try {
      const { zip, response } = await signingAnswer(distantServer, 'panel');

      assert.equal(response.statusCode, 503);
      const answer = response.json<{ error: string; unsigned: { part: string; xml: string }; parts: unknown[] }>();
      assert.match(answer.error, /token "Fictional distant token" could not sign/);
      const binding = new DOMParser().parseFromString(answer.unsigned.xml, 'text/xml');
      assert.deepEqual(
        {
          part: answer.unsigned.part,
          signatures: binding.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Signature').length,
          references: Array.from(binding.getElementsByTagNameNS(BINDING_NAMESPACE, 'DataReference'), (reference) =>
            decodeURIComponent((reference.getAttribute('URI') ?? '').replace('pack:///', '')),
          ).sort(),
        },
        {
          part: BINDING_PART,
          signatures: 0,
          // The template's parts that Section 10.4 lists, and the base label
          // part the test adds; not its font table, numbering or settings.
          references: [
            '[Content_Types].xml',
            '_rels/.rels',
            'customXml/item2.xml',
            'docProps/app.xml',
            'docProps/core.xml',
            'docProps/custom.xml',
            'word/_rels/comments.xml.rels',
            'word/_rels/document.xml.rels',
            'word/_rels/endnotes.xml.rels',
            'word/_rels/fontTable.xml.rels',
            'word/_rels/footer1.xml.rels',
            'word/_rels/footnotes.xml.rels',
            'word/_rels/header1.xml.rels',
            'word/comments.xml',
            'word/document.xml',
            'word/endnotes.xml',
            'word/footer1.xml',
            'word/footnotes.xml',
            'word/header1.xml',
            'word/styles.xml',
          ],
        },
      );
      assert.ok(
        logLines.some((line) => line.includes('"level":50') && line.includes('Fictional distant token')),
        'the policy service logs the failure as an error',
      );

      // The next save, with a token that signs, is signed as usual.
      zip.file(answer.unsigned.part, answer.unsigned.xml);
      const next = await server.inject({
        method: 'POST',
        url: '/bindings/sign',
        headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
        payload: Buffer.from(await zip.generateAsync({ type: 'uint8array' })),
      });
      assert.equal(next.statusCode, 200);
      const { signed } = next.json<{ signed: { part: string; xml: string } }>();
      zip.file(signed.part, signed.xml);
      assert.equal((await verifyWithXmlsec(await zip.generateAsync({ type: 'uint8array' }), signed.xml, demoAuthority.pem)).status, 0);
    } finally {
      await rename(away, distantToken);
      await distantServer.close();
    }
  });
});
