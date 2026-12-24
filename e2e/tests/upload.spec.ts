import { readFile } from 'node:fs/promises';
import { DEMO_ACCOUNTS } from './support/accounts.ts';
import { documentLogEntries, portalLog } from './support/deployment.ts';
import { docxText, openedDocumentId } from './support/documents.ts';
import { DOCX_TYPE, sensitivityLabelProperties } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { chooseLabel } from './support/labels.ts';
import { pluginPanel } from './support/plugin.ts';
import { storedDocx, storedFile } from './support/portions.ts';
import { demoAuthorityCertificate, verifyBindingSignature } from './support/signature.ts';
import { chooseUploadedFile, forgedUpload, refusalOnChoice, upload, uploadButton, type UploadedFile } from './support/uploads.ts';

// A DOCX that the panel never labelled: the portal's template, as it stands
// in the repository.
const UNLABELLED_DOCX = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
// An uploaded file's name, which the document keeps, accents and dash
// included.
const UPLOADED_NAME = 'Compte rendu de mission – été.docx';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
// The demo SPIF's code for DIFFUSION RESTREINTE, which the journal names,
// and the sensitivity label the example label mapping pairs with it.
const DIFFUSION_RESTREINTE_CODE = 'DEMO-FR:2';
const DIFFUSION_RESTREINTE_LABEL = '10000000-0000-4000-8000-000000000002';
// Released to NATO (2.1) and to the USA (2.11), the last nation of the demo
// SPIF's Releasable To.
const RELEASABLE_TO_NATO_AND_USA = 'DIFFUSION RESTREINTE – DIFFUSION OTAN, USA';
const RELEASABLE_TO_NATO_AND_USA_CODE = 'DEMO-FR:2/2.1+11';
// The first bytes of an OLE compound file ([MS-CFB] §2.2), the container of
// an encrypted Office document ([MS-OFFCRYPTO] §1.3.3.4).
const COMPOUND_FILE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

// A file as Microsoft Purview encrypts it: a compound file whose directory
// names the rights management data space, in UTF-16.
function purviewEncryptedFile(): UploadedFile {
  const names = ['\u0006DataSpaces', 'DRMEncryptedDataSpace', 'EncryptedPackage'].map((name) => Buffer.from(`${name}\0`, 'utf16le'));
  return { name: 'Fictional protected report.docx', mimeType: DOCX_TYPE, buffer: Buffer.concat([COMPOUND_FILE_SIGNATURE, Buffer.alloc(504), ...names]) };
}

