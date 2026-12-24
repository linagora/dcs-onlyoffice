import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { openDocument, openedDocumentId } from './support/documents.ts';
import { type AlternativeLabels, type ConfidentialityLabel, DOCX_TYPE } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { insertPortion, leaveAndWaitForSave, storedDocx, storedFile } from './support/portions.ts';
import { demoAuthorityCertificate, verifyBindingSignature } from './support/signature.ts';
import { allianceReport, upload, type UploadedFile, uploadedDocumentId } from './support/uploads.ts';

// A release gives a document alternative labels under another policy, which
// DEMO-FR's equivalences toward DEMO-ALLIANCE give its labels (ADR 0026): DIFFUSION RESTREINTE is ALLIANCE RESTRICTED, which requires a
// release to the alliance; NATO is ALLIANCE; SPÉCIAL FRANCE is EYES ONLY when
// a label is issued; the mark of more restrictive portions is the alliance's.
// The nations have no equivalent there.

const TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
const RELEASABLE_TO_NATO = 'DIFFUSION RESTREINTE – DIFFUSION OTAN';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const ALLIANCE = 'DEMO-ALLIANCE';

// An unlabelled report, under a name of its own, which the document list
// names its actions by.
async function report(): Promise<UploadedFile> {
  return { name: `Fictional report ${randomUUID().slice(0, 8)}.docx`, mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) };
}

// A label as its classification and the values of its categories.
function brief(label: ConfidentialityLabel): string {
  return [label.classification, ...label.categories.flatMap(({ tagName, values }) => values.map((value) => `${tagName ?? ''}:${value}`))].join(' / ');
}

// The alternative labels a stored file holds, by policy.
async function alternativesOf(page: Page, documentId: string): Promise<{ policy: string; labels: string[] }[]> {
  const [binding] = (await storedDocx(page, documentId)).bindings;
  return (binding?.alternatives ?? []).map(({ policy, labels }: AlternativeLabels) => ({ policy, labels: labels.map(brief) }));
}

// The originator's signature and that of the alternative labels still hold,
// with xmlsec1, against the demo label authority's certificate.
async function expectSignaturesHold(page: Page, documentId: string, signatures: (string | null)[]): Promise<void> {
  const file = await storedFile(page, documentId);
  for (const signature of signatures) {
    const verification = await verifyBindingSignature(file, demoAuthorityCertificate(), signature);
    expect(verification.status, `${signature ?? 'the originator signature'} holds`).toBe(0);
    expect(verification.manifest).toMatch(/^(\d+)\/\1$/);
  }
}

async function releasePage(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: `Release ${name} under another policy` }).click();
}

async function releaseUnder(page: Page, policy: string): Promise<void> {
  await page.getByLabel('Policy').selectOption(policy);
  await page.getByRole('button', { name: 'Release', exact: true }).click();
}

// The restricted rows of a person's document list with a marking, whole.
async function restrictedRows(page: Page, marking: string): Promise<number> {
  await page.goto('/');
  return page.locator('tr.restricted-document td', { hasText: new RegExp(`: ${marking}$`) }).count();
}

