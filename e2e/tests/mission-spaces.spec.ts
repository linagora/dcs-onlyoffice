import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { documentLogEntries } from './support/deployment.ts';
import { browserFetch, documentLink, missionSpace, openDocument, openedDocumentId, openNewDocument, outsideMissions } from './support/documents.ts';
import { BINDING_NAMESPACE, DOCX_TYPE } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { stringField } from './support/json.ts';
import { baseLabelButton, baseLabelForm, categoryChoice, newPortionForm, offeredCategories, setBaseLabel } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { ENDED_VALIDITY, importNorthwindMission, NORTHWIND_MISSION, NORTHWIND_MISSION_NAME } from './support/mission-profiles.ts';
import { addToParagraph, pluginFrame, pluginPanel, replaceCustomXmlParts } from './support/plugin.ts';
import { forceSavedDocx, insertPortion, portionPagePath, shownPortions, storedDocx } from './support/portions.ts';
import { chooseFile, chooseUploadedFile, forgedUpload, refusalOnChoice, upload, type UploadedFile, uploadForm, withCustomXmlPart } from './support/uploads.ts';

// The space of the mission that the tests share with the demo (ADR 0022),
// whose profile takes NORTHWIND 26, of the Context tag set of DEMO-FR, as
// its context value, and FRA and GBR as its release. Alice's clearance holds
// the national context, NORTHWIND 26 and FRA; bob's NORTHWIND 26 and GBR;
// chloe's none.
const TEMPLATE = new URL('../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
const LABELLED_IN_MICROSOFT_365 = new URL('../../deploy/demo/uploads/fictional-report-labelled-in-microsoft-365.docx', import.meta.url);
const DOCUMENT_NAMESPACE = 'urn:linagora:dcs:document:1';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const MISSION = 'DIFFUSION RESTREINTE – NORTHWIND 26';
const MISSION_RELEASED = 'DIFFUSION RESTREINTE – NORTHWIND 26 – DIFFUSION FRA, GBR';
const NATIONAL = 'DIFFUSION RESTREINTE – NATIONAL';
// The demo SPIF's codes of the labels the tests read back from files.
const CODES = {
  mission: 'DEMO-FR:2/4.2',
  missionReleased: 'DEMO-FR:2/4.2/2.2+3',
  national: 'DEMO-FR:2/4.1',
  southernCross: 'DEMO-FR:2/4.3',
} as const;
// The platform's document part with the base label and the label of the
// code given, as someone writing in the file past the panel could.
function documentPart(code: string): string {
  return `<dcs:document xmlns:dcs="${DOCUMENT_NAMESPACE}" base="${code}" label="${code}"/>`;
}

// Saves the open document until the portal's log names it with the message
// given. The Document Server saves a change once it has reached it: the save
// is asked for again until then.
async function forceSavedUntilLogged(page: Page, documentId: string, since: Date, message: string): Promise<void> {
  await expect
    .poll(
      async () => {
        await browserFetch(page, `/documents/${documentId}/forcesave`, 'POST');
        return documentLogEntries(since, message, documentId).length;
      },
      { timeout: 60_000, intervals: [2_000] },
    )
    .toBeGreaterThan(0);
}

// The fields of the journal's refused saves of a document, read in a page of
// its own, so that the editor stays open.
async function refusedSaves(page: Page, documentId: string): Promise<Record<string, unknown>[]> {
  const journal = await page.context().newPage();
  const refused = await journalRow(journal, { category: 'save', document: documentId }, 'Save refused for its labels');
  const fields = await Promise.all((await refused.all()).map((row) => journalFields(row)));
  await journal.close();
  return fields;
}

// The template labelled by another tool with a binding of the given label,
// unsigned, and no base label part of the platform's.
async function labelledWith(page: Page, code: string): Promise<UploadedFile> {
  const answer = await browserFetch(page, '/api/policy/policies/DEMO-FR/labels/adatp4774', 'POST', { code });
  const label = stringField(JSON.parse(answer.body.toString('utf8')), 'xml');
  if (label === null) {
    throw new Error(`The policy service gave no XML for label ${code}`);
  }
  const binding =
    `<mb:BindingInformation xmlns:mb="${BINDING_NAMESPACE}"><mb:MetadataBindingContainer><mb:MetadataBinding Id="mb-document">` +
    `<mb:Metadata>${label}</mb:Metadata><mb:DataReference URI="pack:///word/document.xml"/>` +
    '</mb:MetadataBinding></mb:MetadataBindingContainer></mb:BindingInformation>';
  return { name: 'Fictional labelled report.docx', mimeType: DOCX_TYPE, buffer: await withCustomXmlPart(await readFile(TEMPLATE), binding, BINDING_NAMESPACE) };
}

test.beforeEach(async ({ page }) => {
  await importNorthwindMission(page);
});

test("a document created in a mission's space holds the mission's context, and each portion opens only to whom its label allows", async ({ page, browser }) => {
  await page.goto('/');
  await expect(missionSpace(page, NORTHWIND_MISSION).getByRole('heading', { level: 3 })).toHaveText(NORTHWIND_MISSION_NAME);
  await expect(outsideMissions(page).getByRole('heading', { level: 2 })).toHaveText([
    'Documents outside any mission',
    'Templates',
    'Upload',
  ]);

  const documentId = await openNewDocument(page, 'exercise-northwind.docx', NORTHWIND_MISSION);

  // The document got the least restrictive label of the space, whose base
  // labels all hold the mission's context value, and are released to the
  // nations of its profile at most.
  const panel = pluginPanel(page);
  await expect(panel.getByTestId('base-label-marking')).toHaveText('NON PROTÉGÉ – NORTHWIND 26');
  await baseLabelButton(page).click();
  const baseForm = baseLabelForm(page);
  await baseForm.getByLabel('Classification').selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(baseForm.getByTestId('resulting-label')).toHaveText(MISSION);
  expect(await offeredCategories(baseForm)).toEqual(['SPÉCIAL FRANCE', 'NORTHWIND 26', 'FRA', 'GBR']);
  await expect(categoryChoice(baseForm, 'NORTHWIND 26')).toBeChecked();
  await expect(categoryChoice(baseForm, 'NORTHWIND 26')).toBeDisabled();
  await expect(baseForm.getByTestId('label-rule')).toHaveText("This mission's space requires: NORTHWIND 26.");
  await baseForm.getByRole('button', { name: 'Save the base label' }).click();
  await expect(panel.getByTestId('base-label-marking')).toHaveText(MISSION);

  // A portion holds the mission's context value or the national one, and the
  // panel chooses neither for alice, whose clearance holds both.
  const portionForm = newPortionForm(page);
  await portionForm.getByLabel('Classification').selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(portionForm.getByTestId('label-missing')).toHaveText("This mission's space requires: NATIONAL or NORTHWIND 26.");
  expect(await offeredCategories(portionForm)).toEqual(['SPÉCIAL FRANCE', 'NATIONAL', 'NORTHWIND 26', 'FRA', 'GBR']);
  await expect(categoryChoice(portionForm, 'NATIONAL')).not.toBeChecked();
  await expect(categoryChoice(portionForm, 'NORTHWIND 26')).not.toBeChecked();
  const missionText = markedText('Fictional paragraph of the mission');
  const nationalText = markedText('Fictional national paragraph');
  await insertPortion(page, { marking: MISSION_RELEASED, text: missionText });
  await insertPortion(page, { marking: NATIONAL, text: nationalText });
  const docx = await forceSavedDocx(page, documentId, (saved) => saved.baseLabel === CODES.mission && saved.portionParts.length === 2);
  const portionOf = (code: string): string => {
    const id = docx.portionParts.find((part) => part.label === code)?.id;
    if (id === null || id === undefined) {
      throw new Error(`The saved document holds no portion labelled ${code}`);
    }
    return id;
  };
  // The national portion is more restrictive than the base label.
  await expect(panel.getByTestId('document-label-marking')).toHaveText(`${MISSION} – CONTIENT DES PORTIONS PLUS RESTRICTIVES`);
  await expect.poll(() => shownPortions(page)).toEqual([
    { marking: NATIONAL, text: nationalText, notice: null },
    { marking: MISSION_RELEASED, text: missionText, notice: null },
  ]);

  // Bob holds the mission's context value and GBR, not the national context.
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await bob.goto('/');
  await expect(missionSpace(bob, NORTHWIND_MISSION).locator(documentLink(documentId))).toHaveCount(1);
  await expect(outsideMissions(bob).locator(documentLink(documentId))).toHaveCount(0);
  await openDocument(bob, documentId);
  await expect.poll(() => shownPortions(bob)).toEqual([
    { marking: NATIONAL, text: null, notice: 'Access denied' },
    { marking: MISSION_RELEASED, text: missionText, notice: null },
  ]);
  // He may open the document, so its portion page opens, but OpenTDF refuses
  // him the key to the national portion.
  await bob.goto(portionPagePath({ documentId, portionId: portionOf(CODES.national) }));
  await expect(bob.getByTestId('portion-notice')).toHaveText('Access denied');
  await expect(bob.getByTestId('portion-text')).toHaveCount(0);
  await bob.context().close();

  // Chloe holds neither: the document is a restricted row outside any space.
  const chloe = await signedInPage(browser, DEMO_ACCOUNTS.chloe);
  await chloe.goto('/');
  await expect(missionSpace(chloe, NORTHWIND_MISSION)).toHaveCount(0);
  await expect(outsideMissions(chloe).locator('tr.restricted-document', { hasText: 'NORTHWIND 26' }).first()).toBeVisible();
  expect((await chloe.goto(portionPagePath({ documentId, portionId: portionOf(CODES.missionReleased) })))?.status()).toBe(403);
  await chloe.context().close();
});

test("an upload into a mission's space keeps to the mission's context, and one outside any mission holds none", async ({ page }) => {
  // The base label of a file that carries none holds the mission's context
  // value, which the space chooses, and is released to the nations of its
  // profile at most.
  const unlabelled = { name: 'Fictional unlabelled report.docx', mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) };
  const spaceForm = await chooseUploadedFile(page, unlabelled, NORTHWIND_MISSION);
  await spaceForm.getByLabel('Classification').selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(spaceForm.getByTestId('resulting-label')).toHaveText(MISSION);
  expect(await offeredCategories(spaceForm)).toEqual(['SPÉCIAL FRANCE', 'NORTHWIND 26', 'FRA', 'GBR']);
  await expect(categoryChoice(spaceForm, 'NORTHWIND 26')).toBeChecked();
  await expect(categoryChoice(spaceForm, 'NORTHWIND 26')).toBeDisabled();

  // A file whose label is not the space's is refused as soon as it is
  // chosen.
  const notTheMission = "The base label must hold the mission's context value, NORTHWIND 26, and no other value of Context.";
  expect(await refusalOnChoice(page, await labelledWith(page, CODES.southernCross), NORTHWIND_MISSION)).toContain(notTheMission);
  expect(await refusalOnChoice(page, await labelledWith(page, CODES.mission))).toContain("The base label holds NORTHWIND 26 of Context, which only a document of a mission's space holds.");

  // A file that Microsoft 365 labelled carries a label outside any mission.
  const labelledInMicrosoft365 = { name: 'Fictional report labelled in Microsoft 365.docx', mimeType: DOCX_TYPE, buffer: await readFile(LABELLED_IN_MICROSOFT_365) };
  expect(await refusalOnChoice(page, labelledInMicrosoft365, NORTHWIND_MISSION)).toContain(notTheMission);

  // The portal refuses it at the upload all the same.
  expect(await forgedUpload(page, labelledInMicrosoft365, '', NORTHWIND_MISSION)).toBe(422);
  await expect(page.getByRole('main')).toContainText(notTheMission);

  // Outside any mission, a label in the national context is no mission's.
  expect(await upload(page, await labelledWith(page, CODES.national), 'carried')).toBe(303);
  await expect(pluginPanel(page).getByTestId('base-label-marking')).toHaveText(NATIONAL);

  const since = new Date();
  expect(await upload(page, unlabelled, { marking: MISSION }, NORTHWIND_MISSION)).toBe(303);
  const documentId = await openedDocumentId(page);
  await expect(pluginPanel(page).getByTestId('base-label-marking')).toHaveText(MISSION);
  // The journal names the mission whose space the file went into.
  await expect
    .poll(() => documentLogEntries(since, 'Document uploaded', documentId))
    .toEqual([expect.objectContaining({ base: CODES.mission, mission: NORTHWIND_MISSION, user: 'alice' })]);
});