test('the French officer uploads an unlabelled DOCX, which opens in the editor with the base label chosen', async ({ page }) => {
  const since = new Date();
  const docx = await readFile(UNLABELLED_DOCX);

  await upload(page, { name: UPLOADED_NAME, mimeType: DOCX_TYPE, buffer: docx }, { marking: DIFFUSION_RESTREINTE });

  const documentId = await openedDocumentId(page);
  expect(documentId).toMatch(/^compte-rendu-de-mission-ete-[0-9a-f]{8}$/);
  await expect(page).toHaveTitle(UPLOADED_NAME);
  await expect(pluginPanel(page).getByTestId('base-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);

  // The stored file holds the base label part and a binding of the document
  // label that the policy computed, signed, with its sensitivity label.
  const stored = await storedDocx(page, documentId);
  expect(stored.baseLabel).toBe(DIFFUSION_RESTREINTE_CODE);
  expect(stored.bindings.map((binding) => binding.label)).toEqual([{ policy: 'DEMO-FR', classification: DIFFUSION_RESTREINTE, categories: [] }]);
  expect(sensitivityLabelProperties(stored, DIFFUSION_RESTREINTE_LABEL)).toMatchObject({ Enabled: 'true', Name: 'DCS-Diffusion-Restreinte-Standard' });
  const bindable = stored.bindableParts;
  expect(await verifyBindingSignature(await storedFile(page, documentId), demoAuthorityCertificate())).toEqual({ status: 0, manifest: `${bindable.length}/${bindable.length}` });

  // The document appears in the list under the uploaded file's name, which
  // its download gives too.
  await page.goto('/');
  await expect(page.locator(`a[href="/documents/${documentId}/edit"]`)).toHaveText(UPLOADED_NAME);
  const downloadLink = page.locator(`a[href="/documents/${documentId}/download"]`);
  await expect(downloadLink).toHaveAccessibleName(`Download ${UPLOADED_NAME}`);
  const download = page.waitForEvent('download');
  await downloadLink.click();
  expect((await download).suggestedFilename()).toBe(UPLOADED_NAME);

  // The journal records the upload: the document, the person, the base label,
  // no mission, since the file went into no mission's space, and no
  // alternative label, since the policy of its labels governs there, without
  // any of the document's text.
  await expect.poll(() => documentLogEntries(since, 'Document uploaded', documentId)).toEqual([
    {
      level: 30,
      time: expect.any(Number),
      pid: expect.any(Number),
      hostname: expect.any(String),
      documentId,
      base: DIFFUSION_RESTREINTE_CODE,
      read: null,
      signature: 'absent',
      mission: null,
      alternative: null,
      user: 'alice',
      lowering: false,
      people: [{ role: 'author', id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' }],
      msg: 'Document uploaded',
    },
  ]);
  const sentence = (await docxText(docx)).split(/(?<=[.!?])\s+/).find((candidate) => candidate.length > 20);
  expect(sentence).toBeDefined();
  expect(portalLog(since)).not.toContain(sentence);
});

// The demo policy releases to NATO and ten nations, too many values to show
// at once: the form shows them in a box with a field to search them.
test('the base label of an unlabelled file is built step by step, from nothing chosen, among the releases of the demo policy', async ({ page }) => {
  const report = { name: 'Fictional release report.docx', mimeType: DOCX_TYPE, buffer: await readFile(UNLABELLED_DOCX) };
  const form = await chooseUploadedFile(page, report);

  await expect(form.getByTestId('no-carried-label')).toHaveText('The file carries no label: choose its base label.');
  await expect(form.getByLabel('Classification')).toHaveValue('');
  await expect(uploadButton(form)).toBeDisabled();
  await chooseLabel(form, RELEASABLE_TO_NATO_AND_USA);
  await expect(form.getByRole('searchbox', { name: 'Search in Releasable To' })).toBeVisible();
  const answer = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === '/documents/upload');
  await uploadButton(form).click();

  expect((await answer).status()).toBe(303);
  const documentId = await openedDocumentId(page);
  await expect(pluginPanel(page).getByTestId('base-label-marking')).toHaveText(RELEASABLE_TO_NATO_AND_USA);
  expect((await storedDocx(page, documentId)).baseLabel).toBe(RELEASABLE_TO_NATO_AND_USA_CODE);
});

test('a file that Microsoft Purview encrypted is refused as soon as it is chosen, and says what to do', async ({ page }) => {
  expect(await refusalOnChoice(page, purviewEncryptedFile())).toContain('Microsoft Purview encrypted the file: remove its protection first');
});

test('a file that is neither a DOCX nor an XLSX is refused as soon as it is chosen, and by the portal at the upload', async ({ page }) => {
  const notes = { name: 'Fictional notes.docx', mimeType: DOCX_TYPE, buffer: Buffer.from('Fictional notes, not a document') };

  expect(await refusalOnChoice(page, notes)).toContain('The file is no DOCX or XLSX package');

  expect(await forgedUpload(page, notes, DIFFUSION_RESTREINTE_CODE)).toBe(422);
  await expect(page.getByRole('heading', { name: 'Upload refused' })).toBeVisible();
  await expect(page.getByText('The file is no DOCX or XLSX package')).toBeVisible();
});

test.describe('someone cleared for NON PROTÉGÉ only', () => {
  test.use({ account: DEMO_ACCOUNTS.chloe });

  test('is offered only the labels their clearance allows', async ({ page }) => {
    const report = { name: 'Fictional mission report.docx', mimeType: DOCX_TYPE, buffer: await readFile(UNLABELLED_DOCX) };
    const form = await chooseUploadedFile(page, report);

    await expect(form.getByLabel('Classification').locator('option')).toHaveText(['Choose a classification', 'NON PROTÉGÉ']);
  });

  // DIFFUSION RESTREINTE, beyond the clearance, and NON PROTÉGÉ with the
  // informative category MORE RESTRICTIVE PORTIONS, which the clearance
  // allows but only the document label takes.
  for (const code of [DIFFUSION_RESTREINTE_CODE, 'DEMO-FR:1/3.1']) {
    test(`is refused the base label ${code}, which the form does not offer`, async ({ page }) => {
      const report = { name: 'Fictional mission report.docx', mimeType: DOCX_TYPE, buffer: await readFile(UNLABELLED_DOCX) };

      expect(await forgedUpload(page, report, code)).toBe(403);

      await expect(page.getByText('The base label is not among those your clearance allows.')).toBeVisible();
    });
  }
});

// Dan holds a clearance under DEMO-ALLIANCE alone, which derives none under
// DEMO-FR, the policy of an unlabelled upload outside missions.
test.describe('someone without a clearance under the policy that governs outside missions', () => {
  test.use({ account: DEMO_ACCOUNTS.dan });

  test('is told that their clearance allows no label, and uploads nothing', async ({ page }) => {
    const report = { name: 'Fictional mission report.docx', mimeType: DOCX_TYPE, buffer: await readFile(UNLABELLED_DOCX) };
    const form = await chooseUploadedFile(page, report);

    await expect(form.getByTestId('no-label-allowed')).toHaveText('Your clearance allows no label to give an uploaded document.');
    await expect(uploadButton(form)).toBeDisabled();
  });
});
