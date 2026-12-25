import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { crc32 } from 'node:zlib';
import { type BoundLabel, EnvelopeClient, type LabelBinding, type OpenedSealedCopy, type SealedCopyOpener } from '../src/envelopes.ts';
import type { LabelView, PolicyService } from '../src/policy.ts';
import { SealedCopyReader } from '../src/sealed-copies.ts';

// A label of the demo policy, as the policy service describes it, with the
// attribute values an envelope carries for it and a stand-in for its
// ADatP-4774 XML, which only the fake policy service below reads.
interface DemoLabel {
  view: LabelView;
  attributes: string[];
  xml: string;
}

const DEMO_ATTRIBUTES = 'https://demo-fr.dcs.linagora.com/attr';
const DIFFUSION_RESTREINTE_ATTRIBUTE = `${DEMO_ATTRIBUTES}/classification/value/diffusion-restreinte`;

const DIFFUSION_RESTREINTE: DemoLabel = {
  view: {
    code: 'DEMO-FR:2',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [],
    marking: { text: 'DIFFUSION RESTREINTE', color: '#E8590C' },
  },
  attributes: [DIFFUSION_RESTREINTE_ATTRIBUTE],
  xml: '<originatorConfidentialityLabel>DIFFUSION RESTREINTE</originatorConfidentialityLabel>',
};
// The same label with the informative category MORE RESTRICTIVE PORTIONS,
// which a document label takes and no clearance depends on: the same
// attribute values.
const DIFFUSION_RESTREINTE_WITH_PORTIONS: DemoLabel = {
  view: {
    code: 'DEMO-FR:2/3.1',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [{ tagSet: 'Composition', type: 'INFORMATIVE', values: ['MORE RESTRICTIVE PORTIONS'] }],
    marking: { text: 'DIFFUSION RESTREINTE – MORE RESTRICTIVE PORTIONS', color: '#E8590C' },
  },
  attributes: [DIFFUSION_RESTREINTE_ATTRIBUTE],
  xml: '<originatorConfidentialityLabel>DIFFUSION RESTREINTE with portions</originatorConfidentialityLabel>',
};
const SPECIAL_FRANCE: DemoLabel = {
  view: {
    code: 'DEMO-FR:2/1.1',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [{ tagSet: 'Special Handling', type: 'RESTRICTIVE', values: ['SPECIAL FRANCE'] }],
    marking: { text: 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE', color: '#E8590C' },
  },
  attributes: [DIFFUSION_RESTREINTE_ATTRIBUTE, `${DEMO_ATTRIBUTES}/special-handling/value/special-france`],
  xml: '<originatorConfidentialityLabel>SPECIAL FRANCE</originatorConfidentialityLabel>',
};
const DEMO_LABELS = [DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE_WITH_PORTIONS, SPECIAL_FRANCE];

// A stand-in for ADatP-4774 XML that designates no label of the policy.
const NO_LABEL_XML = '<originatorConfidentialityLabel>UNKNOWN</originatorConfidentialityLabel>';

const COPY = new TextEncoder().encode('a sealed copy');
const FILE = new TextEncoder().encode('the file inside the copy');

// OpenTDF as the upload page reaches it: it gives one outcome for the copy,
// and keeps the copies it was asked to open.
class FakeOpenTdf implements SealedCopyOpener {
  outcome: OpenedSealedCopy = { status: 'denied' };
  readonly opened: Uint8Array[] = [];

  async openCopy(copy: Uint8Array): Promise<OpenedSealedCopy> {
    this.opened.push(copy);
    return this.outcome;
  }
}

// The policy service as the page asks it about labels: it knows the labels of
// the demo policy above, keeps the questions it is asked, and may refuse to
// answer.
class FakePolicyService implements PolicyService {
  answering = true;
  readonly questions: string[] = [];

  async readLabel(xml: string): Promise<LabelView | null> {
    this.#ask(`the label of ${xml}`);
    return DEMO_LABELS.find((label) => label.xml === xml)?.view ?? null;
  }

  async attributesOf(code: string): Promise<string[] | null> {
    this.#ask(`the attribute values of ${code}`);
    return DEMO_LABELS.find((label) => label.view.code === code)?.attributes ?? null;
  }

  #ask(question: string): void {
    this.questions.push(question);
    if (!this.answering) {
      throw new Error('The policy service did not answer');
    }
  }
}

