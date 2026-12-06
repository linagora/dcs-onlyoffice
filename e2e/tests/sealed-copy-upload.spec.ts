import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { documentLogEntries, portalLog, portalLogEntries } from './support/deployment.ts';
import { browserFetch, openedDocumentId, openNewDocument } from './support/documents.ts';
import { DOCX_TYPE } from './support/docx.ts';
import { DOCUMENT_LABEL_ASSERTION_ID, envelopeManifestOf, envelopeNamingKas, envelopeWithLabelBoundByOwnKey } from './support/envelopes.ts';
import { expect, test } from './support/fixtures.ts';
import { journalRow } from './support/journal.ts';
import { field, stringField } from './support/json.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, insertPortion, shownPortions, storedDocx, storedFile } from './support/portions.ts';
import { demoAuthorityCertificate, verifyBindingSignature } from './support/signature.ts';
import { sealedCopyFile, submitSealedCopy, uploadedDocumentId } from './support/uploads.ts';

const RELEASABLE_TO_NATO = 'DIFFUSION RESTREINTE – DIFFUSION OTAN';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
// The demo SPIF's codes for the labels these tests bind. DIFFUSION RESTREINTE
// with the informative category MORE RESTRICTIVE PORTIONS gives the attribute
// values that it gives without it, which no clearance depends on: a sealed
// copy of one carries the other's attributes.
const CODES = {
  diffusionRestreinte: 'DEMO-FR:2',
  diffusionRestreinteWithPortions: 'DEMO-FR:2/3.1',
  specialFrance: 'DEMO-FR:2/1.1',
  nato: 'DEMO-FR:2/2.1',
  natoWithPortions: 'DEMO-FR:2/2.1/3.1',
} as const;
// A DOCX that the panel never labelled: the portal's template.
const TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
const REPORT_NAME = 'Fictional sealed report.docx';
// The paths of the portal that the page's script reaches: the form's, and the
// relay's address for the KAS's key request.
const UPLOAD_PATH = '/documents/upload';
const REWRAP_PATH = '/api/opentdf/kas.AccessService/Rewrap';

// A document stored with a base label, as an upload leaves it: signed by the
// portal, and never saved by an editing session afterwards.
async function uploadedReport(page: Page, base: string): Promise<string> {
  return uploadedDocumentId(page, { name: REPORT_NAME, mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) }, base);
}

// The sealed copy that the portal exports of a document.
async function exportedCopy(page: Page, documentId: string): Promise<Buffer> {
  const response = await browserFetch(page, `/documents/${documentId}/export`);
  expect(response.status).toBe(200);
  return response.body;
}

// The ADatP-4774 XML of a label, as the policy service gives it through the
// portal's relay.
async function labelXml(page: Page, code: string): Promise<string> {
  const answer = await browserFetch(page, '/api/policy/policies/DEMO-FR/labels/adatp4774', 'POST', { code });
  const body: unknown = JSON.parse(answer.body.toString('utf8'));
  const xml = stringField(body, 'xml');
  if (answer.status !== 200 || xml === null) {
    throw new Error(`The policy service gave no XML for label ${code}`);
  }
  return xml;
}

// The label that a sealed copy binds to its document, as its XML.
async function boundLabelXml(copy: Buffer): Promise<string> {
  const { assertions } = await envelopeManifestOf(copy.toString('base64'));
  const xml = assertions.find((assertion) => assertion.id === DOCUMENT_LABEL_ASSERTION_ID)?.statementValue ?? null;
  if (xml === null) {
    throw new Error('The sealed copy binds no label to its document');
  }
  return xml;
}

// A sealed copy whose document label is another, or the same, bound again as
// anyone able to edit the copy could: with a key of their own, which the label
// authority does not publish, so that it never signed this binding.
async function copyBoundByOwnKey(copy: Buffer, labelXml: string, header: 'naming the key' | 'naming no key' = 'naming no key'): Promise<Buffer> {
  return Buffer.from(await envelopeWithLabelBoundByOwnKey(copy.toString('base64'), labelXml, header, { assertionId: DOCUMENT_LABEL_ASSERTION_ID }), 'base64');
}

// The paths of the requests that a page sends from now on to a path.
function watchRequests(page: Page, path: string): string[] {
  const paths: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === path) {
      paths.push(pathname);
    }
  });
  return paths;
}

// The entries of the portal's log since `since` that say a document was
// uploaded, whatever the document.
function uploadEntries(since: Date): unknown[] {
  return portalLogEntries(since).filter((entry) => String(field(entry, 'msg')).startsWith('Document uploaded'));
}

// What the journal holds of an upload, apart from the fields every entry has.
function uploadEntry(fields: Record<string, unknown>): unknown {
  return expect.objectContaining({ ...fields, time: expect.any(Number) });
}

