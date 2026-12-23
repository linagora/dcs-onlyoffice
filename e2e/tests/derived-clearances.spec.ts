import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { CHLOE, entryForm } from './support/clearances.ts';
import { ALLIANCE_LABELS } from './support/demo-labels.ts';
import { browserFetch, openDocument, openedDocumentId } from './support/documents.ts';
import { BINDING_NAMESPACE, DOCX_TYPE, LABEL_NAMESPACE } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields } from './support/journal.ts';
import { newPortionForm, offeredClassifications } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { insertPortion, leaveAndWaitForSave, shownPortions, storedDocx } from './support/portions.ts';
import { upload, type UploadedFile, withCustomXmlPart } from './support/uploads.ts';

// DEMO-FR says how to read the labels of DEMO-ALLIANCE (ADR 0025): DIFFUSION
// RESTREINTE released to NATO reads as ALLIANCE RESTRICTED released to the
// alliance, NON PROTÉGÉ as ALLIANCE UNCLASSIFIED, and SPÉCIAL FRANCE is
// equivalent to EYES ONLY only when a label is issued. Alice, cleared under DEMO-FR, thus
// holds a clearance derived under DEMO-ALLIANCE; chloe one lower; bob holds
// one under DEMO-ALLIANCE, ALLIANCE UNCLASSIFIED, which prevails over the one
// he would derive; dan holds one under DEMO-ALLIANCE alone.

const TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
const ALLIANCE_OID = '2.25.262009453715340211736487108547298361412';
const { unclassified, restricted, releasable, releasableEyesOnly } = ALLIANCE_LABELS;

// A report that a labelling tool of the alliance labelled ALLIANCE RESTRICTED
// released to the alliance: an ADatP-4778 binding of its document label,
// unsigned, and no base label part of the platform's.
async function allianceReport(): Promise<UploadedFile> {
  const label =
    `<slab:originatorConfidentialityLabel xmlns:slab="${LABEL_NAMESPACE}"><slab:ConfidentialityInformation>` +
    `<slab:PolicyIdentifier URI="urn:oid:${ALLIANCE_OID}">DEMO-ALLIANCE</slab:PolicyIdentifier><slab:Classification>ALLIANCE RESTRICTED</slab:Classification>` +
    `<slab:Category Type="PERMISSIVE" TagName="Releasable To" URI="urn:oid:${ALLIANCE_OID}.2"><slab:GenericValue>ALLIANCE</slab:GenericValue></slab:Category>` +
    '</slab:ConfidentialityInformation></slab:originatorConfidentialityLabel>';
  const binding =
    `<mb:BindingInformation xmlns:mb="${BINDING_NAMESPACE}"><mb:MetadataBindingContainer><mb:MetadataBinding Id="mb-document">` +
    `<mb:Metadata>${label}</mb:Metadata><mb:DataReference URI="pack:///word/document.xml"/>` +
    '</mb:MetadataBinding></mb:MetadataBindingContainer></mb:BindingInformation>';
  return { name: 'Fictional alliance report.docx', mimeType: DOCX_TYPE, buffer: await withCustomXmlPart(await readFile(TEMPLATE), binding, BINDING_NAMESPACE) };
}

test.describe('dan, who holds a clearance under the alliance policy alone', () => {
  test.use({ account: DEMO_ACCOUNTS.dan });

  test("uploads a file labelled under it, which alice reads through her clearance derived under it, but for a portion whose category has an equivalence at origination only, and which neither chloe nor bob opens", async ({
    page,
    browser,
  }) => {
    expect(await upload(page, await allianceReport(), 'carried')).toBe(303);

    // Outside missions, the document keeps the label of the alliance, and the
    // panel offers the alliance's labels.
    const documentId = await openedDocumentId(page);
    await expect(pluginPanel(page).getByTestId('base-label-marking')).toHaveText(releasable.marking);
    expect(await offeredClassifications(newPortionForm(page))).toEqual(['Choose a classification', unclassified.marking, restricted.marking]);
    const released = markedText('Fictional paragraph released to the alliance');
    const eyesOnly = markedText('Fictional paragraph for the eyes of the alliance only');
    await insertPortion(page, { marking: releasable.marking, text: released });
    await insertPortion(page, { marking: releasableEyesOnly.marking, text: eyesOnly });
    await leaveAndWaitForSave([page], documentId, 2);
    expect((await storedDocx(page, documentId)).baseLabel).toBe(releasable.code);

    const alice = await signedInPage(browser, DEMO_ACCOUNTS.alice);
    await openDocument(alice, documentId);
    await expect
      .poll(() => shownPortions(alice))
      .toEqual([
        { marking: releasable.marking, text: released, notice: null },
        { marking: releasableEyesOnly.marking, text: null, notice: 'Access denied' },
      ]);
    await alice.context().close();
    for (const account of [DEMO_ACCOUNTS.chloe, DEMO_ACCOUNTS.bob]) {
      const reader = await signedInPage(browser, account);
      expect((await browserFetch(reader, `/documents/${documentId}/edit`)).status).toBe(403);
      await reader.context().close();
    }
  });
});