function newReader(): { reader: SealedCopyReader; openTdf: FakeOpenTdf; policyService: FakePolicyService } {
  const openTdf = new FakeOpenTdf();
  const policyService = new FakePolicyService();
  return { reader: new SealedCopyReader(openTdf, policyService), openTdf, policyService };
}

// A copy sealed for a label's attribute values, as OpenTDF opens it, with the
// document label bound to it, given by its XML, and how it was bound.
function opened(sealedFor: DemoLabel, boundXml: string, binding: LabelBinding): OpenedSealedCopy {
  const boundLabel: BoundLabel = { text: boundXml, binding };
  return { status: 'opened', file: FILE, attributes: sealedFor.attributes, boundLabel };
}

describe("the upload page's reading of a sealed copy", () => {
  it('refuses a copy whose key OpenTDF does not give, and asks the policy service nothing', async () => {
    const { reader, openTdf, policyService } = newReader();
    openTdf.outcome = { status: 'denied' };

    assert.deepEqual(await reader.read(COPY), { status: 'denied' });
    assert.deepEqual(policyService.questions, []);
    assert.deepEqual(openTdf.opened, [COPY]);
  });

  it('gives the file of a copy whose document label the label authority bound and whose attribute values it gives', async () => {
    const { reader, openTdf } = newReader();
    openTdf.outcome = opened(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE.xml, 'label-authority');

    assert.deepEqual(await reader.read(COPY), { status: 'opened', file: FILE, label: DIFFUSION_RESTREINTE.view, labelSigned: true });
  });

  for (const binding of ['unverified', 'envelope-key'] as const) {
    it(`gives the file of a copy whose binding the label authority did not sign (${binding}), and says so`, async () => {
      const { reader, openTdf } = newReader();
      openTdf.outcome = opened(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE.xml, binding);

      assert.deepEqual(await reader.read(COPY), { status: 'opened', file: FILE, label: DIFFUSION_RESTREINTE.view, labelSigned: false });
    });
  }

  it('takes a document label whose informative category the copy has no attribute value for', async () => {
    const { reader, openTdf } = newReader();
    openTdf.outcome = opened(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE_WITH_PORTIONS.xml, 'label-authority');

    assert.deepEqual(await reader.read(COPY), { status: 'opened', file: FILE, label: DIFFUSION_RESTREINTE_WITH_PORTIONS.view, labelSigned: true });
  });

  it('refuses a copy whose bound label gives other attribute values than the copy carries, whoever bound it', async () => {
    for (const binding of ['label-authority', 'unverified', 'envelope-key'] as const) {
      const { reader, openTdf } = newReader();
      // Sealed for DIFFUSION RESTREINTE, with SPECIAL FRANCE bound to it.
      openTdf.outcome = opened(DIFFUSION_RESTREINTE, SPECIAL_FRANCE.xml, binding);

      assert.deepEqual(await reader.read(COPY), { status: 'mislabelled' }, binding);
    }
  });

  it('refuses a copy whose bound label designates no label of the security policy', async () => {
    const { reader, openTdf } = newReader();
    openTdf.outcome = opened(DIFFUSION_RESTREINTE, NO_LABEL_XML, 'unverified');

    assert.deepEqual(await reader.read(COPY), {
      status: 'failed',
      reason: 'the label bound to the sealed copy designates no label of the security policy',
      retry: false,
    });
  });

  it('gives a failure of OpenTDF as it is', async () => {
    const { reader, openTdf } = newReader();
    openTdf.outcome = { status: 'failed', reason: 'the key service did not answer', retry: true };

    assert.deepEqual(await reader.read(COPY), { status: 'failed', reason: 'the key service did not answer', retry: true });
  });

  it('gives a failure worth retrying when the policy service cannot be asked, and asks it again at the next reading', async () => {
    const { reader, openTdf, policyService } = newReader();
    openTdf.outcome = opened(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE.xml, 'label-authority');
    policyService.answering = false;

    assert.deepEqual(await reader.read(COPY), { status: 'failed', reason: 'the policy service could not check its label', retry: true });

    policyService.answering = true;
    assert.deepEqual(await reader.read(COPY), { status: 'opened', file: FILE, label: DIFFUSION_RESTREINTE.view, labelSigned: true });
  });
});

