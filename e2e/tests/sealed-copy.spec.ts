import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import JSZip from 'jszip';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { bindingCertificate, boundLabelCertificate, newBindingKey, storeDocument, withPolicySettings, withPortalSettings } from './support/deployment.ts';
import { browserFetch, openNewDocument } from './support/documents.ts';
import { BINDING_NAMESPACE, DOCX_TYPE, inspectDocx, labelOfXml } from './support/docx.ts';
import { DOCUMENT_LABEL_ASSERTION_ID, envelopeManifestOf, labelBindingOf, sealedContentOf, sealedPayloadLength } from './support/envelopes.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { markedText } from './support/marker.ts';
import { PLATFORM, platformBaseKey } from './support/opentdf.ts';
import { pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, insertPortion, storedFile } from './support/portions.ts';
import { demoRevocationList, serialNumberOf, staleDemoRevocationList } from './support/signature.ts';
import { uploadedDocumentId } from './support/uploads.ts';
import { inspectXlsx, XLSX_TYPE } from './support/xlsx.ts';

const RELEASABLE_TO_NATO = 'DIFFUSION RESTREINTE – DIFFUSION OTAN';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
// Codes of the demo SPIF's labels.
const DIFFUSION_RESTREINTE_CODE = 'DEMO-FR:2';
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';
// The attribute values of those labels, which the KAS decides access with.
const ATTRIBUTES = 'https://demo-fr.dcs.linagora.com/attr';
const DIFFUSION_RESTREINTE_ATTRIBUTE = `${ATTRIBUTES}/classification/value/diffusion-restreinte`;
const SPECIAL_FRANCE_ATTRIBUTE = `${ATTRIBUTES}/special-handling/value/special-france`;
const NATO_ATTRIBUTE = `${ATTRIBUTES}/releasable-to/value/nato`;
const SPECIAL_FRANCE_LABEL = {
  policy: 'DEMO-FR',
  classification: 'DIFFUSION RESTREINTE',
  categories: [{ type: 'RESTRICTIVE', tagName: 'Special Handling', values: ['SPECIAL FRANCE'] }],
};
// A DOCX and an XLSX that the panel never labelled: the portal's templates.
const TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
const WORKBOOK_TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind-logistics.xlsx', import.meta.url);
const REPORT_NAME = 'Fictional sealed report.docx';
const WORKBOOK_NAME = 'Fictional sealed logistics.xlsx';

// A document uploaded with a base label, which the portal stores signed; no
// editing session saves it afterwards.
async function uploadedReport(page: Page, base: string): Promise<string> {
  return uploadedDocumentId(page, { name: REPORT_NAME, mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) }, base);
}