test(
  'a person whose clearance allows the label of a sealed copy uploads it, and the portions their clearance does not allow stay unreadable',
  { tag: '@cross-browser' },
  async ({ page, browser }) => {
    const since = new Date();
    // A document releasable to NATO, with a portion for French readers only
    // and one for the allies: its sealed copy carries DIFFUSION RESTREINTE and
    // NATO, which the second reader's clearance allows.
    const documentId = await openNewDocument(page, 'exercise-northwind.docx');
    await pluginPanel(page).getByLabel('Base label').selectOption({ label: RELEASABLE_TO_NATO });
    const frenchOnly = markedText('Fictional French-only paragraph in a sealed copy');
    const releasable = markedText('Fictional releasable paragraph in a sealed copy');
    await insertPortion(page, { marking: SPECIAL_FRANCE, text: frenchOnly });
    await insertPortion(page, { marking: RELEASABLE_TO_NATO, text: releasable });
    await forceSavedDocx(
      page,
      documentId,
      (docx) => docx.portionParts.length === 2 && docx.bindings[0]?.signed === true && docx.bindings[0].label?.categories.some((category) => category.tagName === 'Composition') === true,
    );
    const copy = await exportedCopy(page, documentId);
    const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);

    await submitSealedCopy(bob, sealedCopyFile(copy, REPORT_NAME));

    // The label authority signed the copy's label: nothing stops the upload.
    const uploadedId = await openedDocumentId(bob);
    await expect
      .poll(() => shownPortions(bob))
      .toEqual([
        { marking: RELEASABLE_TO_NATO, text: releasable, notice: null },
        { marking: SPECIAL_FRANCE, text: null, notice: 'Access denied' },
      ]);
    // The document is stored as any upload is: its base label, its portions
    // in their envelopes and a binding the portal signed afresh.
    const stored = await storedDocx(bob, uploadedId);
    expect(stored.baseLabel).toBe(CODES.nato);
    expect(stored.portionParts.map((part) => part.encoding)).toEqual(['ztdf', 'ztdf']);
    expect(await verifyBindingSignature(await storedFile(bob, uploadedId), demoAuthorityCertificate())).toEqual({
      status: 0,
      manifest: `${stored.bindableParts.length}/${stored.bindableParts.length}`,
    });
    // The journal says that the file came in a sealed copy, and with which
    // document label; the portal never saw the portions' text.
    await expect
      .poll(() => documentLogEntries(since, 'Document uploaded from a sealed copy', uploadedId))
      .toEqual([
        uploadEntry({ base: CODES.nato, read: { code: CODES.nato, source: 'base-label' }, signature: 'matched', lowering: false, user: 'bob', sealedCopyLabel: CODES.natoWithPortions }),
      ]);
    expect(documentLogEntries(since, 'Document uploaded', uploadedId)).toEqual([]);
    expect(portalLog(since)).not.toContain(frenchOnly);
    expect(portalLog(since)).not.toContain(releasable);
    const row = await journalRow(page, { document: uploadedId, category: 'upload' }, 'Document uploaded from a sealed copy');
    await expect(row).toContainText('Upload');
    await expect(row).toContainText('Bob Walker');
    await expect(row).toContainText(CODES.natoWithPortions);
    await bob.context().close();
  },
);

test('a person whose clearance does not allow the label of a sealed copy is refused as access refused, and nothing is stored', async ({ page, browser }) => {
  const copy = await exportedCopy(page, await uploadedReport(page, CODES.diffusionRestreinte));
  const chloe = await signedInPage(browser, DEMO_ACCOUNTS.chloe);
  const since = new Date();
  const uploads = watchRequests(chloe, UPLOAD_PATH);
  const keyRequests = watchRequests(chloe, REWRAP_PATH);

  await submitSealedCopy(chloe, sealedCopyFile(copy, REPORT_NAME));

  await expect(chloe.getByTestId('upload-status')).toHaveText('Access refused: your clearance does not allow the label of this sealed copy. Nothing was uploaded.');
  // The KAS decided, on the copy's attribute values, and the file never left
  // the browser.
  expect(keyRequests.length).toBeGreaterThan(0);
  expect(uploads).toEqual([]);
  expect(uploadEntries(since)).toEqual([]);
  await chloe.context().close();
});

test('a copy whose bound label gives other attribute values than the copy carries is refused, and nothing is stored', async ({ page }) => {
  // A copy sealed for the readers of SPÉCIAL FRANCE, with the label of the
  // documents releasable to NATO bound to it, by a key of the forger's own.
  const copy = await exportedCopy(page, await uploadedReport(page, CODES.specialFrance));
  const mislabelled = await copyBoundByOwnKey(copy, await labelXml(page, CODES.nato));
  const since = new Date();
  const uploads = watchRequests(page, UPLOAD_PATH);

  await submitSealedCopy(page, sealedCopyFile(mislabelled, REPORT_NAME));

  await expect(page.getByTestId('upload-status')).toHaveText("Not uploaded: the label bound to this sealed copy does not match the copy's access rules.");
  expect(uploads).toEqual([]);
  expect(uploadEntries(since)).toEqual([]);
});

