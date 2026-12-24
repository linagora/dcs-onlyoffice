import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { expect } from '@playwright/test';
import JSZip from 'jszip';
import { deploymentSetting } from './deployment.ts';
import { BINDING_NAMESPACE, SIGNATURE_NAMESPACE } from './docx.ts';

export interface XmlsecVerification {
  status: number | null;
  // "Manifests References (ok/all)", as xmlsec1 reports it.
  manifest: string | null;
}

// What the portal logs when it serves, to the Document Server or for a
// download, a stored file whose parts changed since signing.
export function changedSinceSigning(servedTo: 'document-server' | 'download', changedParts: string[]): unknown {
  return expect.objectContaining({ servedTo, reason: 'Parts changed since signing', changedParts });
}

// What the portal logs when it serves a stored file whose signature holds
// over unchanged parts but names another document, or none, or is not the
// latest it stored for the document.
export function signatureMismatch(servedTo: 'document-server' | 'download', reason: string): unknown {
  return expect.objectContaining({ servedTo, reason, changedParts: [] });
}

// The certificate of the demo authority that init-env.sh generated, the first
// of deploy/.env's trust anchors: verifiers trust binding signatures by it,
// and xmlsec1 takes the first certificate of a file.
export function demoAuthorityCertificate(): string {
  return Buffer.from(deploymentSetting('BINDING_TRUST_ANCHORS'), 'base64').toString('utf8');
}

const DAY_MS = 24 * 60 * 60 * 1000;

// A certificate revocation list of the demo authority that revokes a
// certificate given as base64-encoded PEM, as deploy/.env would hold it:
// made with OpenSSL's certificate authority, as an operator could, and fresh
// thirty days.
export async function demoRevocationList(revokedCertificate: string): Promise<string> {
  return demoAuthorityList([serialNumberOf(revokedCertificate)], ['-crldays', '30']);
}

// A revocation list of the demo authority that revokes nothing and is past
// its next update, as one is when the authority stops issuing them: issued
// forty days ago, due ten days ago.
export async function staleDemoRevocationList(): Promise<string> {
  const now = Date.now();
  return demoAuthorityList([], ['-crl_lastupdate', generalizedTime(new Date(now - 40 * DAY_MS)), '-crl_nextupdate', generalizedTime(new Date(now - 10 * DAY_MS))]);
}