// A copy of a package whose XML parts `change` rewrites, given each part's
// name and text.
async function rewritten(file: Uint8Array, change: (name: string, xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(file);
  for (const name of Object.keys(zip.files).filter((entry) => entry.endsWith('.xml'))) {
    zip.file(name, change(name, (await zip.file(name)?.async('string')) ?? ''));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

// Stores a file as a new document, as someone with access to the portal's
// storage could.
async function storedAsNewDocument(file: Uint8Array): Promise<string> {
  const documentId = `sealed-copy-check-${randomBytes(4).toString('hex')}`;
  await storeDocument(documentId, file);
  return documentId;
}

// Checks a sealed copy: the platform's KAS and base key, the attribute values
// the copy names, and one handling assertion that carries the document label
// in `xml-structured` and whose ES256 binding the binding certificate's key
// verifies.
async function expectSealedCopy(page: Page, copy: Buffer, expected: { attributes: string[]; label: unknown }): Promise<void> {
  const base64 = copy.toString('base64');
  const manifest = await envelopeManifestOf(base64);
  const baseKey = await platformBaseKey(page);
  expect(baseKey).toEqual({ kasUri: `${PLATFORM}/kas`, kid: expect.any(String), algorithm: 'hpqt:secp384r1-mlkem1024' });
  expect(manifest.keyAccess).toEqual([{ type: 'hybrid-wrapped', url: `${PLATFORM}/kas`, kid: baseKey.kid }]);
  expect(manifest.dataAttributes).toEqual(expected.attributes);
  expect(manifest.assertions.map(({ id, type, statementFormat }) => ({ id, type, statementFormat }))).toEqual([
    { id: DOCUMENT_LABEL_ASSERTION_ID, type: 'handling', statementFormat: 'xml-structured' },
  ]);
  expect(labelOfXml(manifest.assertions[0]?.statementValue ?? '')).toEqual(expected.label);
  expect(await labelBindingOf(base64, boundLabelCertificate(), DOCUMENT_LABEL_ASSERTION_ID)).toEqual({
    header: { alg: 'ES256' },
    signedWith: true,
    coversAssertion: true,
  });
}

// Whether a sealed copy holds as many bytes as the stored file does, whole,
// protected portions included, in the envelopes the file keeps them in. The
// payload is encrypted, and the platform's KAS alone releases its key: the
// length is what a test can read.
async function sealsWholeFile(copy: Buffer, stored: Buffer): Promise<boolean> {
  const { segmentSize } = await envelopeManifestOf(copy.toString('base64'));
  const content = await sealedContentOf(copy);
  return segmentSize !== null && content.entries.join() === '0.manifest.json,0.payload' && content.payloadLength === sealedPayloadLength(stored.length, segmentSize);
}

test('a person who may download a document exports a sealed copy of it from the list, named after it', async ({ page }) => {
  const documentId = await uploadedReport(page, SPECIAL_FRANCE_CODE);
  const stored = await storedFile(page, documentId);
  await page.goto('/');

  const row = page.getByRole('row').filter({ has: page.locator(`a[href="/documents/${documentId}/edit"]`) });
  await expect(row.getByRole('link', { name: `Download ${REPORT_NAME}` })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('link', { name: `Export sealed copy of ${REPORT_NAME}` }).click()]);

  expect(download.suggestedFilename()).toBe(`${REPORT_NAME}.tdf`);
  const copy = await readFile(await download.path());
  await expectSealedCopy(page, copy, { attributes: [DIFFUSION_RESTREINTE_ATTRIBUTE, SPECIAL_FRANCE_ATTRIBUTE], label: SPECIAL_FRANCE_LABEL });
  expect(await sealsWholeFile(copy, stored)).toBe(true);
  // The label is the one the stored file's binding holds.
  expect(labelOfXml((await envelopeManifestOf(copy.toString('base64'))).assertions[0]?.statementValue ?? '')).toEqual((await inspectDocx(stored)).bindings[0]?.label);
});

test('a workbook is exported as a text document is', async ({ page }) => {
  const documentId = await uploadedDocumentId(page, { name: WORKBOOK_NAME, mimeType: XLSX_TYPE, buffer: await readFile(WORKBOOK_TEMPLATE) }, SPECIAL_FRANCE_CODE);
  const stored = await storedFile(page, documentId);
  await page.goto('/');

  const row = page.getByRole('row').filter({ has: page.locator(`a[href="/documents/${documentId}/edit"]`) });
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('link', { name: `Export sealed copy of ${WORKBOOK_NAME}` }).click()]);

  expect(download.suggestedFilename()).toBe(`${WORKBOOK_NAME}.tdf`);
  const copy = await readFile(await download.path());
  await expectSealedCopy(page, copy, { attributes: [DIFFUSION_RESTREINTE_ATTRIBUTE, SPECIAL_FRANCE_ATTRIBUTE], label: SPECIAL_FRANCE_LABEL });
  expect(await sealsWholeFile(copy, stored)).toBe(true);
  expect(labelOfXml((await envelopeManifestOf(copy.toString('base64'))).assertions[0]?.statementValue ?? '')).toEqual((await inspectXlsx(stored)).bindings[0]?.label);
});

