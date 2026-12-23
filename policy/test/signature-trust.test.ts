import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject, type KeyPairKeyObjectResult } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import {
  type Authority,
  authority,
  bindingSigner,
  certificateFor,
  DAY_MS,
  freshLists,
  type Issuance,
  intermediate,
  issued,
  NOW,
  PAST_NEXT_UPDATE,
  revocationList,
  STALE,
  type Signer,
  unusualRevocationList,
} from './certificates.ts';
import { asClient, policyServer } from './client.ts';
import {
  PROHIBITED_SIGNATURES,
  type ProhibitedDigest,
  type ProhibitedSignature,
  signedIndependently,
  TABLE_4_SIGNATURES,
  type Table3Digest,
  type Table4Signature,
} from './independent-signer.ts';
import { verifyWithXmlsec } from './xmlsec.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET = 'fictional-binding-signature-secret';
// The demo SPIF's code of DIFFUSION RESTREINTE.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const ECDSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const DEMO_AUTHORITY = 'CN=Fictional demo signing authority';

// A certificate as the journal names it.
interface CertificateName {
  subject: string;
  issuer: string;
  serialNumber: string;
}

// The certificate of a binding signer or of an intermediate authority that
// the tests issue, under the serial number its name ends with.
function signerNamed(serialNumber: string, issuer: string): CertificateName {
  return { subject: `CN=Fictional binding signer ${serialNumber}`, issuer, serialNumber };
}

function intermediateNamed(serialNumber: string, issuer: string): CertificateName {
  return { subject: `CN=Fictional intermediate authority ${serialNumber}`, issuer, serialNumber };
}

// The template labelled DIFFUSION RESTREINTE, as the policy service signed
// and stored it with an EC P-256 key before it signed with ecdsa-sha384, and
// the certificate of the authority that certified that key.
const SIGNED_WITH_ECDSA_SHA256 = path.join(import.meta.dirname, 'fixtures', 'signed-with-ecdsa-sha256.docx');
const SIGNED_WITH_ECDSA_SHA256_AUTHORITY = path.join(import.meta.dirname, 'fixtures', 'signed-with-ecdsa-sha256-authority.pem');

