import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import JSZip from 'jszip';
import type { StoredJournalEntry } from '../src/journal.ts';
import { protectedByKasKey } from '../src/protected-by-kas-key.ts';

const KAS_URL = 'https://tdf.fictional.test/kas';

// An envelope as the OpenTDF SDK writes it, down to what tells the KAS key
// it was sealed for: its manifest's key access objects.
async function envelopeSealedFor(...keyIds: string[]): Promise<string> {
  const envelope = new JSZip();
  envelope.file(
    '0.manifest.json',
    JSON.stringify({
      encryptionInformation: { keyAccess: keyIds.map((kid) => ({ type: 'hybrid-wrapped', url: KAS_URL, kid })) },
      payload: { url: '0.payload' },
    }),
  );
  envelope.file('0.payload', 'fictional ciphertext');
  return (await envelope.generateAsync({ type: 'nodebuffer' })).toString('base64');
}

// A stored text document whose Custom XML parts hold these portions, as the
// panel writes their parts.
async function documentWithPortions(portions: { id: string; envelope: string }[]): Promise<Buffer> {
  const document = new JSZip();
  document.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>');
  portions.forEach(({ id, envelope }, index) => {
    document.file(
      `customXml/item${index + 1}.xml`,
      `<dcs:portion xmlns:dcs="urn:linagora:dcs:portion:1" id="${id}" version="1" label="DR"><dcs:label/><dcs:content encoding="ztdf">${envelope}</dcs:content></dcs:portion>`,
    );
  });
  return document.generateAsync({ type: 'nodebuffer' });
}

const NO_EXPORTS = { sealedCopyExports: async (): Promise<StoredJournalEntry[]> => [] };

describe('what a KAS key protects', () => {
  let documents: string;

  beforeEach(async () => {
    documents = await mkdtemp(path.join(tmpdir(), 'protected-by-kas-key-'));
  });

  afterEach(async () => {
    await rm(documents, { recursive: true, force: true });
  });

  it('lists the stored documents that hold a portion sealed for the key, with those portions', async () => {
    await writeFile(
      path.join(documents, 'movement-order.docx'),
      await documentWithPortions([
        { id: 'portion-a', envelope: await envelopeSealedFor('hybrid-1') },
        { id: 'portion-b', envelope: await envelopeSealedFor('hybrid-2') },
      ]),
    );
    await writeFile(path.join(documents, 'supply-plan.docx'), await documentWithPortions([{ id: 'portion-c', envelope: await envelopeSealedFor('hybrid-2') }]));

    const protectedByKey =await protectedByKasKey('hybrid-1', documents, NO_EXPORTS);

    assert.deepEqual(protectedByKey.documents, [{ id: 'movement-order', name: 'movement-order.docx', portions: ['portion-a'] }]);
  });

  it('finds the portions of a workbook as those of a text document', async () => {
    await writeFile(path.join(documents, 'fuel-count.xlsx'), await documentWithPortions([{ id: 'portion-f', envelope: await envelopeSealedFor('hybrid-1') }]));

    const protectedByKey =await protectedByKasKey('hybrid-1', documents, NO_EXPORTS);

    assert.deepEqual(protectedByKey.documents, [{ id: 'fuel-count', name: 'fuel-count.xlsx', portions: ['portion-f'] }]);
  });

  // A report that leaves out what it could not read would understate what
  // the key protects.
  it('lists apart the files and the envelopes it cannot read, and goes on', async () => {
    await writeFile(path.join(documents, 'damaged-file.docx'), 'not a package');
    await writeFile(
      path.join(documents, 'damaged-envelope.docx'),
      await documentWithPortions([
        { id: 'portion-d', envelope: Buffer.from('not an envelope').toString('base64') },
        { id: 'portion-e', envelope: await envelopeSealedFor('hybrid-1') },
      ]),
    );

    const protectedByKey =await protectedByKasKey('hybrid-1', documents, NO_EXPORTS);

    assert.deepEqual(
      protectedByKey.unreadable.map(({ documentId, portionId }) => [documentId, portionId]),
      [
        ['damaged-envelope', 'portion-d'],
        ['damaged-file', null],
      ],
    );
    assert.deepEqual(protectedByKey.documents, [{ id: 'damaged-envelope', name: 'damaged-envelope.docx', portions: ['portion-e'] }]);
  });

  it('lists the sealed copies exported under the key, and apart those exported before the journal named keys', async () => {
    const exported = (id: string, documentId: string, fields: Record<string, unknown>): StoredJournalEntry => ({
      id,
      recordedAt: new Date('2026-12-10T09:00:00Z'),
      category: 'export',
      message: 'Sealed copy exported',
      documentId,
      people: [{ role: 'exporter', id: 'alice', name: 'Alice Martin', email: 'alice@fictional.test' }],
      fields,
    });
    const journal = {
      sealedCopyExports: async (): Promise<StoredJournalEntry[]> => [
        exported('1', 'movement-order', { label: 'DR' }),
        exported('2', 'movement-order', { label: 'DR', kasKeyId: 'hybrid-1' }),
        exported('3', 'supply-plan', { label: 'DR', kasKeyId: 'hybrid-2' }),
      ],
    };

    const protectedByKey =await protectedByKasKey('hybrid-1', documents, journal);

    assert.deepEqual(
      protectedByKey.sealedCopies.map((entry) => entry.id),
      ['2'],
    );
    assert.deepEqual(
      protectedByKey.exportsNamingNoKey.map((entry) => entry.id),
      ['1'],
    );
  });

  // A copy sealed for a later key still holds the stored file's portions in
  // their own envelopes: whoever opened it holds those of the key.
  it('lists a sealed copy under the keys of the portions it holds, as under its own', async () => {
    const exported = (id: string, fields: Record<string, unknown>): StoredJournalEntry => ({
      id,
      recordedAt: new Date('2026-12-12T09:00:00Z'),
      category: 'export',
      message: 'Sealed copy exported',
      documentId: 'movement-order',
      people: [{ role: 'exporter', id: 'alice', name: 'Alice Martin', email: 'alice@fictional.test' }],
      fields,
    });
    const journal = {
      sealedCopyExports: async (): Promise<StoredJournalEntry[]> => [
        exported('4', { label: 'DR', kasKeyId: 'hybrid-2', portionKasKeyIds: ['hybrid-1', 'hybrid-2'] }),
        exported('5', { label: 'DR', kasKeyId: 'hybrid-2', portionKasKeyIds: ['hybrid-2'] }),
      ],
    };

    const protectedByKey =await protectedByKasKey('hybrid-1', documents, journal);

    assert.deepEqual(
      protectedByKey.sealedCopies.map((entry) => entry.id),
      ['4'],
    );
  });
});