test.describe('alice, who may modify a document of the demo policy outside missions', () => {
  test.use({ account: DEMO_ACCOUNTS.alice });

  test('releases it under the alliance policy, at once, which every save then does again, and ends the release', async ({ page }) => {
    const file = await report();
    const documentId = await uploadedDocumentId(page, file, 'DEMO-FR:2/2.1');

    await releasePage(page, file.name);
    await expect(page.locator('main')).toContainText('It is released under no other policy.');
    await releaseUnder(page, ALLIANCE);

    await expect(page.locator('main .notice')).toHaveText(`Released under ${ALLIANCE}.`);
    await expect(page.locator('main')).toContainText('Its place lets it be released under no more other policy.');
    expect(await alternativesOf(page, documentId)).toEqual([
      { policy: ALLIANCE, labels: ['ALLIANCE RESTRICTED / Releasable To:ALLIANCE', 'ALLIANCE RESTRICTED / Releasable To:ALLIANCE'] },
    ]);
    await expectSignaturesHold(page, documentId, [null, 'alternative-signature-1']);
    const released = await journalRow(page, { document: documentId, category: 'release' }, 'Document released under a policy');
    expect(await journalFields(released)).toMatchObject({ policy: ALLIANCE });

    // The panel lists the release, and keeps showing the labels under DEMO-FR,
    // which governs outside missions.
    await openDocument(page, documentId);
    const panel = pluginPanel(page);
    await expect(panel.getByTestId('releases')).toHaveText(ALLIANCE);
    await expect(panel.getByTestId('base-label-marking')).toHaveText(RELEASABLE_TO_NATO);
    await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional French-only paragraph of a released report') });
    await leaveAndWaitForSave([page], documentId, 1);

    // The save gave the alternative labels again, the portion's included.
    expect(await alternativesOf(page, documentId)).toEqual([
      {
        policy: ALLIANCE,
        labels: [
          'ALLIANCE RESTRICTED / Releasable To:ALLIANCE / Composition:MORE RESTRICTIVE PORTIONS',
          'ALLIANCE RESTRICTED / Releasable To:ALLIANCE',
          'ALLIANCE RESTRICTED / Special Handling:EYES ONLY / Releasable To:ALLIANCE',
        ],
      },
    ]);
    await expectSignaturesHold(page, documentId, [null, 'alternative-signature-1']);

    await page.goto('/');
    await page.getByRole('button', { name: `End the release of ${file.name} under ${ALLIANCE}` }).click();

    await expect(page.locator('main .notice')).toHaveText(`The release under ${ALLIANCE} has ended.`);
    await expect(page.locator('main')).toContainText('It is released under no other policy.');
    expect(await alternativesOf(page, documentId)).toEqual([]);
    await expectSignaturesHold(page, documentId, [null]);
    const ended = await journalRow(page, { document: documentId, category: 'release' }, 'Release ended');
    expect(await journalFields(ended)).toMatchObject({ policy: ALLIANCE });
  });

  test('is refused a release that a value without an equivalent under that policy prevents, which the refusal names', async ({ page }) => {
    const file = await report();
    const documentId = await uploadedDocumentId(page, file, 'DEMO-FR:2/2.1+2');

    await releasePage(page, file.name);
    await releaseUnder(page, ALLIANCE);

    await expect(page.getByRole('alert')).toHaveText('These values have no equivalent under that policy: Releasable To:FRA.');
    await expect(page.locator('main')).toContainText('It is released under no other policy.');
    expect(await alternativesOf(page, documentId)).toEqual([]);
    const refused = await journalRow(page, { document: documentId, category: 'release' }, 'Release refused');
    expect(await journalFields(refused)).toMatchObject({ policy: ALLIANCE, refusal: { reason: 'no-equivalent', values: ['Releasable To:FRA'] } });
  });
});

// Outside missions, DEMO-FR governs: a document labelled under DEMO-ALLIANCE
// shows there as the alternative label under DEMO-FR that DEMO-FR's
// equivalences read its label as, which its upload gave its stored file.
test.describe('dan, who holds a clearance under the alliance policy alone', () => {
  test.use({ account: DEMO_ACCOUNTS.dan });

  test('uploads a document labelled under it, which shows outside missions as its alternative label under the demo policy', async ({ page, browser }) => {
    const chloe = await signedInPage(browser, DEMO_ACCOUNTS.chloe);
    const before = await restrictedRows(chloe, RELEASABLE_TO_NATO);

    expect(await upload(page, await allianceReport(), 'carried')).toBe(303);

    const documentId = await openedDocumentId(page);
    await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(RELEASABLE_TO_NATO);
    expect(await alternativesOf(page, documentId)).toEqual([
      { policy: 'DEMO-FR', labels: ['DIFFUSION RESTREINTE / Releasable To:NATO', 'DIFFUSION RESTREINTE / Releasable To:NATO'] },
    ]);
    await expectSignaturesHold(page, documentId, [null, 'alternative-signature-1']);

    const alice = await signedInPage(browser, DEMO_ACCOUNTS.alice);
    const uploaded = await journalRow(alice, { document: documentId, category: 'upload' }, 'Document uploaded');
    expect((await journalFields(uploaded)).alternative).toEqual({ policy: 'DEMO-FR', kind: 'governing', issued: true });
    await openDocument(alice, documentId);
    await expect(pluginPanel(alice).getByTestId('document-label-marking')).toHaveText(RELEASABLE_TO_NATO);
    await alice.context().close();

    // Chloe, whose clearance does not allow it, sees it listed with the
    // marking of that alternative label, which its refusal names too.
    expect(await restrictedRows(chloe, RELEASABLE_TO_NATO)).toBe(before + 1);
    const refused = await chloe.goto(`/documents/${documentId}/edit`);
    expect(refused?.status()).toBe(403);
    await expect(chloe.locator('main p').first()).toHaveText(`This document's base label is beyond your clearance: ${RELEASABLE_TO_NATO}`);
    await chloe.context().close();
  });
});