// The platform, and its KAS at the address the copies it seals name.
const PLATFORM = 'https://opentdf.example';
const KAS = `${PLATFORM}/kas`;
const LABEL_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';

// A ZIP archive that stores its entries as they are: what a ZTDF object is,
// besides its content.
function zipOf(entries: Record<string, Uint8Array>): Uint8Array {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const fileName = Buffer.from(name);
    const checksum = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(content.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(fileName.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, fileName, Buffer.from(content));
    directory.push(entry, fileName);
    offset += local.length + fileName.length + content.length;
  }
  const directorySize = directory.reduce((size, part) => size + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

const base64url = (value: string | Uint8Array): string => Buffer.from(value).toString('base64url');

// A JWS binding with the given header, whose signature these tests never
// check.
function jwsBinding(header: string): { method: string; signature: string } {
  return { method: 'jws', signature: `${base64url(header)}.${base64url('{}')}.${base64url(new Uint8Array(64))}` };
}

// The label assertion of a sealed copy, bound with an ES256 signature that
// names no key, as the label authority's does.
function labelAssertion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'document-label',
    type: 'handling',
    scope: 'tdo',
    appliesToState: 'unencrypted',
    statement: { format: 'xml-structured', schema: LABEL_NAMESPACE, value: DIFFUSION_RESTREINTE.xml },
    binding: jwsBinding('{"alg":"ES256"}'),
    ...overrides,
  };
}

// A sealed copy whose manifest names the given KAS addresses, one key access
// object each, and holds the given assertions.
function sealedCopy({ keyAccess = [KAS], assertions = [labelAssertion()] }: { keyAccess?: string[]; assertions?: object[] } = {}): Uint8Array {
  const policy = { uuid: 'fictional-policy', body: { dataAttributes: [{ attribute: DIFFUSION_RESTREINTE_ATTRIBUTE }], dissem: [] } };
  const manifest = {
    payload: { type: 'reference', url: '0.payload', protocol: 'zip', isEncrypted: true, mimeType: 'application/octet-stream' },
    encryptionInformation: {
      type: 'split',
      keyAccess: keyAccess.map((url) => ({ type: 'hybrid-wrapped', url, protocol: 'kas', wrappedKey: '', policyBinding: { alg: 'HS256', hash: '' }, kid: 'fictional-key' })),
      method: { algorithm: 'AES-256-GCM', isStreamable: true, iv: '' },
      integrityInformation: { rootSignature: { alg: 'HS256', sig: '' }, segmentHashAlg: 'GMAC', segmentSizeDefault: 1_048_576, encryptedSegmentSizeDefault: 1_048_604, segments: [] },
      policy: Buffer.from(JSON.stringify(policy)).toString('base64'),
    },
    assertions,
  };
  return zipOf({ '0.manifest.json': new TextEncoder().encode(JSON.stringify(manifest)), '0.payload': new Uint8Array(32) });
}