test('a copy whose label the label authority did not sign uploads, once the person has been warned', async ({ page }) => {
  const documentId = await uploadedReport(page, CODES.specialFrance);
  const copy = await exportedCopy(page, documentId);
  // The label is the copy's own: only its binding is another's.
  const unsigned = await copyBoundByOwnKey(copy, await boundLabelXml(copy));
  const since = new Date();
  const uploads = watchRequests(page, UPLOAD_PATH);

  await submitSealedCopy(page, sealedCopyFile(unsigned, REPORT_NAME));

  const status = page.getByTestId('upload-status');
  await expect(status).toContainText('The label authority did not sign the label bound to this sealed copy');
  await expect(status).toContainText(SPECIAL_FRANCE);
  expect(uploads).toEqual([]);
  await page.getByRole('button', { name: 'Upload anyway' }).click();

  const uploadedId = await openedDocumentId(page);
  expect(uploadedId).not.toBe(documentId);
  expect((await storedDocx(page, uploadedId)).baseLabel).toBe(CODES.specialFrance);
  await expect
    .poll(() => documentLogEntries(since, 'Document uploaded from a sealed copy', uploadedId))
    .toEqual([uploadEntry({ base: CODES.specialFrance, user: 'alice', sealedCopyLabel: CODES.specialFrance })]);
});

// The copy's own label gives the attribute values that its envelope carries,
// as does another label, DIFFUSION RESTREINTE with the informative category
// that only a document label takes: the file inside, which carries the first,
// is not the one the copy says it holds.
test("a copy whose file carries another document label than the copy's is refused by the portal, and nothing is stored", async ({ page }) => {
  const copy = await exportedCopy(page, await uploadedReport(page, CODES.diffusionRestreinte));
  const another = await copyBoundByOwnKey(copy, await labelXml(page, CODES.diffusionRestreinteWithPortions));
  const since = new Date();

  await submitSealedCopy(page, sealedCopyFile(another, REPORT_NAME));
  await expect(page.getByTestId('upload-status')).toContainText('The label authority did not sign the label bound to this sealed copy');
  const answer = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === UPLOAD_PATH);
  await page.getByRole('button', { name: 'Upload anyway' }).click();

  expect((await answer).status()).toBe(422);
  await expect(page.getByRole('heading', { name: 'Upload refused' })).toBeVisible();
  await expect(page.getByText('The file inside the sealed copy does not carry the document label bound to the copy.')).toBeVisible();
  expect(uploadEntries(since)).toEqual([]);
});

test('a copy that names another KAS than the platform is refused before any key is requested', async ({ page }) => {
  const copy = await exportedCopy(page, await uploadedReport(page, CODES.diffusionRestreinte));
  const elsewhere = Buffer.from(await envelopeNamingKas(copy.toString('base64'), 'https://kas.elsewhere.example/kas'), 'base64');
  const keyRequests = watchRequests(page, REWRAP_PATH);
  const uploads = watchRequests(page, UPLOAD_PATH);

  await submitSealedCopy(page, sealedCopyFile(elsewhere, REPORT_NAME));

  await expect(page.getByTestId('upload-status')).toHaveText("The sealed copy was not uploaded (the sealed copy names a key service other than the platform's).");
  expect(keyRequests).toEqual([]);
  expect(uploads).toEqual([]);
});

// The SDK would check a binding with the key its header names, which anyone
// able to edit the copy could have written (DSPX-1561).
test('a copy whose label is bound with a key that the binding names is refused as damaged', async ({ page }) => {
  const copy = await exportedCopy(page, await uploadedReport(page, CODES.diffusionRestreinte));
  const damaged = await copyBoundByOwnKey(copy, await boundLabelXml(copy), 'naming the key');
  const keyRequests = watchRequests(page, REWRAP_PATH);
  const uploads = watchRequests(page, UPLOAD_PATH);

  await submitSealedCopy(page, sealedCopyFile(damaged, REPORT_NAME));

  await expect(page.getByTestId('upload-status')).toHaveText('The sealed copy was not uploaded (the sealed copy is damaged).');
  expect(keyRequests).toEqual([]);
  expect(uploads).toEqual([]);
});

test('a file with the extension of a sealed copy that is no sealed copy is not uploaded', async ({ page }) => {
  const uploads = watchRequests(page, UPLOAD_PATH);

  await submitSealedCopy(page, sealedCopyFile(Buffer.from('Fictional notes, not a sealed copy'), 'Fictional notes.docx'));

  await expect(page.getByTestId('upload-status')).toContainText('The sealed copy was not uploaded (');
  expect(uploads).toEqual([]);
});

test('a sealed copy larger than an upload may be is not opened', async ({ page }) => {
  const uploads = watchRequests(page, UPLOAD_PATH);
  const keyRequests = watchRequests(page, REWRAP_PATH);

  await submitSealedCopy(page, sealedCopyFile(Buffer.alloc(22 * 1024 * 1024), REPORT_NAME));

  await expect(page.getByTestId('upload-status')).toHaveText('The sealed copy is larger than 20 MB, so nothing was uploaded.');
  expect(keyRequests).toEqual([]);
  expect(uploads).toEqual([]);
});
