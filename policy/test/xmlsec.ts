import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Document, DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
// The arguments that have xmlsec1 take the Id, ID or id attribute of a
// MetadataBinding for its identifier, as other tools write it.
const ID_ATTRIBUTES = ['Id', 'ID', 'id'].flatMap((attribute) => [`--id-attr:${attribute}`, `${BINDING_NAMESPACE}:MetadataBinding`]);

export interface XmlsecVerification {
  status: number | null;
  // "Manifests References (ok/all)", as xmlsec1 reports it.
  manifest: string | null;
  // The package parts the signature's Manifest references.
  references: string[];
  // What xmlsec1 wrote, for the message of a test that fails.
  output: string;
}

// The package file a pack:/// address names: percent-encoded characters, such
// as the brackets of [Content_Types].xml, decoded.
function partNameOf(uri: string): string {
  return decodeURIComponent(uri.replace('pack:///', ''));
}

// Verifies a signed binding with xmlsec1, the independent verifier, against a
// certificate, with the package parts that its references name, in its
// Manifests or in its signed info, mapped to their pack:/// addresses.
// `alter` may change the extracted parts first. xmlsec1 verifies the first
// signature, or the one whose Id is `signatureId`.
export async function verifyWithXmlsec(
  docx: Uint8Array,
  bindingXml: string,
  certificate: string,
  alter: (directory: string) => Promise<void> = async () => {},
  signatureId: string | null = null,
): Promise<XmlsecVerification> {
  const directory = await mkdtemp(path.join(tmpdir(), 'binding-parts-'));
  try {
    const binding = new DOMParser().parseFromString(bindingXml, 'text/xml');
    const uris = Array.from(binding.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Manifest'))
      .flatMap((manifest) => Array.from(manifest.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Reference')))
      .map((reference) => reference.getAttribute('URI') ?? '');
    const maps = await mappedParts(await JSZip.loadAsync(docx), packReferencesOf(binding), directory);
    await alter(path.join(directory, 'parts'));
    await writeFile(path.join(directory, 'binding.xml'), bindingXml);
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
        ...ID_ATTRIBUTES,
        '--enabled-reference-uris',
        'empty,same-doc,remote',
        ...maps,
        // xmlsec1 finds a signature by its Id once told the attribute is one.
        ...(signatureId === null ? [] : [`--id-attr:Id`, `${SIGNATURE_NAMESPACE}:Signature`, '--node-id', signatureId]),
        path.join(directory, 'binding.xml'),
      ],
      { encoding: 'utf8' },
    );
    const output = `${result.stdout}${result.stderr}`;
    const report = /Manifests References \(ok\/all\): (\d+\/\d+)/.exec(output);
    return { status: result.status, manifest: report?.[1] ?? null, references: uris.map(partNameOf), output };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Signs a binding template with xmlsec1, as another tool would sign a
// document label binding: with the key given, whose certificate it writes in
// the template's empty X509Data, the package parts that the template's
// references name mapped to their pack:/// addresses, and the Id, ID or id
// attribute of a MetadataBinding taken for its identifier.
export async function signedWithXmlsec(docx: Uint8Array, template: string, key: { privateKey: string; certificate: string }): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const signed = await xmlsecSigned(template, key, 'binding', async (directory) => [
    ...ID_ATTRIBUTES,
    '--enabled-reference-uris',
    'empty,same-doc,remote',
    ...(await mappedParts(zip, packReferencesOf(new DOMParser().parseFromString(template, 'text/xml')), directory)),
  ]);
  return signed.toString('utf8');
}

// Signs a SPIF with xmlsec1, as a policy authority would: the SPIF holds a
// signature template, wherever its authority puts it, which xmlsec1 fills
// with the key given and writes its certificate in, if the template has an
// empty X509Data.
export function signedSpifWithXmlsec(template: string, key: { privateKey: string; certificate: string }): Promise<Uint8Array> {
  return xmlsecSigned(template, key, 'SPIF', async () => ['--id-attr:Id', 'http://www.xmlspif.org/spif:securityClassifications']);
}

// Signs a template with xmlsec1 and the key given, with the options that
// `optionsIn` gives from the folder where the template stands; `what` the
// template is names it in the error when xmlsec1 fails.
async function xmlsecSigned(
  template: string,
  key: { privateKey: string; certificate: string },
  what: string,
  optionsIn: (directory: string) => Promise<string[]>,
): Promise<Buffer> {
  const directory = await mkdtemp(path.join(tmpdir(), 'xmlsec-signing-'));
  try {
    await writeFile(path.join(directory, 'template.xml'), template);
    await writeFile(path.join(directory, 'key.pem'), key.privateKey);
    await writeFile(path.join(directory, 'certificate.pem'), key.certificate);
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
        ...(await optionsIn(directory)),
        '--output',
        path.join(directory, 'signed.xml'),
        path.join(directory, 'template.xml'),
      ],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) {
      throw new Error(`xmlsec1 did not sign the ${what}: ${result.stderr}`);
    }
    return await readFile(path.join(directory, 'signed.xml'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Whether the xmlsec1 at hand is of the 1.2 series, as the CI's is, whose
// options differ from those of 1.3.
function isXmlsec12(): boolean {
  return /xmlsec1 1\.2\./.test(execFileSync('xmlsec1', ['--version'], { encoding: 'utf8' }));
}

// The pack:/// addresses that a binding's references name, in its Manifests
// or in its signed info.
function packReferencesOf(binding: Document): string[] {
  return Array.from(binding.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Reference'))
    .map((reference) => reference.getAttribute('URI') ?? '')
    .filter((uri) => uri.startsWith('pack:///'));
}

// Writes the package parts that pack:/// addresses name into `directory`, and
// gives the arguments that map xmlsec1's addresses to them.
async function mappedParts(zip: JSZip, uris: readonly string[], directory: string): Promise<string[]> {
  const maps: string[] = [];
  for (const uri of uris) {
    const name = partNameOf(uri);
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
