import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import JSZip from 'jszip';
import { bindingCertificate, documentLogEntries, newBindingKey, storeDocument, withPolicySettings, withUnreachableToken } from './support/deployment.ts';
import { openDocument, openNewDocument } from './support/documents.ts';
import { BINDING_NAMESPACE, DOCX_TYPE, inspectDocx } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, insertPortion, leaveAndWaitForSave, storedDocx, storedFile } from './support/portions.ts';
import {
  certificateBody,
  changedSinceSigning,
  demoAuthorityCertificate,
  demoRevocationList,
  serialNumberOf,
  signatureMismatch,
  signedByAnotherTool,
  signedByAnotherToolEntry,
  staleDemoRevocationList,
  verifyBindingSignature,
} from './support/signature.ts';
import { upload, uploadedDocumentId } from './support/uploads.ts';

const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
// Codes of the demo SPIF's labels.
const DIFFUSION_RESTREINTE_CODE = 'DEMO-FR:2';
const NON_PROTEGE_CODE = 'DEMO-FR:1';
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';
// A DOCX that the panel never labelled: the portal's template.
const TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);

// The signed file of a new document labelled DIFFUSION RESTREINTE.
async function signedFile(page: Page): Promise<Buffer> {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await pluginPanel(page).getByLabel('Base label').selectOption({ label: DIFFUSION_RESTREINTE });
  await forceSavedDocx(page, documentId, (saved) => saved.bindings[0]?.signed === true);
  return storedFile(page, documentId);
}

// A document uploaded with the label DIFFUSION RESTREINTE, which the portal
// stores signed; no editing session saves it afterwards.
async function uploadedSignedDocument(page: Page): Promise<string> {
  return uploadedDocumentId(page, { name: 'Fictional exercise report.docx', mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) }, DIFFUSION_RESTREINTE_CODE);
}

// A copy of a package whose XML parts `change` rewrites, given each part's
// name and text.
async function rewritten(docx: Uint8Array, change: (name: string, xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  for (const name of Object.keys(zip.files).filter((file) => file.endsWith('.xml'))) {
    const xml = (await zip.file(name)?.async('string')) ?? '';
    zip.file(name, change(name, xml));
  }
  return zip.generateAsync({ type: 'uint8array' });
}

// Stores a file as a new document, as someone with access to the portal's
// storage could.
async function storedAsNewDocument(docx: Uint8Array): Promise<string> {
  const documentId = `signature-check-${randomBytes(4).toString('hex')}`;
  await storeDocument(documentId, docx);
  return documentId;
}

test('a stored file changed outside the portal is logged when it is served, and still opens', async ({ page }) => {
  const since = new Date();
  const changed = await rewritten(await signedFile(page), (name, xml) => (name === 'docProps/app.xml' ? `${xml}<!-- changed outside the portal -->` : xml));
  const documentId = await storedAsNewDocument(changed);

  await openDocument(page, documentId);

  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await expect
    .poll(() => documentLogEntries(since, 'Stored file no longer matches its signature', documentId))
    .toContainEqual(changedSinceSigning('document-server', ['docProps/app.xml']));

  await storedFile(page, documentId);

  await expect
    .poll(() => documentLogEntries(since, 'Stored file no longer matches its signature', documentId))
    .toContainEqual(changedSinceSigning('download', ['docProps/app.xml']));
});

test('a stored file whose base label was lowered outside the portal is logged, when it is served, as changed since signing', async ({ page }) => {
  const since = new Date();
  let baseLabelPart = '';
  const lowered = await rewritten(await signedFile(page), (name, xml) => {
    const changed = xml.replace(`base="${DIFFUSION_RESTREINTE_CODE}"`, `base="${NON_PROTEGE_CODE}"`);
    if (changed !== xml) {
      baseLabelPart = name;
    }
    return changed;
  });
  expect((await inspectDocx(Buffer.from(lowered))).baseLabel).toBe(NON_PROTEGE_CODE);
  const documentId = await storedAsNewDocument(lowered);

  await openDocument(page, documentId);

  await expect
    .poll(() => documentLogEntries(since, 'Stored file no longer matches its signature', documentId))
    .toContainEqual(changedSinceSigning('document-server', [baseLabelPart]));
});

test("another document's signed file put in a document's place is logged, when it is served, as signed for another document, and still opens", async ({ page }) => {
  const since = new Date();
  const documentId = await storedAsNewDocument(await signedFile(page));

  await openDocument(page, documentId);

  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await expect
    .poll(() => documentLogEntries(since, 'Stored file no longer matches its signature', documentId))
    .toContainEqual(signatureMismatch('document-server', 'Signed for another document'));
});

test('an earlier signed version of a document put back in its place is logged, when it is served, as not the latest, and still opens', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await pluginPanel(page).getByLabel('Base label').selectOption({ label: DIFFUSION_RESTREINTE });
  await forceSavedDocx(page, documentId, (saved) => saved.bindings[0]?.signed === true);
  const earlier = await storedFile(page, documentId);
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text: markedText('Fictional paragraph of a later version') });
  await leaveAndWaitForSave([page], documentId, 1);
  const since = new Date();
  await storeDocument(documentId, earlier);

  await openDocument(page, documentId);

  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await expect
    .poll(() => documentLogEntries(since, 'Stored file no longer matches its signature', documentId))
    .toContainEqual(signatureMismatch('document-server', 'Not the latest signed version'));
});