// Each upload form of the home page builds its label apart from the others:
// the identifiers that tie a field to what describes it are unique in the
// page, for assistive technologies to find the right one.
test("the upload forms of a mission's space and outside any mission each build a label with identifiers of their own", async ({ page }) => {
  const unlabelled = { name: 'Fictional unlabelled report.docx', mimeType: DOCX_TYPE, buffer: await readFile(TEMPLATE) };
  await page.goto('/');
  for (const mission of [NORTHWIND_MISSION, null]) {
    const form = uploadForm(page, mission);
    await chooseFile(form, unlabelled);
    await form.getByLabel('Classification').selectOption({ label: DIFFUSION_RESTREINTE });
    await expect(categoryChoice(form, 'FRA')).toBeVisible();
  }

  const ids = await page.locator('[id]').evaluateAll((elements) => elements.map((element) => element.id));
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
});

test("a save whose base label leaves the mission's context is refused and journaled, and the stored file keeps its label", async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx', NORTHWIND_MISSION);
  await setBaseLabel(page, MISSION);
  await forceSavedDocx(page, documentId, (saved) => saved.baseLabel === CODES.mission);
  const frame = await pluginFrame(page);

  const since = new Date();
  await replaceCustomXmlParts(frame, DOCUMENT_NAMESPACE, documentPart(CODES.national));
  await forceSavedUntilLogged(page, documentId, since, 'The policy service refused labels that leave the place of the document');

  expect(await refusedSaves(page, documentId)).toContainEqual(
    expect.objectContaining({ mission: NORTHWIND_MISSION, reason: "The base label must hold the mission's context value, NORTHWIND 26, and no other value of Context" }),
  );
  expect((await storedDocx(page, documentId)).baseLabel).toBe(CODES.mission);

  // Once the document holds the mission's context again, its saves are
  // stored. The addition is text in clear, which the Document Server reads
  // by design: it carries no portion marker.
  const addition = ' Fictional addition after the refusal.';
  await replaceCustomXmlParts(frame, DOCUMENT_NAMESPACE, documentPart(CODES.mission));
  await addToParagraph(frame, 0, addition);
  const stored = await forceSavedDocx(page, documentId, (saved) => saved.bodyText.includes(addition));
  expect(stored.baseLabel).toBe(CODES.mission);
});