describe('the trust in a binding signature', () => {
  let demo: Authority;
  let other: Authority;
  // The P-256 key that signs bound labels, which the demo authority issued.
  let boundLabelSigner: Signer;
  // The demo authority's revocation list, which revokes nothing and is fresh
  // on the tests' clock.
  let demoList: string;

  before(async () => {
    demo = await authority('Fictional demo signing authority');
    other = await authority('Fictional other authority');
    boundLabelSigner = await issued(demo, '0b01');
    demoList = await freshLists(demo);
  });

  // A policy service that signs bindings with `signer`, a P-384 key unless
  // the test says otherwise, and trusts the demo authority, whose fresh list
  // gives certificate status, unless told otherwise, on the tests' clock
  // unless given another, under the algorithm setting given, Version 2's
  // tables otherwise. Its token keeps the certificates of its keys and their
  // chains, and the other certificates given.
  async function policyService(
    signer: Signer,
    trust: { anchors?: string; revocationLists?: string; boundLabelSigner?: Signer; tokenCertificates?: string[]; statusMaxAgeMs?: number; algorithms?: string } = {},
    now: () => Date = () => NOW,
  ): Promise<FastifyInstance> {
    const boundLabel = trust.boundLabelSigner ?? boundLabelSigner;
    return policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      bindingSignature: {
        secret: SECRET,
        signer: bindingSigner(signer),
        boundLabelSigner: bindingSigner(boundLabel),
        tokenCertificates: [signer.certificate, ...signer.chain, boundLabel.certificate, ...boundLabel.chain, ...(trust.tokenCertificates ?? [])],
        trustAnchors: trust.anchors ?? demo.pem,
        revocationLists: trust.revocationLists ?? demoList,
        statusMaxAgeMs: trust.statusMaxAgeMs ?? null,
      },
      algorithms: trust.algorithms ?? '',
      now,
    });
  }

  // The signing key of a binding, P-384 as the label authority's token
  // generates it, which `issuer` certifies.
  function bindingKey(issuer: Authority, serialNumber: string, issuance: Issuance = {}): Promise<Signer> {
    return issued(issuer, serialNumber, { namedCurve: 'P-384', ...issuance });
  }

  // The algorithm of the signature of a stored file's binding.
  async function signatureMethodOf(docx: Uint8Array): Promise<string | null> {
    const method = (await bindingOf(docx)).getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'SignatureMethod')[0];
    return method?.getAttribute('Algorithm') ?? null;
  }

  // The certificates the key information of a stored file's binding carries,
  // in base64, in their order.
  async function certificatesOf(docx: Uint8Array): Promise<string[]> {
    return Array.from((await bindingOf(docx)).getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'X509Certificate'), (element) => (element.textContent ?? '').replace(/\s/g, ''));
  }

  async function bindingOf(docx: Uint8Array) {
    const xml = (await (await JSZip.loadAsync(docx)).file('customXml/item1.xml')?.async('string')) ?? '';
    return new DOMParser().parseFromString(xml, 'text/xml');
  }

  // A certificate in base64, as key information carries it.
  function base64Of(pem: string): string {
    return pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, '');
  }

  // The template labelled DIFFUSION RESTREINTE, with the binding the panel
  // writes, signed by `server` as the portal stores it, for the document
  // given if any.
  async function signedDocument(server: FastifyInstance, documentId: string | null = null): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    const computed = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/document-label', headers: asClient, payload: { base: DIFFUSION_RESTREINTE, portions: [] } });
    assert.equal(computed.statusCode, 200);
    zip.file('customXml/item1.xml', (computed.json() as { xml: string }).xml); // SAFETY: the answer asserted just above
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}" label="${DIFFUSION_RESTREINTE}"/>`);
    const docx = await zip.generateAsync({ type: 'uint8array' });
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}`, ...(documentId === null ? {} : { 'x-document-id': documentId }) },
      payload: Buffer.from(docx),
    });
    assert.equal(response.statusCode, 200);
    const { signed } = response.json() as { signed: { part: string; xml: string } }; // SAFETY: the status asserted just above
    const stored = await JSZip.loadAsync(docx);
    stored.file(signed.part, signed.xml);
    return stored.generateAsync({ type: 'uint8array' });
  }

  async function verdictOf(server: FastifyInstance, docx: Uint8Array): Promise<unknown> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/verify',
      headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    assert.equal(response.statusCode, 200);
    return response.json();
  }

  function untrusted(reason: string): unknown {
    return { status: 'untrusted', reason, labelInformationPart: null };
  }

  function revoked(reason: string): unknown {
    return { status: 'revoked', reason, labelInformationPart: null };
  }

  // The answer for a signature whose certificate status is unknown, with the
  // certificate concerned, by the names and serial number it was issued with.
  function statusUnknown(reason: string, certificate: CertificateName): unknown {
    return { status: 'certificate-status-unknown', reason, certificate, labelInformationPart: null };
  }

  const VALID = { status: 'valid', labelInformationPart: null };

  it('finds a file signed before the signing key was rotated valid, since the same authority issued both certificates', async () => {
    const previous = await policyService(await bindingKey(demo, '1001'));
    const docx = await signedDocument(previous);
    await previous.close();

    const after = await policyService(await bindingKey(demo, '1002'));
    assert.deepEqual(await verdictOf(after, docx), { status: 'valid', labelInformationPart: null });
    await after.close();
  });

  it('gets past the signature of a file that the policy service signed with ecdsa-sha256, before it signed with ecdsa-sha384, to the status of its certificate, which no list of the authority that certified that key gives', async () => {
    const docx = await readFile(SIGNED_WITH_ECDSA_SHA256);
    const server = await policyService(await bindingKey(demo, '1101'), { anchors: `${demo.pem}${await readFile(SIGNED_WITH_ECDSA_SHA256_AUTHORITY, 'utf8')}` });
    // The fixture's signing certificate, as OpenSSL reads it.
    const signing = {
      subject: 'CN=Fictional binding signer before Version 2',
      issuer: 'CN=Fictional authority of a binding signed before Version 2',
      serialNumber: '0256',
    };

    assert.deepEqual(
      [await signatureMethodOf(docx), await signatureMethodOf(await signedDocument(server)), await verdictOf(server, docx)],
      [ECDSA_SHA256, ECDSA_SHA384, statusUnknown('No revocation list gives the certificate status', signing)],
    );
    await server.close();
  });

  it('builds the certification path of a file signed through intermediate authorities, which its key information carries, up to and excluding the trust anchor, and asks the status of its signing certificate of the authority that issued it', async () => {
    const first = await intermediate(demo, '6001');
    const second = await intermediate(first, '6002');
    const signer = await bindingKey(second, '6003');
    const signing = await policyService(signer, { revocationLists: await freshLists(demo, first, second) });
    const docx = await signedDocument(signing);
    await signing.close();

    // A service whose own keys the demo authority certified directly knows
    // the intermediate authorities from the binding alone, and no list of
    // theirs; one whose token keeps them takes their lists.
    const server = await policyService(await bindingKey(demo, '6004'));
    const keeping = await policyService(await bindingKey(demo, '6005'), { tokenCertificates: [first.pem, second.pem], revocationLists: await freshLists(demo, first, second) });
    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(server, docx), await verdictOf(keeping, docx)],
      [[signer.certificate, second.pem, first.pem].map(base64Of), statusUnknown('No revocation list gives the certificate status', signerNamed('6003', 'CN=Fictional intermediate authority 6002')), VALID],
    );
    await Promise.all([server.close(), keeping.close()]);
  });

  it('finds a file valid whose certification path goes through authorities that sign with RSA and with EC P-521 keys, and sign their lists with them', async () => {
    const rsa = await authority('Fictional RSA authority', 'RSA');
    const p521 = await intermediate(rsa, '6201', { key: 'P-521' });
    const signer = await bindingKey(p521, '6202');
    const lists = await freshLists(demo, rsa, p521);
    const signing = await policyService(signer, { anchors: `${rsa.pem}${demo.pem}`, revocationLists: lists });
    const docx = await signedDocument(signing);
    await signing.close();

    const server = await policyService(await bindingKey(demo, '6203'), { anchors: `${demo.pem}${rsa.pem}`, tokenCertificates: [p521.pem], revocationLists: lists });
    assert.deepEqual([await certificatesOf(docx), await verdictOf(server, docx)], [[signer.certificate, p521.pem].map(base64Of), VALID]);
    await server.close();
  });

  it('finds a certification path through eight certificates below the trust anchor at most, the signing certificate included', async () => {
    const authorities = [await intermediate(demo, '6301')];
    for (const serialNumber of ['6302', '6303', '6304', '6305', '6306', '6307', '6308']) {
      authorities.push(await intermediate(authorities[authorities.length - 1] ?? demo, serialNumber));
    }
    const [seventh, eighth] = authorities.slice(6);
    if (seventh === undefined || eighth === undefined) {
      throw new Error('Expected eight intermediate authorities');
    }
    const longest = await signedWithoutAnchors(await bindingKey(seventh, '6311'));
    const tooLong = await signedWithoutAnchors(await bindingKey(eighth, '6312'));

    // Its token keeps the authorities, whose lists give certificate status.
    const kept = authorities.slice(0, 7);
    const server = await policyService(await bindingKey(demo, '6310'), { tokenCertificates: kept.map(({ pem }) => pem), revocationLists: await freshLists(demo, ...kept) });
    assert.deepEqual(
      [(await certificatesOf(tooLong)).length, await verdictOf(server, longest), await verdictOf(server, tooLong)],
      [9, VALID, untrusted('The signing certificate is not trusted')],
    );
    await server.close();
  });

  it('finds a file valid whichever of its trust anchors a certification path leads to', async () => {
    const elsewhere = await policyService(await bindingKey(other, '6101'), { anchors: other.pem, revocationLists: await freshLists(other), boundLabelSigner: await issued(other, '6102') });
    const docx = await signedDocument(elsewhere);
    await elsewhere.close();

    const server = await policyService(await bindingKey(demo, '6103'), { anchors: `${demo.pem}${other.pem}`, revocationLists: await freshLists(demo, other) });
    assert.deepEqual(await verdictOf(server, docx), VALID);
    await server.close();
  });

  // A file signed with `signer` by a service that trusts no anchor, and so
  // signs whatever its chain, which the binding then carries without its
  // root.
  async function signedWithoutAnchors(signer: Signer): Promise<Uint8Array> {
    const signing = await policyService(signer, { anchors: '', revocationLists: '' });
    try {
      return await signedDocument(signing);
    } finally {
      await signing.close();
    }
  }

  it('reports a file whose certification path holds a certificate that may not do its part, that a list revokes or that had expired, with the reason', async () => {
    const notAuthority = await intermediate(demo, '7001', { notAuthority: true });
    const noCertificateSigning = await intermediate(demo, '7002', { keyUsage: ['cRLSign'] });
    const limited = await intermediate(demo, '7003', { pathLength: 0 });
    const belowLimited = await intermediate(limited, '7004');
    const revokedAuthority = await intermediate(demo, '7005');
    const expired = await intermediate(demo, '7006', { notBefore: new Date(NOW.getTime() - 400 * DAY_MS), notAfter: new Date(NOW.getTime() - DAY_MS) });
    const issuing = await intermediate(demo, '7007');
    const withoutBasicConstraints = await intermediate(demo, '7009', { withoutBasicConstraints: true });
    const files = [
      await signedWithoutAnchors(await bindingKey(withoutBasicConstraints, '7108')),
      await signedWithoutAnchors(await bindingKey(notAuthority, '7101')),
      await signedWithoutAnchors(await bindingKey(noCertificateSigning, '7102')),
      await signedWithoutAnchors(await bindingKey(belowLimited, '7103')),
      await signedWithoutAnchors(await bindingKey(issuing, '7104', { keyUsage: ['keyAgreement'] })),
      await signedWithoutAnchors(await bindingKey(revokedAuthority, '7105')),
      await signedWithoutAnchors(await bindingKey(expired, '7106')),
      await signedWithoutAnchors(await bindingKey(await intermediate(other, '7008'), '7107')),
    ];

    const server = await policyService(await bindingKey(demo, '7100'), { revocationLists: await revocationList(demo, [revokedAuthority.certificate.serialNumber]) });
    const verdicts = [];
    for (const docx of files) {
      verdicts.push(await verdictOf(server, docx));
    }
    assert.deepEqual(verdicts, [
      untrusted('An authority on the certification path may not issue certificates'),
      untrusted('An authority on the certification path may not issue certificates'),
      untrusted('An authority on the certification path may not issue certificates'),
      untrusted('An authority on the certification path may not issue certificates'),
      untrusted('The signing certificate may not sign'),
      revoked('An authority on the certification path was revoked'),
      untrusted('The signature was made outside the validity of an authority on the certification path'),
      untrusted('The signing certificate is not trusted'),
    ]);
    await server.close();
  });

  it('reports a file whose certification path holds a certificate with a critical extension that the policy service does not support, and finds valid one whose critical extensions restrict nothing it checks', async () => {
    const restricting = await intermediate(demo, '7204', { critical: ['certificatePolicies'] });
    const files = [
      await signedWithoutAnchors(await bindingKey(await intermediate(demo, '7201', { critical: ['nameConstraints'] }), '7202')),
      await signedWithoutAnchors(await bindingKey(demo, '7203', { critical: ['privateType'] })),
      await signedWithoutAnchors(await bindingKey(restricting, '7205', { critical: ['certificatePolicies'] })),
    ];

    const server = await policyService(await bindingKey(demo, '7200'), { tokenCertificates: [restricting.pem], revocationLists: await freshLists(demo, restricting) });
    const verdicts = [];
    for (const docx of files) {
      verdicts.push(await verdictOf(server, docx));
    }
    assert.deepEqual(verdicts, [
      untrusted('A certificate on the certification path holds an unsupported critical extension'),
      untrusted('A certificate on the certification path holds an unsupported critical extension'),
      VALID,
    ]);
    await server.close();
  });

  it('reports a file whose signing certificate an authority it does not trust issued', async () => {
    const elsewhere = await policyService(await bindingKey(other, '2001'), { anchors: other.pem, revocationLists: await freshLists(other), boundLabelSigner: await issued(other, '2003') });
    const docx = await signedDocument(elsewhere);
    await elsewhere.close();

    const server = await policyService(await bindingKey(demo, '2002'));
    assert.deepEqual(await verdictOf(server, docx), untrusted('The signing certificate is not trusted'));
    await server.close();
  });

  it('reports a file signed with a certificate that its authority revoked', async () => {
    const compromised = await bindingKey(demo, '3001');
    const previous = await policyService(compromised);
    const docx = await signedDocument(previous);
    await previous.close();

    const server = await policyService(await bindingKey(demo, '3002'), { revocationLists: await revocationList(demo, [compromised.serialNumber]) });
    assert.deepEqual(await verdictOf(server, docx), revoked('The signing certificate was revoked'));
    await server.close();
  });

  it('finds a file valid whose binding carries its signing certificate alone, as bindings did before they carried a chain, when its token keeps the authority that issued it', async () => {
    const former = await intermediate(demo, '8101');
    const later = await intermediate(demo, '8102');
    // A deployment whose token kept no certificate of the authority that
    // issued its key signs bindings that carry no chain.
    const formerKey = await bindingKey(former, '8103');
    const docx = await signedWithoutAnchors({ ...formerKey, chain: [] });
    const sameAuthority = await policyService(await bindingKey(former, '8104'), { revocationLists: await freshLists(demo, former) });
    const laterAuthority = await bindingKey(later, '8105');
    const keepingFormer = await policyService(laterAuthority, { tokenCertificates: [former.pem], revocationLists: await freshLists(demo, former, later) });
    const notKeepingFormer = await policyService(laterAuthority, { revocationLists: await freshLists(demo, later) });

    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(sameAuthority, docx), await verdictOf(keepingFormer, docx), await verdictOf(notKeepingFormer, docx)],
      [[base64Of(formerKey.certificate)], VALID, VALID, untrusted('The signing certificate is not trusted')],
    );
    await Promise.all([sameAuthority.close(), keepingFormer.close(), notKeepingFormer.close()]);
  });

  it('carries a trust anchor that is no self-signed root in the key information, so that a service that trusts only the authority above it builds the certification path through it', async () => {
    const issuing = await intermediate(demo, '8201');
    const signer = await bindingKey(issuing, '8202');
    // A deployment that trusts the intermediate authority itself, beside the
    // demo authority that certifies the key for bound labels, and whose token
    // keeps no certificate of the intermediate authority.
    const signing = await policyService({ ...signer, chain: [] }, { anchors: `${issuing.pem}${demo.pem}`, revocationLists: await freshLists(demo, issuing) });
    const docx = await signedDocument(signing);
    await signing.close();

    // The path holds up to the status of the signing certificate, which only
    // a list of the intermediate authority gives.
    const server = await policyService(await bindingKey(demo, '8203'));
    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(server, docx)],
      [[signer.certificate, issuing.pem].map(base64Of), statusUnknown('No revocation list gives the certificate status', signerNamed('8202', 'CN=Fictional intermediate authority 8201'))],
    );
    await server.close();
  });

  it('takes a revocation list that an authority on the chain its token keeps signed, which revokes the certificates that authority issued', async () => {
    const issuing = await intermediate(demo, '8001');
    const revokedKey = await bindingKey(issuing, '8002');
    const signing = await policyService(revokedKey);
    const docx = await signedDocument(signing);
    await signing.close();

    const server = await policyService(await bindingKey(issuing, '8003'), { revocationLists: `${demoList}${await revocationList(issuing, [revokedKey.serialNumber])}` });
    assert.deepEqual(await verdictOf(server, docx), revoked('The signing certificate was revoked'));
    await server.close();
  });

  it("reports a file signed outside its certificate's validity", async () => {
    // A certificate that expires the day after the service starts, which
    // signs on the day after that.
    let clock = NOW;
    const expired = await policyService(await bindingKey(demo, '4001', { notAfter: new Date(NOW.getTime() + DAY_MS) }), {}, () => clock);
    clock = new Date(NOW.getTime() + 2 * DAY_MS);
    const docx = await signedDocument(expired);
    await expired.close();

    const server = await policyService(await bindingKey(demo, '4002'));
    assert.deepEqual(await verdictOf(server, docx), untrusted("The signature was made outside its certificate's validity"));
    await server.close();
  });

  it('refuses to start with a signing certificate from which no certification path leads to a trust anchor or that is not valid yet, or a revocation list that none of its authorities signed', async () => {
    await assert.rejects(policyService(await bindingKey(other, '5001')), /No certification path leads from the binding signing certificate to a trust anchor/);
    await assert.rejects(policyService(await bindingKey(demo, '5003', { notBefore: new Date(NOW.getTime() + DAY_MS) })), /The binding signing certificate is outside its validity/);
    await assert.rejects(
      policyService(await bindingKey(demo, '5002'), { revocationLists: await revocationList(other, ['5002']) }),
      /No trust anchor, and no authority whose certificate the token keeps, signed a binding revocation list/,
    );
  });

  it('refuses to start with a revocation list that a certificate its token keeps signed, when that certificate is no authority or its key usage leaves out revocation lists', async () => {
    for (const signer of [await intermediate(demo, '5401', { notAuthority: true }), await intermediate(demo, '5402', { keyUsage: ['keyCertSign'] })]) {
      await assert.rejects(
        policyService(await bindingKey(demo, '5403'), { tokenCertificates: [signer.pem], revocationLists: await revocationList(signer, ['5404']) }),
        /No trust anchor, and no authority whose certificate the token keeps, signed a binding revocation list/,
      );
    }
  });

  it('refuses to start with a signing certificate whose chain, as its token keeps it, misses an authority or holds one that may not issue certificates, or that holds an unsupported critical extension', async () => {
    const issuing = await intermediate(demo, '5301');
    const missing = await bindingKey(issuing, '5302');
    await assert.rejects(policyService({ ...missing, chain: [demo.pem] }), /No certification path leads from the binding signing certificate to a trust anchor/);

    const notAuthority = await intermediate(demo, '5303', { notAuthority: true });
    await assert.rejects(
      policyService(await bindingKey(notAuthority, '5304')),
      /An authority on the certification path of the binding signing certificate may not issue certificates/,
    );

    await assert.rejects(
      policyService(await bindingKey(demo, '5305', { critical: ['privateType'] })),
      /A certificate on the certification path of the binding signing certificate holds an unsupported critical extension/,
    );
  });

  it('refuses to start with a binding signing key that ecdsa-sha384 cannot use', async () => {
    await assert.rejects(policyService(await issued(demo, '5201')), /Signing document label bindings with ecdsa-sha384 needs an EC P-384 key/);
  });

  describe('under the algorithm setting', () => {
    // A key of each type that Table 4's algorithms sign with, ECDSA on the
    // curve as long as its digest, and SHA-224 on P-256.
    let keys: Record<'rsa' | 'dsa' | 'P-256' | 'P-384' | 'P-521', KeyPairKeyObjectResult>;

    before(() => {
      keys = {
        rsa: generateKeyPairSync('rsa', { modulusLength: 2048 }),
        dsa: generateKeyPairSync('dsa', { modulusLength: 2048, divisorLength: 256 }),
        'P-256': generateKeyPairSync('ec', { namedCurve: 'P-256' }),
        'P-384': generateKeyPairSync('ec', { namedCurve: 'P-384' }),
        'P-521': generateKeyPairSync('ec', { namedCurve: 'P-521' }),
      };
    });

    function keyFor(signature: Table4Signature | ProhibitedSignature): KeyPairKeyObjectResult {
      const { key, hash } = { ...TABLE_4_SIGNATURES, ...PROHIBITED_SIGNATURES }[signature];
      if (key !== 'ec') {
        return keys[key];
      }
      return hash === 'sha384' ? keys['P-384'] : hash === 'sha512' ? keys['P-521'] : keys['P-256'];
    }

    // How another tool signs a stored file's binding again: with which
    // algorithms, and which key, the one the signature algorithm's digest
    // pairs with unless another is named.
    interface Elsewhere {
      signature: Table4Signature | ProhibitedSignature;
      digest: Table3Digest | ProhibitedDigest;
      manifestDigest?: Table3Digest | ProhibitedDigest;
      key?: keyof typeof keys;
    }

    // A stored file whose binding another tool signed again so, with a key
    // the demo authority certified under the serial number given.
    async function signedElsewhere(docx: Uint8Array, serialNumber: string, { signature, digest, manifestDigest = digest, key: named }: Elsewhere): Promise<Uint8Array> {
      const key = named === undefined ? keyFor(signature) : keys[named];
      return signedIndependently(docx, {
        signature,
        digest,
        manifestDigest,
        key: key.privateKey,
        certificates: [await certificateFor(demo, serialNumber, key.publicKey)],
        signingTime: NOW,
        documentId: 'fictional-document-7300',
      });
    }

    // What OpenSSL's command line computes for a binding another tool signed
    // with RIPEMD-160: whether the signature value holds over the signed
    // info, which that tool writes canonical, and the digest of a part, for
    // the policy service's verdict to be checked against a crypto library of
    // its own.
    async function ripemd160ByOpenSsl(docx: Uint8Array, publicKey: KeyObject, partName: string): Promise<{ signatureHolds: boolean; digest: string }> {
      const bindingXml = await bindingXmlOf(docx);
      const signedInfo = /<SignedInfo .*<\/SignedInfo>/s.exec(bindingXml)?.[0] ?? '';
      const value = /<SignatureValue>([^<]*)<\/SignatureValue>/.exec(bindingXml)?.[1] ?? '';
      const part = (await (await JSZip.loadAsync(docx)).file(partName)?.async('uint8array')) ?? new Uint8Array();
      const directory = await mkdtemp(path.join(tmpdir(), 'ripemd160-'));
      try {
        await writeFile(path.join(directory, 'signed-info.xml'), signedInfo);
        await writeFile(path.join(directory, 'value.bin'), Buffer.from(value, 'base64'));
        await writeFile(path.join(directory, 'key.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
        await writeFile(path.join(directory, 'part'), part);
        const holds = spawnSync('openssl', ['dgst', '-ripemd160', '-verify', path.join(directory, 'key.pem'), '-signature', path.join(directory, 'value.bin'), path.join(directory, 'signed-info.xml')]);
        const digest = execFileSync('openssl', ['dgst', '-ripemd160', '-binary', path.join(directory, 'part')]).toString('base64');
        return { signatureHolds: holds.status === 0, digest };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }

    // The digest of a part that a binding's Manifest holds.
    async function manifestDigestOf(docx: Uint8Array, partName: string): Promise<string> {
      const binding = await bindingOf(docx);
      const reference = Array.from(binding.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Reference')).find((element) => element.getAttribute('URI') === `pack:///${partName}`);
      return reference?.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'DigestValue')[0]?.textContent ?? '';
    }

    // The algorithm setting of a deployment that signs bindings with the
    // algorithms of `signWith` and accepts only those of `accept`.
    function algorithmSetting(signWith: { signature: string; digest: string }, accept: { signatures: string[]; digests: string[] }): string {
      return JSON.stringify({ bindingSignatures: { signWith, accept } });
    }

    async function bindingXmlOf(docx: Uint8Array): Promise<string> {
      return (await (await JSZip.loadAsync(docx)).file('customXml/item1.xml')?.async('string')) ?? '';
    }

    it('verifies by default a binding signed with each signature and digest algorithm that Version 2 lists as mandatory or optional, as xmlsec1 does', async () => {
      const server = await policyService(await bindingKey(demo, '7300'));
      const docx = await signedDocument(server, 'fictional-document-7300');
      const signatures: Table4Signature[] = [
        'rsa-sha384',
        'ecdsa-sha384',
        'dsa-sha256',
        'rsa-sha224',
        'rsa-sha256',
        'rsa-sha512',
        'rsa-ripemd160',
        'ecdsa-sha224',
        'ecdsa-sha256',
        'ecdsa-sha512',
      ];
      // Each with the key its digest pairs with, then ECDSA on other curves.
      const signings: Elsewhere[] = [
        ...signatures.map((signature): Elsewhere => ({ signature, digest: 'sha384' })),
        { signature: 'ecdsa-sha384', digest: 'sha256' },
        { signature: 'ecdsa-sha384', digest: 'sha512' },
        { signature: 'ecdsa-sha384', digest: 'ripemd160' },
        { signature: 'ecdsa-sha256', digest: 'sha384', key: 'P-384' },
        { signature: 'ecdsa-sha512', digest: 'sha384', key: 'P-256' },
        { signature: 'ecdsa-sha384', digest: 'sha384', key: 'P-521' },
      ];
      const ripemd160 = (signing: Elsewhere) => signing.signature === 'rsa-ripemd160' || signing.digest === 'ripemd160';
      const verdicts = [];
      const xmlsec = [];
      const openSsl = [];
      for (const [index, signing] of signings.entries()) {
        const resigned = await signedElsewhere(docx, (0x7301 + index).toString(16), signing);
        verdicts.push(await verdictOf(server, resigned));
        if (!ripemd160(signing)) {
          const bindingXml = await bindingXmlOf(resigned);
          const parts = Array.from((await bindingOf(resigned)).getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Manifest')[0]?.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Reference') ?? []).length;
          const verification = await verifyWithXmlsec(resigned, bindingXml, demo.pem);
          xmlsec.push({ status: verification.status, manifest: verification.manifest === `${parts}/${parts}` && parts > 0 });
        } else {
          // xmlsec1 1.3 does not know RIPEMD-160: OpenSSL's command line
          // checks what the other tool computed instead.
          const byOpenSsl = await ripemd160ByOpenSsl(resigned, keyFor(signing.signature).publicKey, 'word/document.xml');
          openSsl.push({
            signatureHolds: signing.signature === 'rsa-ripemd160' ? byOpenSsl.signatureHolds : true,
            digestMatches: signing.digest === 'ripemd160' ? byOpenSsl.digest === (await manifestDigestOf(resigned, 'word/document.xml')) : true,
          });
        }
      }
      await server.close();

      assert.deepEqual(
        verdicts,
        signings.map(() => VALID),
      );
      assert.deepEqual(
        xmlsec,
        signings.filter((signing) => !ripemd160(signing)).map(() => ({ status: 0, manifest: true })),
      );
      assert.deepEqual(openSsl, [
        { signatureHolds: true, digestMatches: true },
        { signatureHolds: true, digestMatches: true },
      ]);
    });

    it('does not trust a binding signed with an algorithm that the setting narrows out, in its signed info or in its Manifest, and still verifies the others', async () => {
      const onlyEcdsaSha384 = algorithmSetting({ signature: 'ecdsa-sha384', digest: 'sha384' }, { signatures: ['ecdsa-sha384'], digests: ['sha384'] });
      const server = await policyService(await bindingKey(demo, '7310'), { algorithms: onlyEcdsaSha384 });
      const docx = await signedDocument(server, 'fictional-document-7300');
      const altered = await JSZip.loadAsync(await signedElsewhere(docx, '7314', { signature: 'ecdsa-sha384', digest: 'sha384' }));
      altered.file('word/document.xml', `${await altered.file('word/document.xml')?.async('string')}<!-- changed -->`);

      const verdicts = [
        await verdictOf(server, docx),
        await verdictOf(server, await signedElsewhere(docx, '7313', { signature: 'ecdsa-sha384', digest: 'sha384' })),
        await verdictOf(server, await signedElsewhere(docx, '7311', { signature: 'ecdsa-sha256', digest: 'sha384' })),
        await verdictOf(server, await signedElsewhere(docx, '7312', { signature: 'ecdsa-sha384', digest: 'sha512' })),
        await verdictOf(server, await signedElsewhere(docx, '7315', { signature: 'ecdsa-sha384', digest: 'sha384', manifestDigest: 'sha512' })),
        await verdictOf(server, await altered.generateAsync({ type: 'uint8array' })),
      ];
      await server.close();

      assert.deepEqual(verdicts, [
        VALID,
        VALID,
        untrusted('The signature algorithm is not accepted'),
        untrusted('A digest algorithm is not accepted'),
        untrusted('A digest algorithm is not accepted'),
        { status: 'altered', reason: 'Parts changed since signing', changedParts: ['word/document.xml'], labelInformationPart: null },
      ]);
    });

    it('does not trust a binding signed with an algorithm that Version 2 prohibits, rather than reading it as altered', async () => {
      const server = await policyService(await bindingKey(demo, '7340'));
      const docx = await signedDocument(server, 'fictional-document-7300');
      const prohibited: Elsewhere[] = [
        { signature: 'rsa-sha1', digest: 'sha384' },
        { signature: 'ecdsa-sha1', digest: 'sha384' },
        { signature: 'ecdsa-sha384', digest: 'sha1' },
        { signature: 'ecdsa-sha384', digest: 'sha224' },
        { signature: 'ecdsa-sha384', digest: 'md5' },
        { signature: 'ecdsa-sha384', digest: 'sha384', manifestDigest: 'sha1' },
      ];
      const verdicts = [];
      for (const [index, signing] of prohibited.entries()) {
        verdicts.push(await verdictOf(server, await signedElsewhere(docx, (0x7341 + index).toString(16), signing)));
      }
      await server.close();

      assert.deepEqual(verdicts, [
        untrusted('The signature algorithm is not accepted'),
        untrusted('The signature algorithm is not accepted'),
        untrusted('A digest algorithm is not accepted'),
        untrusted('A digest algorithm is not accepted'),
        untrusted('A digest algorithm is not accepted'),
        untrusted('A digest algorithm is not accepted'),
      ]);
    });

    it('signs bindings with the algorithms of the setting, ecdsa-sha384 and SHA-384 by default', async () => {
      const byDefault = await policyService(await bindingKey(demo, '7320'));
      const signedByDefault = await signedDocument(byDefault);
      await byDefault.close();
      const p256 = await issued(demo, '7321');
      const withP256 = await policyService(p256, {
        algorithms: algorithmSetting({ signature: 'ecdsa-sha256', digest: 'sha256' }, { signatures: ['ecdsa-sha256'], digests: ['sha256'] }),
      });
      const signedWithP256 = await signedDocument(withP256);
      const verdict = await verdictOf(withP256, signedWithP256);
      await withP256.close();
      const p521 = await issued(demo, '7322', { namedCurve: 'P-521' });
      const withP521 = await policyService(p521, {
        algorithms: algorithmSetting({ signature: 'ecdsa-sha512', digest: 'sha512' }, { signatures: ['ecdsa-sha512'], digests: ['sha512'] }),
      });
      const signedWithP521 = await signedDocument(withP521);
      await withP521.close();

      const algorithmsOf = async (docx: Uint8Array) => {
        const binding = await bindingOf(docx);
        const digests = Array.from(binding.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'DigestMethod'), (method) => method.getAttribute('Algorithm'));
        return { signature: await signatureMethodOf(docx), digests: [...new Set(digests)] };
      };
      assert.deepEqual(
        [await algorithmsOf(signedByDefault), await algorithmsOf(signedWithP256), await algorithmsOf(signedWithP521)],
        [
          { signature: ECDSA_SHA384, digests: ['http://www.w3.org/2001/04/xmldsig-more#sha384'] },
          { signature: ECDSA_SHA256, digests: ['http://www.w3.org/2001/04/xmlenc#sha256'] },
          { signature: 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha512', digests: ['http://www.w3.org/2001/04/xmlenc#sha512'] },
        ],
      );
      assert.deepEqual(verdict, VALID);
      assert.deepEqual(
        [
          (await verifyWithXmlsec(signedWithP256, await bindingXmlOf(signedWithP256), demo.pem)).status,
          (await verifyWithXmlsec(signedWithP521, await bindingXmlOf(signedWithP521), demo.pem)).status,
        ],
        [0, 0],
      );
    });

    it('refuses to start with an algorithm setting it cannot apply, saying why', async () => {
      const key = await bindingKey(demo, '7330');
      const accepting = { signatures: ['ecdsa-sha384', 'rsa-sha384'], digests: ['sha384'] };
      const refusals = [
        ['not JSON', /The algorithm setting is not JSON/],
        ['["ecdsa-sha384"]', /The algorithm setting must be a JSON object/],
        [JSON.stringify({ boundLabelSignatures: {} }), /The algorithm setting names a use the platform does not govern yet: "boundLabelSignatures"\. It knows bindingSignatures/],
        [algorithmSetting({ signature: 'ecdsa-sha384', digest: 'sha384' }, { signatures: ['ecdsa-sha384', 'rsa-sha1'], digests: ['sha384'] }), /does not list as mandatory or optional: "rsa-sha1"/],
        [algorithmSetting({ signature: 'ecdsa-sha384', digest: 'sha384' }, { signatures: ['ecdsa-sha384'], digests: ['sha384', 'sha1'] }), /does not list as mandatory or optional: "sha1"/],
        [algorithmSetting({ signature: 'ecdsa-sha384', digest: 'sha384' }, { signatures: [], digests: ['sha384'] }), /must list at least one algorithm/],
        [algorithmSetting({ signature: 'ecdsa-sha384', digest: 'sha512' }, accepting), /signs with sha512, which it does not accept/],
        [algorithmSetting({ signature: 'rsa-sha384', digest: 'sha384' }, accepting), /signs document label bindings with ecdsa-sha256, ecdsa-sha384 or ecdsa-sha512, not rsa-sha384/],
        [algorithmSetting({ signature: 'ecdsa-sha512', digest: 'sha384' }, { signatures: ['ecdsa-sha512'], digests: ['sha384'] }), /Signing document label bindings with ecdsa-sha512 needs an EC P-521 key/],
      ] as const;
      for (const [algorithms, refusal] of refusals) {
        await assert.rejects(policyService(key, { algorithms }), refusal, algorithms);
      }
    });
  });

  it('takes the status of a signing certificate from a list fresh when the file is verified: unknown, with the certificate and why, when no list gives it, or none is fresh', async () => {
    const key = await bindingKey(demo, '9001');
    const signing = await policyService(key);
    const docx = await signedDocument(signing);
    await signing.close();

    // The same service, past the next update of the list it started with.
    let clock = NOW;
    const server = await policyService(await bindingKey(demo, '9002'), {}, () => clock);
    const whileFresh = await verdictOf(server, docx);
    clock = PAST_NEXT_UPDATE;
    const pastNextUpdate = await verdictOf(server, docx);
    await server.close();

    const services = [
      await policyService(await bindingKey(demo, '9003'), { revocationLists: await revocationList(demo, [], { thisUpdate: new Date(NOW.getTime() + DAY_MS) }) }),
      await policyService(await bindingKey(demo, '9004'), { statusMaxAgeMs: DAY_MS / 2 }),
      await policyService(await bindingKey(demo, '9005'), { statusMaxAgeMs: 2 * DAY_MS }),
      await policyService(await bindingKey(demo, '9006'), { revocationLists: '' }),
    ];
    const verdicts = [];
    for (const service of services) {
      verdicts.push(await verdictOf(service, docx));
      await service.close();
    }
    const signer = signerNamed('9001', DEMO_AUTHORITY);
    assert.deepEqual(
      [whileFresh, pastNextUpdate, ...verdicts],
      [
        VALID,
        statusUnknown('The revocation list that gives the certificate status is past its next update', signer),
        statusUnknown('The revocation list that gives the certificate status is not yet valid', signer),
        statusUnknown('The revocation list that gives the certificate status is older than the maximum age', signer),
        VALID,
        statusUnknown('No revocation list gives the certificate status', signer),
      ],
    );
  });

  it('names the authority whose status is unknown on the certification path, and takes a list past its next update for no status, even one that revokes the certificate', async () => {
    const issuing = await intermediate(demo, '9101');
    const key = await bindingKey(issuing, '9102');
    const server = await policyService(key, { revocationLists: `${await revocationList(demo, [], STALE)}${await revocationList(issuing, [])}` });
    const docx = await signedDocument(server);
    const staleRevoking = await policyService(await bindingKey(demo, '9103'), {
      tokenCertificates: [issuing.pem],
      revocationLists: `${demoList}${await revocationList(issuing, ['9102'], STALE)}`,
    });

    const pastItsNextUpdate = 'The revocation list that gives the certificate status is past its next update';
    assert.deepEqual(
      [await verdictOf(server, docx), await verdictOf(staleRevoking, docx)],
      [statusUnknown(pastItsNextUpdate, intermediateNamed('9101', DEMO_AUTHORITY)), statusUnknown(pastItsNextUpdate, signerNamed('9102', 'CN=Fictional intermediate authority 9101'))],
    );
    await Promise.all([server.close(), staleRevoking.close()]);
  });

  it('refuses the export of a sealed copy, and reads an uploaded file as not matched, when the certificate status is unknown', async () => {
    const key = await bindingKey(demo, '9201');
    let clock = NOW;
    const server = await policyService(key, {}, () => clock);
    const docx = await signedDocument(server, 'fictional-document-9201');
    clock = PAST_NEXT_UPDATE;
    const headers = { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` };

    const sealing = await server.inject({ method: 'POST', url: '/sealed-copies/label', headers: { ...headers, 'x-document-id': 'fictional-document-9201' }, payload: Buffer.from(docx) });
    const upload = await server.inject({ method: 'POST', url: '/uploads/read', headers, payload: Buffer.from(docx) });

    assert.deepEqual(
      [sealing.statusCode, sealing.json(), upload.statusCode, (upload.json() as { signature: unknown }).signature], // SAFETY: the status code is asserted in the same comparison
      [
        422,
        {
          error: 'The revocation list that gives the certificate status is past its next update, for CN=Fictional binding signer 9201 (serial number 9201)',
          changedParts: [],
        },
        200,
        'not-matched',
      ],
    );
    await server.close();
  });

  it('starts with a certificate of its own whose status is unknown, and refuses to start with a revocation list it could not take as complete', async () => {
    const started = await policyService(await bindingKey(demo, '9301'), { revocationLists: await revocationList(demo, [], STALE) });
    await started.close();

    await assert.rejects(
      policyService(await bindingKey(demo, '9302'), { revocationLists: await unusualRevocationList(demo, 'without next update') }),
      /A binding revocation list gives no next update, which RFC 5280 requires/,
    );
    await assert.rejects(
      policyService(await bindingKey(demo, '9303'), { revocationLists: await unusualRevocationList(demo, 'end entities only') }),
      /A binding revocation list marks critical an extension that the policy service does not process: 2\.5\.29\.28/,
    );
  });

  it('refuses to start with a bound label signing certificate from which no certification path leads to a trust anchor, that a list revokes or that is not valid', async () => {
    const binding = await bindingKey(demo, '5101');
    await assert.rejects(
      policyService(binding, { boundLabelSigner: await issued(other, '5102') }),
      /No certification path leads from the bound label signing certificate to a trust anchor/,
    );
    await assert.rejects(
      policyService(binding, { boundLabelSigner: await issued(demo, '5103', { notAfter: new Date(NOW.getTime() - DAY_MS) }) }),
      /The bound label signing certificate is outside its validity/,
    );
    await assert.rejects(
      policyService(binding, { revocationLists: await revocationList(demo, ['5104']), boundLabelSigner: await issued(demo, '5104') }),
      /A binding revocation list revokes the bound label signing certificate/,
    );
  });
});