test('a stored file whose binding another tool signed in a way the platform cannot validate is logged, when it is served, and still opens', async ({ page }) => {
  const since = new Date();
  const documentId = await storedAsNewDocument(await signedByAnotherTool(await signedFile(page)));

  await openDocument(page, documentId);

  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await expect
    .poll(() => documentLogEntries(since, 'Stored file signed by another tool, not validated', documentId))
    .toContainEqual(signedByAnotherToolEntry('document-server'));
  expect(documentLogEntries(since, 'Stored file no longer matches its signature', documentId)).toEqual([]);
});

test('a file stored before signing existed is logged as unsigned, opens, and is signed at its next save', async ({ page }) => {
  const since = new Date();
  const unsigned = await rewritten(await signedFile(page), (_name, xml) =>
    xml.includes(BINDING_NAMESPACE) ? xml.replace(/<Signature\b[\s\S]*<\/Signature>/, '') : xml,
  );
  const documentId = await storedAsNewDocument(unsigned);

  await openDocument(page, documentId);

  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await expect.poll(() => documentLogEntries(since, 'Stored file unsigned', documentId)).toContainEqual(expect.objectContaining({ servedTo: 'document-server' }));
  expect(documentLogEntries(since, 'Stored file no longer matches its signature', documentId)).toEqual([]);

  await pluginPanel(page).getByLabel('Base label').selectOption({ label: SPECIAL_FRANCE });

  const saved = await forceSavedDocx(page, documentId, (docx) => docx.bindings[0]?.signed === true);
  const parts = saved.bindableParts.length;
  expect(await verifyBindingSignature(await storedFile(page, documentId), demoAuthorityCertificate())).toEqual({ status: 0, manifest: `${parts}/${parts}` });
});

test('a save that the token cannot sign is stored with a binding that references every part, unsigned, the failure logged, and the next save is signed', async ({ page }) => {
  const documentId = await uploadedSignedDocument(page);
  await openDocument(page, documentId);
  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);

  await withUnreachableToken(async () => {
    const since = new Date();
    // The panel writes the binding again, with its six parts.
    await pluginPanel(page).getByLabel('Base label').selectOption({ label: SPECIAL_FRANCE });

    const saved = await forceSavedDocx(page, documentId, (docx) => docx.baseLabel === SPECIAL_FRANCE_CODE && docx.bindings[0]?.signed === false);
    expect([...(saved.bindings[0]?.references ?? [])].sort()).toEqual(saved.bindableParts.map((part) => `pack:///${encodeURI(part)}`).sort());
    expect(documentLogEntries(since, 'The binding of a save could not be signed', documentId)).not.toEqual([]);

    // An upload is refused meanwhile, not stored unsigned: its uploader still
    // has the file.
    const home = await page.context().newPage();
    expect(await upload(home, { name: 'Fictional exercise report.docx', mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) }, { marking: DIFFUSION_RESTREINTE })).toBe(503);
    await home.close();
  });

  await pluginPanel(page).getByLabel('Base label').selectOption({ label: DIFFUSION_RESTREINTE });
  await forceSavedDocx(page, documentId, (docx) => docx.baseLabel === DIFFUSION_RESTREINTE_CODE && docx.bindings[0]?.signed === true);
});

// Anyone able to edit a document can write its binding and have a save
// stored unsigned: the label authority keeps the dates of a label it signed
// only.
test('the next save of a file stored unsigned dates its document label anew, even when the label stays the same', async ({ page }) => {
  const unsigned = await rewritten(await signedFile(page), (_name, xml) =>
    xml.includes(BINDING_NAMESPACE) ? xml.replace(/<Signature\b[\s\S]*<\/Signature>/, '') : xml,
  );
  const stored = (await inspectDocx(Buffer.from(unsigned))).bindings[0];
  const documentId = await storedAsNewDocument(unsigned);
  await openDocument(page, documentId);

  // A portion under the document label leaves the label as it is.
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text: markedText('Fictional paragraph under the same label') });
  const saved = (await forceSavedDocx(page, documentId, (docx) => docx.portionParts.length === 1 && docx.bindings[0]?.signed === true)).bindings[0];

  expect(saved?.label).toEqual(stored?.label);
  expect(Date.parse(saved?.labelCreated ?? '')).toBeGreaterThan(Date.parse(stored?.labelCreated ?? ''));
});