// Outside any mission, such a save would be stored unsigned: in a space, its
// labels would then go unchecked.
test("a save in a mission's space whose labels the policy service cannot check is refused and journaled", async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx', NORTHWIND_MISSION);
  await setBaseLabel(page, MISSION);
  await forceSavedDocx(page, documentId, (saved) => saved.baseLabel === CODES.mission);

  // DEMO-FR has no classification of lacv 9: the policy service cannot
  // compute the document label of that base label.
  const since = new Date();
  await replaceCustomXmlParts(await pluginFrame(page), DOCUMENT_NAMESPACE, documentPart('DEMO-FR:9'));
  await forceSavedUntilLogged(page, documentId, since, 'A save is not stored: the policy service could not check its labels');

  expect(await refusedSaves(page, documentId)).toContainEqual(
    expect.objectContaining({ mission: NORTHWIND_MISSION, reason: 'The policy service could not check the labels of a document of a mission space' }),
  );
  expect((await storedDocx(page, documentId)).baseLabel).toBe(CODES.mission);
});

test('the documents of a mission that is no longer open are listed apart, and open to be read only', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx', NORTHWIND_MISSION);

  // A newer version of the profile, whose validity has ended.
  await importNorthwindMission(page, { validity: ENDED_VALIDITY });
  try {
    await page.goto('/');
    await expect(missionSpace(page, NORTHWIND_MISSION)).toHaveCount(0);
    const closed = page.locator('section.closed-missions');
    await expect(closed.getByRole('heading')).toHaveText(['Missions that are no longer open', NORTHWIND_MISSION]);
    await expect(closed.locator(`a[href="/documents/${documentId}/view"]`).first()).toBeVisible();
    await expect(closed.locator(`${documentLink(documentId)}, form`)).toHaveCount(0);
    await expect(outsideMissions(page).locator(documentLink(documentId))).toHaveCount(0);

    await page.goto(`/documents/${documentId}/edit`);
    await expect(page).toHaveURL(new RegExp(`/documents/${documentId}/view$`));
  } finally {
    await importNorthwindMission(page);
  }
});