describe('the reading of a sealed copy by the platform client, before it asks for any key', () => {
  const requests: string[] = [];
  const realFetch = globalThis.fetch;

  // Whatever the page asks for over the network is recorded, and fails: the
  // tests reach no platform.
  beforeEach(() => {
    requests.length = 0;
    globalThis.fetch = async (input) => {
      requests.push(String(input instanceof Request ? input.url : input));
      throw new Error('Nothing answers in a test');
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const refusals: [string, Uint8Array, string][] = [
    ['names another KAS', sealedCopy({ keyAccess: ['https://kas.example/kas'] }), "the sealed copy names a key service other than the platform's"],
    ['names the platform with another path', sealedCopy({ keyAccess: [`${PLATFORM}/other/kas`] }), "the sealed copy names a key service other than the platform's"],
    ['names the platform with a trailing slash', sealedCopy({ keyAccess: [`${KAS}/`] }), "the sealed copy names a key service other than the platform's"],
    ['names the platform and another KAS', sealedCopy({ keyAccess: [KAS, 'https://kas.example/kas'] }), "the sealed copy names a key service other than the platform's"],
    ['names no KAS', sealedCopy({ keyAccess: [] }), "the sealed copy names a key service other than the platform's"],
    ['holds no document label assertion', sealedCopy({ assertions: [] }), 'the sealed copy does not hold exactly one document label'],
    [
      'holds only the label assertion of a portion',
      sealedCopy({ assertions: [labelAssertion({ id: 'portion-label' })] }),
      'the sealed copy does not hold exactly one document label',
    ],
    ['holds two document label assertions', sealedCopy({ assertions: [labelAssertion(), labelAssertion()] }), 'the sealed copy does not hold exactly one document label'],
    [
      'holds a document label assertion whose statement is no ADatP-4774 label',
      sealedCopy({ assertions: [labelAssertion({ statement: { format: 'xml-structured', schema: 'urn:example:other', value: '<label/>' } })] }),
      'the sealed copy does not hold exactly one document label',
    ],
    [
      'holds a document label assertion without a statement',
      sealedCopy({ assertions: [{ ...labelAssertion(), statement: undefined }] }),
      'the sealed copy does not hold exactly one document label',
    ],
    // The SDK would check such a binding with the key its header names
    // (DSPX-1561), which anyone able to edit the copy could have written.
    [
      'holds a label binding whose JWS header names a key',
      sealedCopy({ assertions: [labelAssertion({ binding: jwsBinding('{"alg":"ES256","jwk":{"kty":"EC","crv":"P-256"}}') })] }),
      'the sealed copy is damaged',
    ],
  ];
  for (const [kind, copy, reason] of refusals) {
    it(`refuses a copy that ${kind}, and asks nobody for a key`, async () => {
      const client = new EnvelopeClient(PLATFORM);

      assert.deepEqual(await client.openCopy(copy), { status: 'failed', reason, retry: false });
      assert.deepEqual(requests, []);
    });
  }

  it('goes on to the label authority once a copy names the platform alone and holds one document label assertion', async () => {
    const client = new EnvelopeClient(PLATFORM);

    // The label authority's keys are the first thing asked, and the stand-in
    // network fails: the copy passed the checks of its manifest.
    assert.deepEqual(await client.openCopy(sealedCopy()), { status: 'failed', reason: 'Nothing answers in a test', retry: true });
    assert.deepEqual(requests, ['/api/policy/labels/assertion-keys']);
  });

  it('goes on to the key service when the policy service publishes no key of the label authority, as when it knows the status of none of their certificates', async () => {
    globalThis.fetch = async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push(url);
      if (url === '/api/policy/labels/assertion-keys') {
        return Response.json({ keys: [] });
      }
      throw new Error('Nothing answers in a test');
    };
    const client = new EnvelopeClient(PLATFORM);

    // The binding stands unverified, so the copy is read on, and fails at the
    // key service, which the tests do not reach.
    const opening = await client.openCopy(sealedCopy());
    assert.deepEqual(requests, ['/api/policy/labels/assertion-keys']);
    assert.ok(opening.status === 'failed' && /rewrap/.test(opening.reason), `the copy is read on to the key service: ${JSON.stringify(opening)}`);
  });
});