// A document releasable to allies that holds a portion restricted to French
// readers has the informative category MORE RESTRICTIVE PORTIONS in its
// document label, which no reader's clearance depends on.
test("a sealed copy carries its document label's attribute values, informative categories aside, and the stored file's portions in their envelopes", async ({
  page,
}) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await pluginPanel(page).getByLabel('Base label').selectOption({ label: RELEASABLE_TO_NATO });
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional French-only paragraph') });
  const saved = await forceSavedDocx(
    page,
    documentId,
    (docx) => docx.portionParts.length === 1 && docx.bindings[0]?.signed === true && docx.bindings[0].label?.categories.some((category) => category.tagName === 'Composition') === true,
  );

  const response = await browserFetch(page, `/documents/${documentId}/export`);

  expect(response.status).toBe(200);
  expect(response.contentType).toBe('application/octet-stream');
  const label = saved.bindings[0]?.label;
  expect(label?.categories).toContainEqual({ type: 'INFORMATIVE', tagName: 'Composition', values: ['MORE RESTRICTIVE PORTIONS'] });
  // The copy names the document label's attribute values without its
  // informative category, and carries the whole label.
  await expectSealedCopy(page, response.body, { attributes: [DIFFUSION_RESTREINTE_ATTRIBUTE, NATO_ATTRIBUTE], label });
  // The stored file it seals holds the portion in its own envelope. The editing
  // session may still store a save: each reading compares the copy with the
  // file stored just before it.
  await expect
    .poll(
      async () => {
        const stored = await storedFile(page, documentId);
        const copy = (await browserFetch(page, `/documents/${documentId}/export`)).body;
        return { portions: (await inspectDocx(stored)).portionParts.map((part) => part.encoding), whole: await sealsWholeFile(copy, stored) };
      },
      { timeout: 60_000, intervals: [2_000] },
    )
    .toEqual({ portions: ['ztdf'], whole: true });
});

test('each export goes into the journal, with who exported the copy, the document label it carries and the KAS key it is sealed for', async ({ page }) => {
  const documentId = await uploadedReport(page, SPECIAL_FRANCE_CODE);

  const copy = await browserFetch(page, `/documents/${documentId}/export`);
  expect(copy.status).toBe(200);

  const row = await journalRow(page, { document: documentId, category: 'export' }, 'Sealed copy exported');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Sealed copy export');
  await expect(row).toContainText('Alice Martin');
  await expect(row).toContainText('alice.martin@dcs.test');
  await expect(row).toContainText('exporter');
  const [keyAccess] = (await envelopeManifestOf(copy.body.toString('base64'))).keyAccess;
  // The report holds no protected portion, hence no portion's key.
  expect(await journalFields(row)).toEqual({ label: SPECIAL_FRANCE_CODE, kasKeyId: keyAccess?.kid, portionKasKeyIds: [] });
});

// A stored file whose signature does not verify gets no label vouched for:
// the person is told why, and the journal records the refusal with its
// reason.
async function expectRefusedExport(page: Page, documentId: string, refusal: { reason: string; changedParts: string[] }): Promise<void> {
  const response = await browserFetch(page, `/documents/${documentId}/export`);

  expect(response.status).toBe(422);
  expect(response.contentType).toContain('text/html');
  const shown = response.body.toString('utf8');
  expect(shown).toContain('No sealed copy was made');
  expect(shown).toContain(`Reason: ${refusal.reason}`);
  for (const part of refusal.changedParts) {
    expect(shown).toContain(part);
  }
  const row = await journalRow(page, { document: documentId, category: 'export' }, 'Sealed copy refused');
  await expect(row).toContainText('Alice Martin');
  expect(await journalFields(row)).toEqual(refusal);
}

test('the export is refused for a stored file that no longer matches its signature', async ({ page }) => {
  const original = await uploadedReport(page, SPECIAL_FRANCE_CODE);
  const changed = await rewritten(await storedFile(page, original), (name, xml) => (name === 'docProps/app.xml' ? `${xml}<!-- changed outside the portal -->` : xml));
  const documentId = await storedAsNewDocument(changed);

  await expectRefusedExport(page, documentId, { reason: 'Parts changed since signing', changedParts: ['docProps/app.xml'] });
});