// The rows of the administration page that show the clearances derived for a
// person, which hold no form.
function derivedRows(page: Page, email: string): Locator {
  return page.getByRole('row').filter({ hasText: email }).filter({ hasText: /Derived from / });
}

// The journal's entries about chloe's clearances.
const CHLOE_JOURNAL = `/admin/journal?${new URLSearchParams({ person: CHLOE, category: 'clearance' }).toString()}`;

// The fields of the journal's entry of a message about one of chloe's
// entries, once written.
async function entryJournalFields(page: Page, message: string, entry: string): Promise<Record<string, unknown>> {
  const row = page.getByRole('row').filter({ hasText: message }).filter({ hasText: `entry: ${entry}` });
  await expect
    .poll(async () => {
      await page.goto(CHLOE_JOURNAL);
      return row.count();
    })
    .toBe(1);
  return journalFields(row);
}

// Waits for the newest entry of the journal about a change of chloe's
// derived clearances to hold the fields expected: each grant and removal of
// the test changes them the other way, so that an older run's entry never
// passes for this one's.
async function expectNewestDerivedChange(page: Page, expected: Record<string, unknown>): Promise<void> {
  await expect
    .poll(async () => {
      await page.goto(CHLOE_JOURNAL);
      const newest = page.getByRole('row').filter({ hasText: 'Derived clearance changed' }).first();
      return (await newest.count()) === 0 ? null : journalFields(newest);
    })
    .toMatchObject(expected);
}

// Chloe's NON PROTÉGÉ derives ALLIANCE UNCLASSIFIED, as the journal keeps it.
const CHLOE_DERIVED = { derivedFrom: 'DEMO-FR', classification: 'ALLIANCE UNCLASSIFIED', categories: [] };

test('the administration page grants a clearance under another policy, which prevails over the one derived there, then removes it, and the journal keeps both and the changes of the derived clearance', async ({
  page,
}) => {
  const removal = page.getByRole('form', { name: `Removal of the clearance of ${CHLOE} under DEMO-ALLIANCE`, exact: true });
  try {
    await page.goto('/admin/clearances');
    // No form changes the clearance derived for chloe.
    await expect(derivedRows(page, CHLOE)).toHaveCount(1);
    await expect(derivedRows(page, CHLOE)).toContainText('DEMO-ALLIANCE');
    await expect(derivedRows(page, CHLOE)).toContainText('Derived from DEMO-FR');
    await expect(derivedRows(page, CHLOE)).toContainText(unclassified.marking);
    await expect(derivedRows(page, CHLOE).getByRole('form')).toHaveCount(0);

    await page.getByRole('row').filter({ hasText: CHLOE }).getByText('Grant a clearance under DEMO-ALLIANCE', { exact: true }).click();
    const grant = page.getByRole('form', { name: `New clearance of ${CHLOE} under DEMO-ALLIANCE`, exact: true });
    await grant.getByLabel('Highest classification').selectOption({ label: restricted.marking });
    await grant.getByRole('checkbox', { name: 'DIFFUSION ALLIANCE', exact: true }).check();
    await grant.getByLabel('Valid from').fill('2026-01-01');
    await grant.getByLabel('Valid through').fill('2035-12-31');
    await grant.getByRole('button', { name: 'Grant' }).click();

    await expect(page.getByRole('status')).toHaveText(`Clearance of ${CHLOE} saved.`);
    const held = entryForm(page, CHLOE, 'DEMO-ALLIANCE');
    await expect(held.getByLabel('Highest classification')).toHaveValue('ALLIANCE RESTRICTED');
    await expect(derivedRows(page, CHLOE)).toHaveCount(0);
    const entry = await held.locator('input[name="entry"]').inputValue();
    expect(await entryJournalFields(page, 'Clearance added', entry)).toMatchObject({
      policy: 'DEMO-ALLIANCE',
      after: { classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'] },
    });
    await expectNewestDerivedChange(page, { policy: 'DEMO-ALLIANCE', cause: 'held-clearance', before: [CHLOE_DERIVED], after: [] });

    await page.goto('/admin/clearances');
    await removal.getByRole('button', { name: 'Remove' }).click();

    await expect(page.getByRole('status')).toHaveText(`A clearance of ${CHLOE} removed.`);
    await expect(entryForm(page, CHLOE, 'DEMO-ALLIANCE')).toHaveCount(0);
    await expect(derivedRows(page, CHLOE)).toContainText(unclassified.marking);
    expect(await entryJournalFields(page, 'Clearance removed', entry)).toMatchObject({
      policy: 'DEMO-ALLIANCE',
      before: { classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'] },
    });
    await expectNewestDerivedChange(page, { policy: 'DEMO-ALLIANCE', cause: 'held-clearance', before: [], after: [CHLOE_DERIVED] });
  } finally {
    // Chloe holds no clearance under DEMO-ALLIANCE in the demo seed.
    await page.goto('/admin/clearances');
    if ((await removal.count()) > 0) {
      await removal.getByRole('button', { name: 'Remove' }).click();
      await expect(page.getByRole('status')).toHaveText(`A clearance of ${CHLOE} removed.`);
    }
  }
});