// A list of the demo authority that revokes the certificates of these serial
// numbers, dated by the options of OpenSSL's certificate authority given, as
// base64-encoded PEM.
async function demoAuthorityList(serialNumbers: string[], dateOptions: string[]): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'revocation-list-'));
  try {
    const file = (name: string): string => path.join(directory, name);
    await writeFile(file('authority.key'), Buffer.from(deploymentSetting('BINDING_AUTHORITY_KEY'), 'base64'), { mode: 0o600 });
    await writeFile(file('authority.pem'), demoAuthorityCertificate());
    // The authority's database holds the revoked certificates alone, with a
    // far expiry.
    const revokedAt = databaseTime(new Date());
    await writeFile(file('index.txt'), serialNumbers.map((serialNumber) => `R\t491231235959Z\t${revokedAt}\t${serialNumber}\tunknown\t/CN=Revoked\n`).join(''));
    await writeFile(file('crlnumber'), '01\n');
    await writeFile(file('ca.cnf'), '[ ca ]\ndefault_ca = demo\n[ demo ]\ndatabase = index.txt\ncrlnumber = crlnumber\ndefault_md = sha256\n');
    execFileSync('openssl', ['ca', '-config', 'ca.cnf', '-gencrl', '-keyfile', 'authority.key', '-cert', 'authority.pem', ...dateOptions, '-out', 'list.pem'], {
      cwd: directory,
      stdio: 'pipe',
    });
    return (await readFile(file('list.pem'))).toString('base64');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// A time as OpenSSL's certificate database writes it: YYMMDDHHMMSSZ.
function databaseTime(time: Date): string {
  return time.toISOString().replace(/^\d\d|[-:T]|\.\d+/g, '');
}

// A time as OpenSSL's certificate authority reads a list's dates:
// YYYYMMDDHHMMSSZ.
function generalizedTime(time: Date): string {
  return time.toISOString().replace(/[-:T]|\.\d+/g, '');
}

// The serial number of a certificate given as base64-encoded PEM, as OpenSSL
// reads it, in upper-case hexadecimal.
export function serialNumberOf(certificate: string): string {
  return execFileSync('openssl', ['x509', '-noout', '-serial'], { input: Buffer.from(certificate, 'base64'), encoding: 'utf8' })
    .trim()
    .replace(/^serial=/, '');
}

// The body of a certificate given as base64-encoded PEM, as a signature's
// KeyInfo holds it.
export function certificateBody(certificate: string): string {
  return Buffer.from(certificate, 'base64')
    .toString('utf8')
    .replace(/-----[A-Z ]+-----|\s/g, '');
}

// The name and the text of a DOCX package's document label binding part.
async function bindingPartOf(zip: JSZip): Promise<{ name: string; xml: string }> {
  for (const name of Object.keys(zip.files).filter((file) => /^customXml\/item\d+\.xml$/.test(file))) {
    const xml = (await zip.file(name)?.async('string')) ?? '';
    const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    if (root?.namespaceURI === BINDING_NAMESPACE && root.localName === 'BindingInformation') {
      return { name, xml };
    }
  }
  throw new Error('The package holds no binding');
}

// Writes the package parts that pack:/// addresses name into `directory`, and
// gives the arguments that map xmlsec1's addresses to them.
async function mappedParts(zip: JSZip, uris: string[], directory: string): Promise<string[]> {
  const maps: string[] = [];
  for (const uri of uris) {
    // Percent-encoded characters, such as the brackets of
    // [Content_Types].xml, decoded.
    const name = decodeURIComponent(uri.replace('pack:///', ''));
    const target = path.join(directory, 'parts', name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, (await zip.file(name)?.async('uint8array')) ?? new Uint8Array());
    // xmlsec1 looks an address up decoded, then as written.
    for (const address of new Set([`pack:///${name}`, uri])) {
      maps.push(`--url-map:${address}`, target);
    }
  }
  return maps;
}

const C14N_11 = 'http://www.w3.org/2006/12/xml-c14n11';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#sha384';
const WSU_NAMESPACE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';

// What the portal logs when it serves a stored file whose binding another
// tool signed canonicalized with Canonical XML 1.1, as signedByAnotherTool
// does.
export function signedByAnotherToolEntry(servedTo: 'document-server' | 'download'): unknown {
  return expect.objectContaining({ servedTo, reason: `The canonicalization method is not supported: ${C14N_11}` });
}

// A copy of a DOCX package whose document label binding another tool signed,
// with xmlsec1 and a key and certificate of its own, as ADatP-4778.2 Annex A
// allows but the platform does not support: canonicalized with Canonical XML
// 1.1. The signature references the MetadataBinding by its identifier, which
// it needs, a Manifest of the parts the binding names, and the time of
// signing. It replaces any signature the binding held.
export async function signedByAnotherTool(docx: Uint8Array): Promise<Buffer> {
  const directory = await mkdtemp(path.join(tmpdir(), 'other-tool-'));
  try {
    const zip = await JSZip.loadAsync(docx);
    const binding = await bindingPartOf(zip);
    const unsigned = binding.xml.replace(/<Signature\b[\s\S]*<\/Signature>/, '');
    const parsed = new DOMParser().parseFromString(unsigned, 'text/xml');
    const id = parsed.getElementsByTagNameNS(BINDING_NAMESPACE, 'MetadataBinding')[0]?.getAttribute('Id') ?? null;
    if (id === null) {
      throw new Error('The binding holds no MetadataBinding with an identifier');
    }
    const parts = Array.from(parsed.getElementsByTagNameNS(BINDING_NAMESPACE, 'DataReference')).map((reference) => reference.getAttribute('URI') ?? '');
    const digest = `<DigestMethod Algorithm="${SHA384}"/><DigestValue/>`;
    const template =
      '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#" Id="other-tool-signature"><SignedInfo>' +
      `<CanonicalizationMethod Algorithm="${C14N_11}"/><SignatureMethod Algorithm="${ECDSA_SHA384}"/>` +
      `<Reference URI="#${id}"><Transforms><Transform Algorithm="${C14N_11}"/></Transforms>${digest}</Reference>` +
      `<Reference URI="#other-tool-parts" Type="http://www.w3.org/2000/09/xmldsig#Manifest">${digest}</Reference>` +
      `<Reference URI="#other-tool-time">${digest}</Reference>` +
      '</SignedInfo><SignatureValue/><KeyInfo><X509Data/></KeyInfo>' +
      `<Object><Manifest Id="other-tool-parts">${parts.map((uri) => `<Reference URI="${uri}">${digest}</Reference>`).join('')}</Manifest></Object>` +
      '<Object><SignatureProperties Id="other-tool-time"><SignatureProperty Target="#other-tool-signature">' +
      `<wsu:Timestamp xmlns:wsu="${WSU_NAMESPACE}"><wsu:Created>${new Date().toISOString()}</wsu:Created></wsu:Timestamp>` +
      '</SignatureProperty></SignatureProperties></Object></Signature>';
    // The signature first, as Annex D lays bindings out.
    await writeFile(path.join(directory, 'binding.xml'), unsigned.replace(/<(\w+:)?BindingInformation\b[^>]*>/, (start) => `${start}${template}`));
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-384', '-nodes', '-keyout', 'key.pem', '-out', 'certificate.pem', '-subj', '/CN=Fictional other tool', '-days', '1'],
      { cwd: directory, stdio: 'ignore' },
    );
    // xmlsec1 1.3 signs with the key given only once told to search keys
    // laxly; 1.2 does so always, and knows no --lax-key-search.
    const laxKeySearch = isXmlsec12() ? [] : ['--lax-key-search'];
    const result = spawnSync(
      'xmlsec1',
      [
        '--sign',
        ...laxKeySearch,
        '--privkey-pem',
        `${path.join(directory, 'key.pem')},${path.join(directory, 'certificate.pem')}`,
        '--id-attr:Id',
        `${BINDING_NAMESPACE}:MetadataBinding`,
        '--enabled-reference-uris',
        'same-doc,remote',
        ...(await mappedParts(zip, parts, directory)),
        '--output',
        path.join(directory, 'signed.xml'),
        path.join(directory, 'binding.xml'),
      ],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) {
      throw new Error(`xmlsec1 did not sign the binding: ${result.stderr}`);
    }
    zip.file(binding.name, await readFile(path.join(directory, 'signed.xml'), 'utf8'));
    return await zip.generateAsync({ type: 'nodebuffer' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Whether the xmlsec1 at hand is of the 1.2 series, as the CI's is, whose
// options differ from those of 1.3.
export function isXmlsec12(): boolean {
  return /xmlsec1 1\.2\./.test(execFileSync('xmlsec1', ['--version'], { encoding: 'utf8' }));
}

// Verifies the signature of a DOCX package's document label binding with
// xmlsec1, the independent verifier, against a certificate: xmlsec1 exits
// with 0 when the signature and the references of its SignedInfo hold, and
// reports how many of the package parts its Manifest references still match.
// The signature is the binding's first, the originator's, unless `signature`
// names another by its Id, such as that of alternative labels (ADR 0026).
export async function verifyBindingSignature(docx: Buffer, certificate: string, signature: string | null = null): Promise<XmlsecVerification> {
  const directory = await mkdtemp(path.join(tmpdir(), 'binding-'));
  try {
    const zip = await JSZip.loadAsync(docx);
    const binding = (await bindingPartOf(zip)).xml;
    // Every signature's Manifest references the same parts.
    const manifestReferences = [
      ...new Set(
        Array.from(new DOMParser().parseFromString(binding, 'text/xml').getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Manifest'))
          .flatMap((manifest) => Array.from(manifest.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Reference')))
          .map((reference) => reference.getAttribute('URI') ?? ''),
      ),
    ];
    const node = signature === null ? [] : ['--id-attr:Id', `${SIGNATURE_NAMESPACE}:Signature`, '--node-id', signature];
    const maps = await mappedParts(zip, manifestReferences, directory);
    await writeFile(path.join(directory, 'binding.xml'), binding);
    await writeFile(path.join(directory, 'certificate.pem'), certificate);
    // xmlsec1 1.3 prints its Manifest report only when verbose; 1.2 always
    // does, and knows no --verbose.
    const verbose = isXmlsec12() ? [] : ['--verbose'];
    const result = spawnSync(
      'xmlsec1',
      [
        '--verify',
        ...verbose,
        '--trusted-pem',
        path.join(directory, 'certificate.pem'),
        '--id-attr:Id',
        `${BINDING_NAMESPACE}:MetadataBinding`,
        ...node,
        '--enabled-reference-uris',
        'same-doc,remote',
        ...maps,
        path.join(directory, 'binding.xml'),
      ],
      { encoding: 'utf8' },
    );
    const report = /Manifests References \(ok\/all\): (\d+\/\d+)/.exec(`${result.stdout}${result.stderr}`);
    return { status: result.status, manifest: report?.[1] ?? null };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
