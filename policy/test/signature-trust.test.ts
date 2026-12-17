import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { buildPolicyServer } from '../src/server.ts';
import { type Authority, authority, bindingSigner, DAY_MS, type Issuance, issued, NOW, revocationList, type Signer } from './certificates.ts';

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
  // otherwise, on the tests' clock unless given another.
  async function policyService(
    signer: Signer,
    trust: { anchors?: string; revocationLists?: string; boundLabelSigner?: Signer } = {},
    now: () => Date = () => NOW,
  ): Promise<FastifyInstance> {
    return buildPolicyServer({
      spifDirectory: DEMO_SPIFS,
      bindingSignature: {
        secret: SECRET,
        signer: bindingSigner(signer),
        boundLabelSigner: bindingSigner(trust.boundLabelSigner ?? boundLabelSigner),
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
    const xml = (await (await JSZip.loadAsync(docx)).file('customXml/item1.xml')?.async('string')) ?? '';
    const method = new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'SignatureMethod')[0];
    return method?.getAttribute('Algorithm') ?? null;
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

  it('refuses to start with a signing certificate that no trusted authority issued or that is not valid yet, or a revocation list that none signed', async () => {
    await assert.rejects(policyService(await bindingKey(other, '5001')), /No trusted authority issued the binding signing certificate/);
    await assert.rejects(policyService(await bindingKey(demo, '5003', { notBefore: new Date(NOW.getTime() + DAY_MS) })), /The binding signing certificate is outside its validity/);
    await assert.rejects(
      policyService(await bindingKey(demo, '5002'), { revocationLists: await revocationList(other, ['5002']) }),
      /No trusted authority signed a binding revocation list/,
    );
  });

  it('refuses to start with a binding signing key that ecdsa-sha384 cannot use', async () => {
    await assert.rejects(policyService(await issued(demo, '5201')), /Signing document label bindings with ecdsa-sha384 needs an EC P-384 key/);
  });

  it('refuses to start with a bound label signing certificate that no trusted authority issued, that one revoked or that is not valid', async () => {
    const binding = await bindingKey(demo, '5101');
    await assert.rejects(policyService(binding, { boundLabelSigner: await issued(other, '5102') }), /No trusted authority issued the bound label signing certificate/);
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