test('the export is refused for a stored file whose binding holds no signature, and for one that holds no label', async ({ page }) => {
  const original = await uploadedReport(page, SPECIAL_FRANCE_CODE);
  const unsigned = await rewritten(await storedFile(page, original), (_name, xml) => (xml.includes(BINDING_NAMESPACE) ? xml.replace(/<Signature\b[\s\S]*<\/Signature>/, '') : xml));
  const unsignedId = await storedAsNewDocument(unsigned);
  // The portal's template, which no save ever labelled.
  const unlabelledId = await storedAsNewDocument(await readFile(TEMPLATE));

  await expectRefusedExport(page, unsignedId, { reason: 'The binding holds no signature', changedParts: [] });
  await expectRefusedExport(page, unlabelledId, { reason: 'The package holds no label', changedParts: [] });
});

test("the export is refused for another document's signed file put in a document's place", async ({ page }) => {
  const original = await uploadedReport(page, SPECIAL_FRANCE_CODE);
  const documentId = await storedAsNewDocument(await storedFile(page, original));

  await expectRefusedExport(page, documentId, { reason: 'Signed for another document', changedParts: [] });
});

test('the export is refused for a file signed with a certificate that its authority revoked', async ({ page }) => {
  const documentId = await uploadedReport(page, SPECIAL_FRANCE_CODE);
  // The key that signs document label bindings changes, and the demo
  // authority revokes the previous one's certificate, as it would after a
  // leak.
  const settings = { ...(await newBindingKey()), BINDING_REVOCATION_LISTS: await demoRevocationList(bindingCertificate()) };

  await withPolicySettings(settings, async () => {
    await expectRefusedExport(page, documentId, { reason: 'The signing certificate was revoked', changedParts: [] });
  });
});

test('the export is refused, naming the certificate, for a file whose certificate status no fresh revocation list gives', async ({ page }) => {
  const documentId = await uploadedReport(page, SPECIAL_FRANCE_CODE);

  await withPolicySettings({ BINDING_REVOCATION_LISTS: await staleDemoRevocationList() }, async () => {
    await expectRefusedExport(page, documentId, {
      reason: `The revocation list that gives the certificate status is past its next update, for CN=DCS ONLYOFFICE demo binding signer (serial number ${serialNumberOf(bindingCertificate())})`,
      changedParts: [],
    });
  });
});

test('a person who may not open a document gets no sealed copy of it', async ({ page, browser }) => {
  const documentId = await uploadedReport(page, SPECIAL_FRANCE_CODE);
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);

  const response = await browserFetch(bob, `/documents/${documentId}/export`);

  expect(response.status).toBe(403);
  const refusal = response.body.toString('utf8');
  expect(refusal).toContain(SPECIAL_FRANCE);
  expect(refusal).not.toContain(documentId);
  await bob.context().close();
  // Nobody exported anything: the journal holds no entry of the category.
  await page.goto(`/admin/journal?${new URLSearchParams({ document: documentId, category: 'export' }).toString()}`);
  await expect(page.getByText('No entry.')).toBeVisible();
});

test('a portal setting hides the export, and its address answers 404 too', async ({ page, browser }) => {
  const documentId = await uploadedReport(page, DIFFUSION_RESTREINTE_CODE);

  await withPortalSettings({ SEALED_COPY_EXPORT: 'false' }, async () => {
    // The portal keeps its sessions in memory: a new session signs in again.
    const alice = await signedInPage(browser, DEMO_ACCOUNTS.alice);
    const row = alice.getByRole('row').filter({ has: alice.locator(`a[href="/documents/${documentId}/edit"]`) });
    await expect(row.getByRole('link', { name: `Download ${REPORT_NAME}` })).toBeVisible();
    await expect(alice.getByRole('link', { name: /^Export sealed copy of / })).toHaveCount(0);
    expect((await browserFetch(alice, `/documents/${documentId}/export`)).status).toBe(404);
    // The download is still there.
    expect((await browserFetch(alice, `/documents/${documentId}/download`)).status).toBe(200);
    await alice.context().close();
  });

  // Back to the deployment's settings, the export is offered again.
  const alice = await signedInPage(browser, DEMO_ACCOUNTS.alice);
  const row = alice.getByRole('row').filter({ has: alice.locator(`a[href="/documents/${documentId}/edit"]`) });
  await expect(row.getByRole('link', { name: `Export sealed copy of ${REPORT_NAME}` })).toBeVisible();
  await alice.context().close();
});
