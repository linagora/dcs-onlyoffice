import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { type AddressInfo, createServer as createTcpServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BasicOCSPResponse,
  type CertID,
  CertStatus,
  id_pkix_ocsp_basic,
  KeyHash,
  OCSPRequest,
  OCSPResponse,
  OCSPResponseStatus,
  ResponderID,
  ResponseBytes,
  ResponseData,
  RevokedInfo,
  SingleResponse,
} from '@peculiar/asn1-ocsp';
import { AsnConvert, OctetString } from '@peculiar/asn1-schema';
import { AlgorithmIdentifier, Certificate } from '@peculiar/asn1-x509';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { type Authority, authority, bindingSigner, DAY_MS, freshAround, freshLists, intermediate, issued, type ListScope, NOW, revocationList, type Signer } from './certificates.ts';
import { asClient, policyServer } from './client.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET = 'fictional-binding-signature-secret';
const HEADERS = { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` };
// The demo SPIF's code of DIFFUSION RESTREINTE.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const DEMO_AUTHORITY = 'CN=Fictional demo signing authority';
const ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OCSP_SIGNING = '1.3.6.1.5.5.7.3.9';
const LDAP_ATTRIBUTE = 'certificateRevocationList;binary';
const HOUR_MS = 60 * 60 * 1000;
const UNREACHABLE = 'The source that the certificate names could not be reached';
const NO_STATUS = 'No source that the certificate names gives its status';

const VALID = { status: 'valid', labelInformationPart: null };

// Who signs the answers of the tests' OCSP responder: its key, its
// certificate, and whether the answers carry that certificate.
interface OcspSigner {
  privateKey: string;
  certificate: string;
  carried: boolean;
}

// What the tests' PKI publishes: the revocation lists that its distribution
// points serve, over HTTP and LDAP, or an error when null, and what its OCSP
// responder answers: a status, signed by whom, given when, and about the
// certificate asked, or about the one whose CertID is given; and the requests
// each source got.
interface Publication {
  list: Uint8Array | null;
  otherList: Uint8Array | null;
  ocsp: { status: 'good' | 'revoked'; signer: OcspSigner; at: Date; about: CertID | null };
  requests: { http: number; ldap: number; ocsp: number };
}

// The bytes of a DER element of that tag around its content.
function element(tag: number, content: Uint8Array): Buffer {
  const length = content.length < 0x80 ? [content.length] : [0x80 | bigEndian(content.length).length, ...bigEndian(content.length)];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}

// The octets of a number, most significant first, none for zero.
function bigEndian(value: number): number[] {
  const octets: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) {
    octets.unshift(rest % 256);
  }
  return octets;
}

// Where the content of the BER element at `offset` starts, and its length.
function contentOf(data: Buffer, offset: number): { start: number; length: number } {
  const first = data[offset + 1] ?? 0;
  if (first < 0x80) {
    return { start: offset + 2, length: first };
  }
  let length = 0;
  for (let index = 0; index < (first & 0x7f); index += 1) {
    length = length * 256 + (data[offset + 2 + index] ?? 0);
  }
  return { start: offset + 2 + (first & 0x7f), length };
}

// An LDAP message (RFC 4511) with that identifier around an operation.
function ldapMessage(id: number, operation: Buffer): Buffer {
  const octets = bigEndian(id);
  const integer = (octets[0] ?? 0) >= 0x80 ? [0, ...octets] : octets.length === 0 ? [0] : octets;
  return element(0x30, Buffer.concat([element(0x02, Buffer.from(integer)), operation]));
}

// A directory that answers every search with an entry holding the published
// list, or with no such object when there is none, and closes on an unbind:
// the LDAP distribution point of the tests' PKI.
function ldapDirectory(publication: Publication): Server {
  return createTcpServer((socket: Socket) => {
    socket.on('data', (data: Buffer) => {
      for (let offset = 0; offset < data.length; ) {
        const message = contentOf(data, offset);
        const id = contentOf(data, message.start);
        const operation = data[id.start + id.length];
        const messageId = data.subarray(id.start, id.start + id.length).reduce((value, octet) => value * 256 + octet, 0);
        offset = message.start + message.length;
        if (operation === 0x42) {
          socket.end();
          return;
        }
        if (operation !== 0x63) {
          continue;
        }
        publication.requests.ldap += 1;
        const empty = Buffer.alloc(0);
        const list = publication.list;
        const entry =
          list === null
            ? []
            : [
                ldapMessage(
                  messageId,
                  element(
                    0x64,
                    Buffer.concat([
                      element(0x04, Buffer.from('cn=Fictional demo signing authority')),
                      element(0x30, element(0x30, Buffer.concat([element(0x04, Buffer.from(LDAP_ATTRIBUTE)), element(0x31, element(0x04, list))]))),
                    ]),
                  ),
                ),
              ];
        // Success, or no such object (32).
        const done = ldapMessage(messageId, element(0x65, Buffer.concat([element(0x0a, Buffer.from([list === null ? 32 : 0])), element(0x04, empty), element(0x04, empty)])));
        socket.write(Buffer.concat([...entry, done]));
      }
    });
  });
}

// The DER of a PEM certificate.
function derOf(pem: string): Buffer {
  return Buffer.from(pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, ''), 'base64');
}

// The identifier of a certificate in an OCSP request as OpenSSL writes it,
// rather than the library that the service writes its own with.
async function certIdByOpenSsl(issuer: string, certificate: string): Promise<CertID> {
  const directory = await mkdtemp(path.join(tmpdir(), 'ocsp-request-'));
  try {
    await writeFile(path.join(directory, 'issuer.pem'), issuer);
    await writeFile(path.join(directory, 'certificate.pem'), certificate);
    execFileSync('openssl', ['ocsp', '-issuer', 'issuer.pem', '-cert', 'certificate.pem', '-no_nonce', '-reqout', 'request.der'], { cwd: directory, stdio: 'pipe' });
    const certId = AsnConvert.parse(await readFile(path.join(directory, 'request.der')), OCSPRequest).tbsRequest.requestList[0]?.reqCert;
    if (certId === undefined) {
      throw new Error('OpenSSL wrote an OCSP request about no certificate');
    }
    return certId;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('the certificate status that the sources a certificate names give', () => {
  let demo: Authority;
  let demoList: string;
  let boundLabelSigner: Signer;
  // The key of the verifying service, whose certificate names no source.
  let verifying: Signer;
  let issuerSigner: OcspSigner;
  let publication: Publication;
  // The identifier of each certificate that names the OCSP responder, by its
  // serial number, as OpenSSL writes it.
  const certIds = new Map<string, CertID>();
  const servers: { close: () => unknown }[] = [];
  let httpBase: string;
  // The template signed with a key whose certificate names, as its only
  // sources of status, the HTTP distribution point, the LDAP one, the OCSP
  // responder, a distribution point where nothing answers, the HTTP
  // distribution point again, or both the OCSP responder and the HTTP
  // distribution point.
  let signedHttp: Uint8Array;
  let signedLdap: Uint8Array;
  let signedOcsp: Uint8Array;
  let signedUnreachable: Uint8Array;
  let signedHttpToo: Uint8Array;
  let signedBoth: Uint8Array;

  before(async () => {
    demo = await authority('Fictional demo signing authority');
    demoList = await freshLists(demo);
    boundLabelSigner = await issued(demo, '0b01');
    verifying = await issued(demo, '7200', { namedCurve: 'P-384' });
    issuerSigner = { privateKey: demo.privateKey, certificate: demo.pem, carried: false };
    publication = { list: null, otherList: null, ocsp: { status: 'good', signer: issuerSigner, at: NOW, about: null }, requests: { http: 0, ldap: 0, ocsp: 0 } };
    const http = createHttpServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (request.url === '/list.crl' || request.url === '/other.crl') {
          publication.requests.http += 1;
          const list = request.url === '/list.crl' ? publication.list : publication.otherList;
          response.writeHead(list === null ? 500 : 200, { 'content-type': 'application/pkix-crl' }).end(list === null ? '' : Buffer.from(list));
        } else if (request.url === '/ocsp' && request.method === 'POST') {
          publication.requests.ocsp += 1;
          response.writeHead(200, { 'content-type': 'application/ocsp-response' }).end(ocspAnswer(Buffer.concat(chunks)));
        } else {
          response.writeHead(404).end();
        }
      });
    });
    const ldap = ldapDirectory(publication);
    const closed = createTcpServer();
    for (const server of [http, ldap, closed]) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    // SAFETY: a server listening on a TCP port has an address of that kind.
    const portOf = (server: { address: () => unknown }): number => (server.address() as AddressInfo).port;
    const unreachable = portOf(closed);
    closed.close();
    servers.push(http, ldap);
    httpBase = `http://127.0.0.1:${portOf(http)}`;
    const ocsp = await issued(demo, '7203', { namedCurve: 'P-384', ocspResponders: [`${httpBase}/ocsp`] });
    const both = await issued(demo, '7206', { namedCurve: 'P-384', ocspResponders: [`${httpBase}/ocsp`], distributionPoints: [`${httpBase}/list.crl`] });
    for (const signer of [ocsp, both, verifying]) {
      certIds.set(signer.serialNumber, await certIdByOpenSsl(demo.pem, signer.certificate));
    }
    signedHttp = await signedWith(await issued(demo, '7201', { namedCurve: 'P-384', distributionPoints: [`${httpBase}/list.crl`] }));
    signedLdap = await signedWith(
      await issued(demo, '7202', { namedCurve: 'P-384', distributionPoints: [`ldap://127.0.0.1:${portOf(ldap)}/cn=Fictional%20demo%20signing%20authority?${LDAP_ATTRIBUTE}`] }),
    );
    signedOcsp = await signedWith(ocsp);
    signedUnreachable = await signedWith(await issued(demo, '7204', { namedCurve: 'P-384', distributionPoints: [`http://127.0.0.1:${unreachable}/list.crl`] }));
    signedHttpToo = await signedWith(await issued(demo, '7205', { namedCurve: 'P-384', distributionPoints: [`${httpBase}/list.crl`] }));
    signedBoth = await signedWith(both);
  });

  after(async () => {
    for (const server of servers) {
      await server.close();
    }
  });

  // The answer of the tests' OCSP responder to a request: the published
  // status of the certificate it asks about, which OpenSSL identifies, or of
  // the one the publication names, signed as published, fresh from an hour
  // before the time published to a day after it.
  function ocspAnswer(body: Buffer): Buffer {
    const asked = AsnConvert.parse(body, OCSPRequest).tbsRequest.requestList[0]?.reqCert.serialNumber;
    const serialNumber = Buffer.from(asked ?? new ArrayBuffer(0))
      .toString('hex')
      .toUpperCase()
      .replace(/^0+(?=.)/, '');
    const { status, signer, at, about } = publication.ocsp;
    const certID = about ?? certIds.get(serialNumber);
    const certStatus = new CertStatus(status === 'good' ? { good: null } : { revoked: new RevokedInfo({ revocationTime: new Date(NOW.getTime() - DAY_MS) }) });
    const signerCertificate = AsnConvert.parse(derOf(signer.certificate), Certificate);
    const tbsResponseData = new ResponseData({
      responderID: new ResponderID({ byKey: new KeyHash(createHash('sha1').update(new Uint8Array(signerCertificate.tbsCertificate.subjectPublicKeyInfo.subjectPublicKey)).digest()) }),
      producedAt: at,
      responses: [new SingleResponse({ certID, certStatus, thisUpdate: new Date(at.getTime() - HOUR_MS), nextUpdate: new Date(at.getTime() + DAY_MS) })],
    });
    const signature = sign('sha256', new Uint8Array(AsnConvert.serialize(tbsResponseData)), createPrivateKey(signer.privateKey));
    const basic = new BasicOCSPResponse({
      tbsResponseData,
      signatureAlgorithm: new AlgorithmIdentifier({ algorithm: ECDSA_WITH_SHA256 }),
      signature: new Uint8Array(signature).buffer,
      ...(signer.carried ? { certs: [signerCertificate] } : {}),
    });
    const response = new OCSPResponse({
      responseStatus: OCSPResponseStatus.successful,
      responseBytes: new ResponseBytes({ responseType: id_pkix_ocsp_basic, response: new OctetString(AsnConvert.serialize(basic)) }),
    });
    return Buffer.from(AsnConvert.serialize(response));
  }

  // A policy service that signs bindings with `signer`, trusts the demo
  // authority unless told another, takes the lists given by hand, none unless
  // given, without a maximum age unless given, and fetches the status of
  // certificates from the sources they name unless told not to, on the clock
  // given, the tests' otherwise.
  async function policyService(
    signer: Signer,
    trust: { revocationLists?: string; fetchStatuses?: boolean; statusMaxAgeMs?: number; anchor?: string } = {},
    now: () => Date = () => NOW,
  ): Promise<FastifyInstance> {
    const server = await policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      bindingSignature: {
        secret: SECRET,
        signer: bindingSigner(signer),
        boundLabelSigner: bindingSigner(boundLabelSigner),
        tokenCertificates: [signer.certificate, ...(signer.chain ?? []), boundLabelSigner.certificate, ...(boundLabelSigner.chain ?? [])],
        trustAnchors: trust.anchor ?? demo.pem,
        revocationLists: trust.revocationLists ?? '',
        statusMaxAgeMs: trust.statusMaxAgeMs ?? null,
        fetchStatuses: trust.fetchStatuses ?? true,
      },
      now,
    });
    servers.push(server);
    return server;
  }

  // The template labelled DIFFUSION RESTREINTE, signed with `signer` by a
  // service that trusts the demo authority, and the anchor given besides, and
  // takes the demo authority's list given by hand alone.
  async function signedWith(signer: Signer, anchor: string | null = null): Promise<Uint8Array> {
    const server = await policyService(signer, { revocationLists: demoList, fetchStatuses: false, ...(anchor === null ? {} : { anchor: `${anchor}${demo.pem}` }) });
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    const computed = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/document-label', headers: asClient, payload: { base: DIFFUSION_RESTREINTE, portions: [] } });
    assert.equal(computed.statusCode, 200);
    zip.file('customXml/item1.xml', (computed.json() as { xml: string }).xml); // SAFETY: the answer asserted just above
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}" label="${DIFFUSION_RESTREINTE}"/>`);
    const docx = await zip.generateAsync({ type: 'uint8array' });
    const response = await server.inject({ method: 'POST', url: '/bindings/sign', headers: HEADERS, payload: Buffer.from(docx) });
    assert.equal(response.statusCode, 200);
    const { signed } = response.json() as { signed: { part: string; xml: string } }; // SAFETY: the status asserted just above
    zip.file(signed.part, signed.xml);
    return zip.generateAsync({ type: 'uint8array' });
  }

  async function verdictOf(server: FastifyInstance, docx: Uint8Array): Promise<unknown> {
    const response = await server.inject({ method: 'POST', url: '/bindings/verify', headers: HEADERS, payload: Buffer.from(docx) });
    assert.equal(response.statusCode, 200);
    return response.json();
  }

  // The list of an authority, the demo one unless given, DER, revoking those
  // serial numbers, fresh around the time given, the tests' clock otherwise,
  // within the scope given.
  async function published(serialNumbers: string[], at: Date = NOW, scope: ListScope | null = null, by: Authority = demo): Promise<Uint8Array> {
    const pem = await revocationList(by, serialNumbers, freshAround(at), scope);
    return Buffer.from(pem.replace(/-----(BEGIN|END) X509 CRL-----|\s/g, ''), 'base64');
  }

  // Waits for a source to have been asked that many times in all.
  async function asked(requests: () => number, count: number): Promise<void> {
    for (let tries = 0; requests() < count && tries < 100; tries += 1) {
      await delay(10);
    }
  }

  function revoked(): unknown {
    return { status: 'revoked', reason: 'The signing certificate was revoked', labelInformationPart: null };
  }

  function statusUnknown(reason: string, serialNumber: string, issuer: string = DEMO_AUTHORITY): unknown {
    return {
      status: 'certificate-status-unknown',
      reason,
      certificate: { subject: `CN=Fictional binding signer ${serialNumber}`, issuer, serialNumber },
      labelInformationPart: null,
    };
  }

  it('takes the status of a signing certificate from the list at its HTTP or LDAP distribution point, which may revoke it, whether or not a list given by hand gives it', async () => {
    const verdicts: unknown[] = [];
    for (const docx of [signedHttp, signedLdap]) {
      publication.list = await published([]);
      verdicts.push(await verdictOf(await policyService(verifying), docx));
      publication.list = await published(['7201', '7202']);
      verdicts.push(await verdictOf(await policyService(verifying), docx), await verdictOf(await policyService(verifying, { revocationLists: demoList }), docx));
    }
    assert.deepEqual(verdicts, [VALID, revoked(), revoked(), VALID, revoked(), revoked()]);
    assert.ok(publication.requests.http > 0 && publication.requests.ldap > 0);
  });

  it('takes the status of a signing certificate from the OCSP responder it names, which its issuer signs the answers of, and keeps the answer while it stays fresh', async () => {
    publication.ocsp = { status: 'good', signer: issuerSigner, at: NOW, about: null };
    const service = await policyService(verifying);
    const requestsBefore = publication.requests.ocsp;
    const good = [await verdictOf(service, signedOcsp), await verdictOf(service, signedOcsp)];
    assert.equal(publication.requests.ocsp, requestsBefore + 1);
    publication.ocsp = { ...publication.ocsp, status: 'revoked' };
    assert.deepEqual([...good, await verdictOf(await policyService(verifying), signedOcsp)], [VALID, VALID, revoked()]);
  });

  it('takes a certificate as revoked when one source it names revokes it, though another says it good', async () => {
    const verdicts: unknown[] = [];
    for (const [ocspStatus, listed] of [
      ['good', ['7206']],
      ['revoked', []],
      ['good', []],
    ] as const) {
      publication.ocsp = { status: ocspStatus, signer: issuerSigner, at: NOW, about: null };
      publication.list = await published([...listed]);
      verdicts.push(await verdictOf(await policyService(verifying), signedBoth));
    }
    assert.deepEqual(verdicts, [revoked(), revoked(), VALID]);
  });

  it('takes an OCSP answer signed by a responder that the issuer certified for it while its certificate is valid, and no other', async () => {
    const certifiedUntil = new Date(NOW.getTime() + 10 * HOUR_MS);
    const responder = await issued(demo, '7290', { extendedKeyUsage: [OCSP_SIGNING], notAfter: certifiedUntil });
    const uncertified = await issued(demo, '7291');
    const stranger = await authority('Fictional stranger authority');
    const later = new Date(NOW.getTime() + 12 * HOUR_MS);
    const cases: { signer: OcspSigner; at: Date; about?: string }[] = [
      { signer: { privateKey: responder.privateKey, certificate: responder.certificate, carried: true }, at: NOW },
      { signer: { privateKey: responder.privateKey, certificate: responder.certificate, carried: true }, at: later },
      { signer: { privateKey: uncertified.privateKey, certificate: uncertified.certificate, carried: true }, at: NOW },
      { signer: { privateKey: stranger.privateKey, certificate: stranger.pem, carried: true }, at: NOW },
      { signer: issuerSigner, at: NOW, about: verifying.serialNumber },
    ];
    const verdicts: unknown[] = [];
    for (const { signer, at, about } of cases) {
      publication.ocsp = { status: 'good', signer, at, about: about === undefined ? null : (certIds.get(about) ?? null) };
      verdicts.push(await verdictOf(await policyService(verifying, {}, () => at), signedOcsp));
    }
    assert.deepEqual(verdicts, [VALID, statusUnknown(NO_STATUS, '7203'), statusUnknown(NO_STATUS, '7203'), statusUnknown(NO_STATUS, '7203'), statusUnknown(NO_STATUS, '7203')]);
  });

  it('checks the responder of an answer fetched again in the background at the time it is fetched', async () => {
    const responder = await issued(demo, '7292', { extendedKeyUsage: [OCSP_SIGNING], notAfter: new Date(NOW.getTime() + 10 * HOUR_MS) });
    const signer = { privateKey: responder.privateKey, certificate: responder.certificate, carried: true };
    let clock = NOW;
    const service = await policyService(verifying, {}, () => clock);
    publication.ocsp = { status: 'good', signer, at: NOW, about: null };
    const first = await verdictOf(service, signedOcsp);
    // The answer, fresh from an hour before the tests' clock to a day after
    // it, is due again past three quarters of that time; the responder's
    // certificate has expired by then.
    clock = new Date(NOW.getTime() + 20 * HOUR_MS);
    publication.ocsp = { status: 'revoked', signer, at: clock, about: null };
    const requestsBefore = publication.requests.ocsp;
    const due = await verdictOf(service, signedOcsp);
    await asked(() => publication.requests.ocsp, requestsBefore + 1);
    const kept = await verdictOf(service, signedOcsp);
    clock = new Date(NOW.getTime() + 25 * HOUR_MS);
    assert.deepEqual([first, due, kept, await verdictOf(service, signedOcsp)], [VALID, VALID, VALID, statusUnknown(NO_STATUS, '7203')]);
  });

  it('takes a list fetched from a distribution point only from an issuer that may sign lists, and only as it is signed', async () => {
    const withoutListSigning = await intermediate(demo, '7301', { keyUsage: ['keyCertSign'] });
    const withListSigning = await intermediate(demo, '7302');
    const verdicts: unknown[] = [];
    for (const [by, serialNumber] of [
      [withoutListSigning, '7311'],
      [withListSigning, '7312'],
    ] as const) {
      const docx = await signedWith(await issued(by, serialNumber, { namedCurve: 'P-384', distributionPoints: [`${httpBase}/other.crl`] }));
      publication.otherList = await published([], NOW, null, by);
      verdicts.push(await verdictOf(await policyService(verifying, { revocationLists: demoList }), docx));
    }
    publication.list = await published([], NOW, null, await authority('Fictional stranger authority'));
    verdicts.push(await verdictOf(await policyService(verifying), signedHttp));
    assert.deepEqual(verdicts, [statusUnknown(NO_STATUS, '7311', 'CN=Fictional intermediate authority 7301'), VALID, statusUnknown(NO_STATUS, '7201')]);
  });

  it('takes a list fetched from a distribution point that names that point and covers every reason, and the certificates of its kind', async () => {
    const here = `${httpBase}/list.crl`;
    const scopes: ListScope[] = [
      { distributionPoint: `${httpBase}/elsewhere.crl` },
      { distributionPoint: here, someReasons: true },
      { distributionPoint: here, only: 'authorities' },
      { distributionPoint: here, only: 'end entities' },
    ];
    const verdicts: unknown[] = [];
    for (const scope of scopes) {
      publication.list = await published([], NOW, scope);
      verdicts.push(await verdictOf(await policyService(verifying), signedHttp));
    }
    assert.deepEqual(verdicts, [statusUnknown(NO_STATUS, '7201'), statusUnknown(NO_STATUS, '7201'), statusUnknown(NO_STATUS, '7201'), VALID]);
  });

  it('fetches no status when the setting forbids it, and keeps taking the lists given by hand', async () => {
    publication.list = await published(['7201']);
    const requestsBefore = publication.requests.http;
    assert.deepEqual(
      [await verdictOf(await policyService(verifying, { fetchStatuses: false }), signedHttp), await verdictOf(await policyService(verifying, { fetchStatuses: false, revocationLists: demoList }), signedHttp)],
      [statusUnknown('No revocation list gives the certificate status', '7201'), VALID],
    );
    assert.equal(publication.requests.http, requestsBefore);
  });

  it('asks no source for a certificate from which no certification path leads to a trust anchor', async () => {
    const stranger = await authority('Fictional stranger authority');
    const docx = await signedWith(await issued(stranger, '7209', { namedCurve: 'P-384', distributionPoints: [`${httpBase}/list.crl`] }), stranger.pem);
    publication.list = await published([]);
    const requestsBefore = publication.requests.http;
    assert.deepEqual(await verdictOf(await policyService(verifying), docx), { status: 'untrusted', reason: 'The signing certificate is not trusted', labelInformationPart: null });
    assert.equal(publication.requests.http, requestsBefore);
  });

  it('finds the status unknown when the source a certificate names cannot be reached, answers more than allowed, or gives none, unless a list given by hand gives it', async () => {
    publication.list = null;
    const verdicts = [
      await verdictOf(await policyService(verifying), signedUnreachable),
      await verdictOf(await policyService(verifying), signedHttp),
      await verdictOf(await policyService(verifying), signedLdap),
      await verdictOf(await policyService(verifying, { revocationLists: demoList }), signedHttp),
    ];
    publication.list = new Uint8Array(10 * 1024 * 1024 + 1);
    verdicts.push(await verdictOf(await policyService(verifying), signedHttp));
    assert.deepEqual(verdicts, [statusUnknown(UNREACHABLE, '7204'), statusUnknown(UNREACHABLE, '7201'), statusUnknown(UNREACHABLE, '7202'), VALID, statusUnknown(UNREACHABLE, '7201')]);
  });

  it('asks a source that failed again only a minute later, however many verifications need it meanwhile', async () => {
    publication.list = null;
    let clock = NOW;
    const service = await policyService(verifying, {}, () => clock);
    const requestsBefore = publication.requests.http;
    const verdicts = [await verdictOf(service, signedHttp), await verdictOf(service, signedHttp), await verdictOf(service, signedHttp)];
    assert.equal(publication.requests.http, requestsBefore + 1);
    clock = new Date(NOW.getTime() + 61 * 1000);
    verdicts.push(await verdictOf(service, signedHttp));
    assert.deepEqual(verdicts, Array(4).fill(statusUnknown(UNREACHABLE, '7201')));
    assert.equal(publication.requests.http, requestsBefore + 2);
  });

  it('fetches a list once for the certificates of an issuer that name the same distribution point', async () => {
    publication.list = await published(['7205']);
    const service = await policyService(verifying);
    const requestsBefore = publication.requests.http;
    assert.deepEqual([await verdictOf(service, signedHttp), await verdictOf(service, signedHttpToo)], [VALID, revoked()]);
    assert.equal(publication.requests.http, requestsBefore + 1);
  });

  it('takes a list fetched within the maximum age the deployment sets', async () => {
    const maxAge = { statusMaxAgeMs: 12 * HOUR_MS };
    // A list issued the day before the tests' clock, then an hour before it.
    publication.list = await published([]);
    const old = await verdictOf(await policyService(verifying, maxAge), signedHttp);
    publication.list = Buffer.from(
      (await revocationList(demo, [], { thisUpdate: new Date(NOW.getTime() - HOUR_MS), nextUpdate: new Date(NOW.getTime() + 28 * DAY_MS) })).replace(/-----(BEGIN|END) X509 CRL-----|\s/g, ''),
      'base64',
    );
    assert.deepEqual([old, await verdictOf(await policyService(verifying, maxAge), signedHttp)], [statusUnknown('The revocation list that gives the certificate status is older than the maximum age', '7201'), VALID]);
  });

  it('keeps a list it fetched while it stays fresh, fetches it again once three quarters of that time have passed, and finds the status unknown past its next update when its source no longer answers', async () => {
    let clock = NOW;
    const service = await policyService(verifying, {}, () => clock);
    publication.list = await published([]);
    const first = publication.requests.http;
    const fresh = [await verdictOf(service, signedHttp), await verdictOf(service, signedHttp)];
    assert.equal(publication.requests.http, first + 1);
    // The list, issued the day before the tests' clock, is due again four
    // weeks after it: three quarters of that time have passed three weeks on.
    clock = new Date(NOW.getTime() + 22 * DAY_MS);
    publication.list = await published(['7201'], clock);
    const due = await verdictOf(service, signedHttp);
    await asked(() => publication.requests.http, first + 2);
    const refreshed = await verdictOf(service, signedHttp);
    assert.deepEqual([...fresh, due, refreshed], [VALID, VALID, VALID, revoked()]);

    const unanswered = await policyService(verifying, {}, () => clock);
    clock = NOW;
    publication.list = await published([]);
    const cached = await verdictOf(unanswered, signedHttp);
    publication.list = null;
    clock = new Date(NOW.getTime() + 22 * DAY_MS);
    const stillFresh = await verdictOf(unanswered, signedHttp);
    clock = new Date(NOW.getTime() + 29 * DAY_MS);
    assert.deepEqual(
      [cached, stillFresh, await verdictOf(unanswered, signedHttp)],
      [VALID, VALID, statusUnknown('The revocation list that gives the certificate status is past its next update', '7201')],
    );
  });
});