test('after a change of the key that signs document label bindings, a file signed with the previous one is not logged when it is served, and its next save is signed with the new one', async ({
  page,
}) => {
  const documentId = await uploadedSignedDocument(page);
  // The same file, changed outside the portal, is logged whatever the key:
  // its entry shows that the check of the files served runs, and that it
  // found the previous key's certificate trusted.
  const changedId = await storedAsNewDocument(
    await rewritten(await storedFile(page, documentId), (name, xml) => (name === 'docProps/app.xml' ? `${xml}<!-- changed outside the portal -->` : xml)),
  );
  const newKey = await newBindingKey();

  await withPolicySettings(newKey, async () => {
    const since = new Date();
    await openDocument(page, documentId);
    await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    await storedFile(page, changedId);

    await expect
      .poll(() => documentLogEntries(since, 'Stored file no longer matches its signature', changedId))
      .toContainEqual(changedSinceSigning('download', ['docProps/app.xml']));
    expect(documentLogEntries(since, 'Stored file no longer matches its signature', documentId)).toEqual([]);
    expect((await storedDocx(page, documentId)).bindings[0]?.signingCertificate).toBe(certificateBody(bindingCertificate()));

    await pluginPanel(page).getByLabel('Base label').selectOption({ label: SPECIAL_FRANCE });
    const saved = await forceSavedDocx(page, documentId, (docx) => docx.baseLabel === SPECIAL_FRANCE_CODE && docx.bindings[0]?.signed === true);
    expect(saved.bindings[0]?.signingCertificate).toBe(certificateBody(bindingCertificate(newKey.BINDING_SIGNING_KEY_LABEL)));
  });
});

test('a file signed with a certificate that its authority revoked is logged, when it is served, with that reason, and still opens', async ({ page }) => {
  const documentId = await uploadedSignedDocument(page);
  // The key that signs document label bindings changes, and the demo
  // authority revokes the previous one's certificate, as it would after a
  // leak.
  const settings = { ...(await newBindingKey()), BINDING_REVOCATION_LISTS: await demoRevocationList(bindingCertificate()) };

  await withPolicySettings(settings, async () => {
    const since = new Date();
    await openDocument(page, documentId);

    await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    await expect
      .poll(() => documentLogEntries(since, 'Stored file signed with a revoked certificate', documentId))
      .toContainEqual(expect.objectContaining({ servedTo: 'document-server', reason: 'The signing certificate was revoked' }));
    expect(documentLogEntries(since, 'Stored file no longer matches its signature', documentId)).toEqual([]);
  });
});

test('a file signed with a certificate the platform does not trust is logged, when it is served, with that reason, and still opens', async ({ page }) => {
  const documentId = await uploadedSignedDocument(page);
  // The key that signs document label bindings changes, on a deployment that
  // configures no trust anchor and trusts the new key's certificate alone.
  const settings = { ...(await newBindingKey()), BINDING_TRUST_ANCHORS: '', BINDING_REVOCATION_LISTS: '' };

  await withPolicySettings(settings, async () => {
    const since = new Date();
    await openDocument(page, documentId);

    await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    await expect
      .poll(() => documentLogEntries(since, 'Stored file signature not trusted', documentId))
      .toContainEqual(expect.objectContaining({ servedTo: 'document-server', reason: 'The signing certificate is not trusted' }));
    expect(documentLogEntries(since, 'Stored file no longer matches its signature', documentId)).toEqual([]);
  });
});

test('a file signed with an algorithm that the algorithm setting no longer accepts is logged, when it is served, with that reason, and still opens', async ({ page }) => {
  // The label authority signs with SHA-512 digests, which Version 2 makes
  // optional; the deployment then accepts its mandatory digest alone.
  let documentId = '';
  await withPolicySettings({ ALGORITHMS: JSON.stringify({ bindingSignatures: { signWith: { digest: 'sha512' } } }) }, async () => {
    documentId = await uploadedSignedDocument(page);
  });

  await withPolicySettings({ ALGORITHMS: JSON.stringify({ bindingSignatures: { accept: { digests: ['sha384'] } } }) }, async () => {
    const since = new Date();
    await openDocument(page, documentId);

    await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    await expect
      .poll(() => documentLogEntries(since, 'Stored file signature not trusted', documentId))
      .toContainEqual(expect.objectContaining({ servedTo: 'document-server', reason: 'A digest algorithm is not accepted' }));
    expect(documentLogEntries(since, 'Stored file no longer matches its signature', documentId)).toEqual([]);
  });
});

test('a file whose certificate status no fresh revocation list gives is logged, when it is served, with the certificate and the reason, and still opens', async ({ page }) => {
  const documentId = await uploadedSignedDocument(page);

  // The demo authority's list is past its next update: the policy service
  // starts all the same, and verifies no signature through that authority.
  await withPolicySettings({ BINDING_REVOCATION_LISTS: await staleDemoRevocationList() }, async () => {
    const since = new Date();
    await openDocument(page, documentId);

    await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    await expect.poll(() => documentLogEntries(since, 'Stored file signature not verified for lack of certificate status', documentId)).toContainEqual(
      expect.objectContaining({
        servedTo: 'document-server',
        reason: 'The revocation list that gives the certificate status is past its next update',
        certificate: expect.objectContaining({ serialNumber: serialNumberOf(bindingCertificate()) }),
      }),
    );
  });
});
