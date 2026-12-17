import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { buildPolicyServer } from '../src/server.ts';
import { type Authority, authority, bindingSigner, DAY_MS, type Issuance, intermediate, issued, NOW, revocationList, type Signer } from './certificates.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET = 'fictional-binding-signature-secret';
// The demo SPIF's code of DIFFUSION RESTREINTE.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const ECDSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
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

  before(async () => {
    demo = await authority('Fictional demo signing authority');
    other = await authority('Fictional other authority');
    boundLabelSigner = await issued(demo, '0b01');
  });

  // A policy service that signs bindings with `signer`, a P-384 key unless
  // the test says otherwise, and trusts the demo authority unless told
  // otherwise, on the tests' clock unless given another. Its token keeps the
  // certificates of its keys and their chains, and the other certificates
  // given.
  async function policyService(
    signer: Signer,
    trust: { anchors?: string; revocationLists?: string; boundLabelSigner?: Signer; tokenCertificates?: string[] } = {},
    now: () => Date = () => NOW,
  ): Promise<FastifyInstance> {
    const boundLabel = trust.boundLabelSigner ?? boundLabelSigner;
    return buildPolicyServer({
      spifDirectory: DEMO_SPIFS,
      bindingSignature: {
        secret: SECRET,
        signer: bindingSigner(signer),
        boundLabelSigner: bindingSigner(boundLabel),
        tokenCertificates: [signer.certificate, ...signer.chain, boundLabel.certificate, ...boundLabel.chain, ...(trust.tokenCertificates ?? [])],
        trustAnchors: trust.anchors ?? demo.pem,
        revocationLists: trust.revocationLists ?? '',
      },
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
  // writes, signed by `server` as the portal stores it.
  async function signedDocument(server: FastifyInstance): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    const computed = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/document-label', payload: { base: DIFFUSION_RESTREINTE, portions: [] } });
    assert.equal(computed.statusCode, 200);
    zip.file('customXml/item1.xml', (computed.json() as { xml: string }).xml); // SAFETY: the answer asserted just above
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}" label="${DIFFUSION_RESTREINTE}"/>`);
    const docx = await zip.generateAsync({ type: 'uint8array' });
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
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

  function altered(reason: string): unknown {
    return { status: 'altered', reason, changedParts: [], labelInformationPart: null };
  }

  it('finds a file signed before the signing key was rotated valid, since the same authority issued both certificates', async () => {
    const previous = await policyService(await bindingKey(demo, '1001'));
    const docx = await signedDocument(previous);
    await previous.close();

    const after = await policyService(await bindingKey(demo, '1002'));
    assert.deepEqual(await verdictOf(after, docx), { status: 'valid', labelInformationPart: null });
    await after.close();
  });

  it('finds a file that the policy service signed with ecdsa-sha256, before it signed with ecdsa-sha384, valid when it trusts the authority that certified that key', async () => {
    const docx = await readFile(SIGNED_WITH_ECDSA_SHA256);
    const server = await policyService(await bindingKey(demo, '1101'), { anchors: `${demo.pem}${await readFile(SIGNED_WITH_ECDSA_SHA256_AUTHORITY, 'utf8')}` });

    assert.deepEqual(
      [await signatureMethodOf(docx), await signatureMethodOf(await signedDocument(server)), await verdictOf(server, docx)],
      [ECDSA_SHA256, ECDSA_SHA384, { status: 'valid', labelInformationPart: null }],
    );
    await server.close();
  });

  it('finds a file signed with a certificate issued through intermediate authorities valid, as its key information carries their certificates, up to and excluding the trust anchor', async () => {
    const first = await intermediate(demo, '6001');
    const second = await intermediate(first, '6002');
    const signer = await bindingKey(second, '6003');
    const signing = await policyService(signer);
    const docx = await signedDocument(signing);
    await signing.close();

    // A service whose own keys the demo authority certified directly knows
    // the intermediate authorities from the binding alone.
    const server = await policyService(await bindingKey(demo, '6004'));
    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(server, docx)],
      [[signer.certificate, second.pem, first.pem].map(base64Of), { status: 'valid', labelInformationPart: null }],
    );
    await server.close();
  });

  it('finds a file valid whose certification path goes through authorities that sign with RSA and with EC P-521 keys', async () => {
    const rsa = await authority('Fictional RSA authority', 'RSA');
    const p521 = await intermediate(rsa, '6201', { key: 'P-521' });
    const signer = await bindingKey(p521, '6202');
    const signing = await policyService(signer, { anchors: `${rsa.pem}${demo.pem}` });
    const docx = await signedDocument(signing);
    await signing.close();

    const server = await policyService(await bindingKey(demo, '6203'), { anchors: `${demo.pem}${rsa.pem}` });
    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(server, docx)],
      [[signer.certificate, p521.pem].map(base64Of), { status: 'valid', labelInformationPart: null }],
    );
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

    const server = await policyService(await bindingKey(demo, '6310'));
    assert.deepEqual(
      [(await certificatesOf(tooLong)).length, await verdictOf(server, longest), await verdictOf(server, tooLong)],
      [9, { status: 'valid', labelInformationPart: null }, altered('The signing certificate is not trusted')],
    );
    await server.close();
  });

  it('finds a file valid whichever of its trust anchors a certification path leads to', async () => {
    const elsewhere = await policyService(await bindingKey(other, '6101'), { anchors: other.pem, boundLabelSigner: await issued(other, '6102') });
    const docx = await signedDocument(elsewhere);
    await elsewhere.close();

    const server = await policyService(await bindingKey(demo, '6103'), { anchors: `${demo.pem}${other.pem}` });
    assert.deepEqual(await verdictOf(server, docx), { status: 'valid', labelInformationPart: null });
    await server.close();
  });

  // A file signed with `signer` by a service that trusts no anchor, and so
  // signs whatever its chain, which the binding then carries without its
  // root.
  async function signedWithoutAnchors(signer: Signer): Promise<Uint8Array> {
    const signing = await policyService(signer, { anchors: '' });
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
    const revoked = await intermediate(demo, '7005');
    const expired = await intermediate(demo, '7006', { notBefore: new Date(NOW.getTime() - 400 * DAY_MS), notAfter: new Date(NOW.getTime() - DAY_MS) });
    const issuing = await intermediate(demo, '7007');
    const withoutBasicConstraints = await intermediate(demo, '7009', { withoutBasicConstraints: true });
    const files = [
      await signedWithoutAnchors(await bindingKey(withoutBasicConstraints, '7108')),
      await signedWithoutAnchors(await bindingKey(notAuthority, '7101')),
      await signedWithoutAnchors(await bindingKey(noCertificateSigning, '7102')),
      await signedWithoutAnchors(await bindingKey(belowLimited, '7103')),
      await signedWithoutAnchors(await bindingKey(issuing, '7104', { keyUsage: ['keyAgreement'] })),
      await signedWithoutAnchors(await bindingKey(revoked, '7105')),
      await signedWithoutAnchors(await bindingKey(expired, '7106')),
      await signedWithoutAnchors(await bindingKey(await intermediate(other, '7008'), '7107')),
    ];

    const server = await policyService(await bindingKey(demo, '7100'), { revocationLists: await revocationList(demo, [revoked.certificate.serialNumber]) });
    const verdicts = [];
    for (const docx of files) {
      verdicts.push(await verdictOf(server, docx));
    }
    assert.deepEqual(verdicts, [
      altered('An authority on the certification path may not issue certificates'),
      altered('An authority on the certification path may not issue certificates'),
      altered('An authority on the certification path may not issue certificates'),
      altered('An authority on the certification path may not issue certificates'),
      altered('The signing certificate may not sign'),
      altered('An authority on the certification path was revoked'),
      altered('The signature was made outside the validity of an authority on the certification path'),
      altered('The signing certificate is not trusted'),
    ]);
    await server.close();
  });

  it('reports a file whose certification path holds a certificate with a critical extension that the policy service does not support, and finds valid one whose critical extensions restrict nothing it checks', async () => {
    const files = [
      await signedWithoutAnchors(await bindingKey(await intermediate(demo, '7201', { critical: ['nameConstraints'] }), '7202')),
      await signedWithoutAnchors(await bindingKey(demo, '7203', { critical: ['privateType'] })),
      await signedWithoutAnchors(await bindingKey(await intermediate(demo, '7204', { critical: ['certificatePolicies'] }), '7205', { critical: ['certificatePolicies'] })),
    ];

    const server = await policyService(await bindingKey(demo, '7200'));
    const verdicts = [];
    for (const docx of files) {
      verdicts.push(await verdictOf(server, docx));
    }
    assert.deepEqual(verdicts, [
      altered('A certificate on the certification path holds an unsupported critical extension'),
      altered('A certificate on the certification path holds an unsupported critical extension'),
      { status: 'valid', labelInformationPart: null },
    ]);
    await server.close();
  });

  it('reports a file whose signing certificate an authority it does not trust issued', async () => {
    const elsewhere = await policyService(await bindingKey(other, '2001'), { anchors: other.pem, boundLabelSigner: await issued(other, '2003') });
    const docx = await signedDocument(elsewhere);
    await elsewhere.close();

    const server = await policyService(await bindingKey(demo, '2002'));
    assert.deepEqual(await verdictOf(server, docx), altered('The signing certificate is not trusted'));
    await server.close();
  });

  it('reports a file signed with a certificate that its authority revoked', async () => {
    const compromised = await bindingKey(demo, '3001');
    const previous = await policyService(compromised);
    const docx = await signedDocument(previous);
    await previous.close();

    const server = await policyService(await bindingKey(demo, '3002'), { revocationLists: await revocationList(demo, [compromised.serialNumber]) });
    assert.deepEqual(await verdictOf(server, docx), altered('The signing certificate was revoked'));
    await server.close();
  });

  it('finds a file valid whose binding carries its signing certificate alone, as bindings did before they carried a chain, when its token keeps the authority that issued it', async () => {
    const former = await intermediate(demo, '8101');
    const later = await intermediate(demo, '8102');
    // A deployment whose token kept no certificate of the authority that
    // issued its key signs bindings that carry no chain.
    const formerKey = await bindingKey(former, '8103');
    const docx = await signedWithoutAnchors({ ...formerKey, chain: [] });
    const sameAuthority = await policyService(await bindingKey(former, '8104'));
    const laterAuthority = await bindingKey(later, '8105');
    const keepingFormer = await policyService(laterAuthority, { tokenCertificates: [former.pem] });
    const notKeepingFormer = await policyService(laterAuthority);

    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(sameAuthority, docx), await verdictOf(keepingFormer, docx), await verdictOf(notKeepingFormer, docx)],
      [[base64Of(formerKey.certificate)], { status: 'valid', labelInformationPart: null }, { status: 'valid', labelInformationPart: null }, altered('The signing certificate is not trusted')],
    );
    await Promise.all([sameAuthority.close(), keepingFormer.close(), notKeepingFormer.close()]);
  });

  it('carries a trust anchor that is no self-signed root in the key information, so that a service that trusts only the authority above it finds the file valid', async () => {
    const issuing = await intermediate(demo, '8201');
    const signer = await bindingKey(issuing, '8202');
    // A deployment that trusts the intermediate authority itself, beside the
    // demo authority that certifies the key for bound labels, and whose token
    // keeps no certificate of the intermediate authority.
    const signing = await policyService({ ...signer, chain: [] }, { anchors: `${issuing.pem}${demo.pem}` });
    const docx = await signedDocument(signing);
    await signing.close();

    const server = await policyService(await bindingKey(demo, '8203'));
    assert.deepEqual(
      [await certificatesOf(docx), await verdictOf(server, docx)],
      [[signer.certificate, issuing.pem].map(base64Of), { status: 'valid', labelInformationPart: null }],
    );
    await server.close();
  });

  it('takes a revocation list that an authority on the chain its token keeps signed, which revokes the certificates that authority issued', async () => {
    const issuing = await intermediate(demo, '8001');
    const revoked = await bindingKey(issuing, '8002');
    const signing = await policyService(revoked);
    const docx = await signedDocument(signing);
    await signing.close();

    const server = await policyService(await bindingKey(issuing, '8003'), { revocationLists: await revocationList(issuing, [revoked.serialNumber]) });
    assert.deepEqual(await verdictOf(server, docx), altered('The signing certificate was revoked'));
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
    assert.deepEqual(await verdictOf(server, docx), altered("The signature was made outside its certificate's validity"));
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
