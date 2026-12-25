import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DEMO_ACCOUNTS } from '../tests/support/accounts.ts';
import { BOB, BOB_TERMS, saveTerms, yesterday } from '../tests/support/clearances.ts';
import { copyContentsOf } from '../tests/support/clipboard.ts';
import { COPY_BLOCKED, COPY_FOUND, copyInClear, typeCopyInOwnParagraph } from '../tests/support/copy-guard.ts';
import { MARKING_LANGUAGE } from '../tests/support/deployment.ts';
import {
  dismissEditorTip,
  documentLink,
  editorDisconnection,
  missionSpace,
  moveCursorToStart,
  openDocument,
  openedDocumentId,
  openNewDocument,
  outsideMissions,
} from '../tests/support/documents.ts';
import { DOCX_TYPE, labelOfXml, pageMarkingTexts } from '../tests/support/docx.ts';
import {
  boundLabelText,
  DOCUMENT_LABEL_ASSERTION_ID,
  envelopeManifestOf,
  envelopeWithLabelBoundByAuthority,
  labelBindingByKeys,
} from '../tests/support/envelopes.ts';
import { journalFields, journalRow } from '../tests/support/journal.ts';
import { chooseLabel, newPortionForm, setBaseLabel } from '../tests/support/labels.ts';
import type { MarkedText } from '../tests/support/marker.ts';
import { importNorthwindMission, MISSION_CONTEXT, NORTHWIND_MISSION, NORTHWIND_MISSION_NAME } from '../tests/support/mission-profiles.ts';
import { bubble, insertEnvelope, labelAuthoritySignature, labelXmlOf, pluginFrame, pluginPanel, selectParagraphs } from '../tests/support/plugin.ts';
import { labelAuthorityKeys, markingOfLabel } from '../tests/support/policy-service.ts';
import {
  insertPortion,
  leaveAndWaitForSave,
  portionPageAddress,
  portionPagePath,
  savedPortion,
  scrollToPortions,
  shownPortions,
  storedDocx,
  storedFile,
} from '../tests/support/portions.ts';
import { demoAuthorityCertificate, verifyBindingSignature } from '../tests/support/signature.ts';
import { fillUploadForm, sealedCopyFile, uploadButton } from '../tests/support/uploads.ts';
import {
  cellValue,
  closePrintPreview,
  editorHeadersAndFooters,
  insertWorkbookPortion,
  openPrintPreview,
  openProtectionConfirmation,
  selectCells,
  SUPPLY_ROWS,
} from '../tests/support/workbooks.ts';
import { everySheetShows, inspectXlsx } from '../tests/support/xlsx.ts';

// The Word file of the demo generator that the example Microsoft 365 tenant
// labelled DIFFUSION RESTREINTE released to NATO.
const LABELLED_WORD_FILE = new URL('../../deploy/demo/uploads/fictional-report-labelled-in-microsoft-365.docx', import.meta.url);
// The phrases of the demo SPIF's markings that the scenario picks and checks,
// in the two languages the SPIF gives them in.
const MARKING_PHRASES = {
  fr: {
    restricted: 'DIFFUSION RESTREINTE',
    specialFrance: 'SPÉCIAL FRANCE',
    releasableToNato: 'DIFFUSION OTAN',
    moreRestrictivePortions: 'CONTIENT DES PORTIONS PLUS RESTRICTIVES',
  },
  en: {
    restricted: 'RESTRICTED',
    specialFrance: 'SPECIAL FRANCE',
    releasableToNato: 'RELEASABLE TO NATO',
    moreRestrictivePortions: 'CONTAINS MORE RESTRICTIVE PORTIONS',
  },
} as const;
const PHRASES = markingPhrases(MARKING_LANGUAGE);
// The markings of the labels the scenario uses, in the stack's marking
// language: the constants keep the demo labels' names.
const DIFFUSION_RESTREINTE = PHRASES.restricted;
const SPECIAL_FRANCE = `${DIFFUSION_RESTREINTE} – ${PHRASES.specialFrance}`;
const RELEASABLE_TO_NATO = `${DIFFUSION_RESTREINTE} – ${PHRASES.releasableToNato}`;
const WITH_MORE_RESTRICTIVE_PORTIONS = `${DIFFUSION_RESTREINTE} – ${PHRASES.moreRestrictivePortions}`;
// The uploaded report's paragraph on transport, by its position among the
// body's elements, and its text: content that went through the Document
// Server in clear, which the French officer protects.
const REPORT_TRANSPORT = { position: 6, text: 'Two fictional convoys a day link the rear base and the command posts.' };
// The demo SPIF's code for SPECIAL FRANCE.
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';
// The demo SPIF's code for DIFFUSION RESTREINTE, the lower label of step 22.
const DIFFUSION_RESTREINTE_CODE = 'DEMO-FR:2';
// The markings of DIFFUSION RESTREINTE in the mission's context value and in
// the national context, which the demo SPIF marks the same in both
// languages, and its codes for them.
const NORTHWIND_26 = `${DIFFUSION_RESTREINTE} – NORTHWIND 26`;
const NATIONAL = `${DIFFUSION_RESTREINTE} – NATIONAL`;
const NORTHWIND_26_CODE = 'DEMO-FR:2/4.2';
const NATIONAL_CODE = 'DEMO-FR:2/4.1';
// What the panel shows, in the editor's English, of a portion whose label
// does not give its envelope attributes.
const REFUSED_LABEL = 'Refused label';
const MISLABELLED = "Not shown: this portion's label does not match the access rules of its envelope.";
const TEXT_TEMPLATE = 'exercise-northwind.docx';
const WORKBOOK_TEMPLATE = 'exercise-northwind-logistics.xlsx';
// Empty cells of the workbook template's sheet, where the portions go, wide
// and high enough for a placeholder to show its whole marking.
const FIRST_CELLS = 'F4:I5';
const SECOND_CELLS = 'F7:I8';
// The centre section of a workbook's headers and footers once a portion is
// more restrictive than its base label: bold, in the colour the demo SPIF
// gives DIFFUSION RESTREINTE.
const WITH_MORE_RESTRICTIVE_PORTIONS_CENTRE = `&C&"-,Bold"&KE8590C${WITH_MORE_RESTRICTIVE_PORTIONS}`;

// The two people of the demo until step 28: the French officer, an
// administrator cleared for every label of the demo policy outside missions
// that releases to NATO, and the allied officer, cleared for the same but
// SPECIAL FRANCE; both signed in, in browsers of their own. Both hold the
// context value of the mission of the last steps, and the French officer the
// national context too.
export interface DemoPeople {
  alice: Page;
  bob: Page;
}

export interface DemoOptions {
  // Keeps what a page shows at a step: the walkthrough takes its screenshot,
  // and the replay stays on it, for the video.
  capture: (page: Page, name: string) => Promise<void>;
  // Likewise for the top of the editor's first page.
  captureTopOfPage: (page: Page, name: string) => Promise<void>;
  // A portion's fictional text.
  text: (words: string) => MarkedText;
  // Signs in the person outside the mission, in a browser of their own, once
  // step 28 needs them.
  signInOutsider: () => Promise<Page>;
}

// The demo scenario, step by step, as docs/walkthrough.md tells it: in a text
// document, then in a workbook, on a portion page, with a forged label, with a
// sealed copy, with a copy in clear, and last in a mission's space. It checks
// each step's outcome, so that a broken demo fails.
export async function playDemo(people: DemoPeople, options: DemoOptions): Promise<void> {
  const raised = await playTextDocumentPart(people, options);
  await playWorkbookPart(people, options);
  await playPortionPagePart(people, options, raised);
  await playForgedLabelPart(people, raised);
  await playSealedCopyPart(people, options, raised);
  await playCopyInClearPart(people, options, raised);
  await playMissionPart(people, options);
}

// Step 22 for a demo played by hand, once the stack is reset: the French
// officer seals a paragraph at SPECIAL FRANCE in a DIFFUSION RESTREINTE
// document of her own, and the allied officer copies its envelope under a
// lower label, as the step tells. Gives the id of the allied officer's
// document, which her panel refuses.
export async function prepareForgedLabel({ alice, bob }: DemoPeople, text: (words: string) => MarkedText): Promise<string> {
  const aliceDocumentId = await newRestrictedDocument(alice);
  await insertPortion(alice, {
    marking: SPECIAL_FRANCE,
    text: text('Fictional paragraph: the special forces reach the landing zone at dawn on day 3.'),
  });
  const sealed = await savedPortion(alice, aliceDocumentId);
  const documentId = await forgedLabelDocument(bob, sealed.envelope);
  await expectForgedLabelRefused(alice, documentId);
  return documentId;
}

// The text document's portion raised to SPECIAL FRANCE, with its text.
interface RaisedPortion {
  documentId: string;
  portionId: string;
  text: MarkedText;
}

// Steps 1 to 11, in a text document. It gives the allied officer his
// clearance back, which it ends, whatever happens, and returns the portion
// raised to SPECIAL FRANCE.
async function playTextDocumentPart({ alice, bob }: DemoPeople, options: DemoOptions): Promise<RaisedPortion> {
  const alicePanel = pluginPanel(alice);
  const aliceItem = (id: string) => portionItem(alice, id);
  const bobItem = (id: string) => portionItem(bob, id);
  const first = options.text('Fictional paragraph: the liaison officers join the control cell on day 1.');
  const second = options.text('Fictional paragraph: the logistics group reaches the rear base on day 2.');
  const changed = options.text('Fictional paragraph, changed: the liaison officers join the control cell on day 2.');

  const documentId = await test.step('1. The French officer gives a new document its base label', async () => {
    const id = await openNewDocument(alice, TEXT_TEMPLATE);
    await dismissEditorTip(alice, 15_000);
    await setBaseLabel(alice, DIFFUSION_RESTREINTE);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    await options.capture(alice, '01-base-label');
    return id;
  });

  const [firstId, secondId] = await test.step('2. She types two protected portions in the panel', async () => {
    await insertPortion(alice, { marking: DIFFUSION_RESTREINTE, text: first });
    await insertPortion(alice, { marking: DIFFUSION_RESTREINTE, text: second });
    const ids = [await portionIdOf(alice, first), await portionIdOf(alice, second)] as const;
    await expect(aliceItem(ids[0]).getByTestId('portion-text')).toHaveText(first);
    await expect(aliceItem(ids[1]).getByTestId('portion-text')).toHaveText(second);
    await scrollToPortions(alice);
    await options.capture(alice, '02-portions');
    return ids;
  });

  await test.step('3. The allied officer co-edits the document and reads both portions', async () => {
    await openDocument(bob, documentId);
    await dismissEditorTip(bob, 15_000);
    await expect(bobItem(firstId).getByTestId('portion-text')).toHaveText(first);
    await expect(bobItem(secondId).getByTestId('portion-text')).toHaveText(second);
    await scrollToPortions(bob);
    await options.capture(bob, '03-co-editing');
  });

  await test.step('4. The French officer changes the first portion, which the allied officer sees', async () => {
    await aliceItem(firstId).getByRole('button', { name: 'Change', exact: true }).click();
    const textbox = aliceItem(firstId).getByRole('textbox', { name: 'Portion text' });
    await expect(textbox).toHaveValue(first);
    await expect(bobItem(firstId).getByTestId('portion-status')).toHaveText('Being changed by Alice Martin.');
    await scrollToPortions(bob);
    await textbox.fill(changed);
    await options.capture(bob, '04-being-changed');
    await aliceItem(firstId).getByRole('button', { name: 'Save the change' }).click();
    await expect(bobItem(firstId).getByTestId('portion-text')).toHaveText(changed);
    await expect(bobItem(firstId).getByTestId('portion-status')).toHaveCount(0);
  });

  await test.step('5. She raises it to SPECIAL FRANCE, which shuts the allied officer out', async () => {
    await aliceItem(firstId).getByRole('button', { name: 'Change', exact: true }).click();
    await expect(aliceItem(firstId).getByRole('textbox', { name: 'Portion text' })).toBeVisible();
    await chooseLabel(aliceItem(firstId), SPECIAL_FRANCE);
    await aliceItem(firstId).getByRole('button', { name: 'Save the change' }).click();
    await expect(bobItem(firstId).getByTestId('portion-marking')).toHaveText(SPECIAL_FRANCE);
    await expect(bobItem(firstId).getByTestId('portion-notice')).toHaveText('Access denied');
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(WITH_MORE_RESTRICTIVE_PORTIONS);
    await scrollToPortions(bob);
    await options.capture(bob, '05-access-denied');
  });

  await test.step('6. She deletes the second portion, which leaves both panels', async () => {
    await aliceItem(secondId).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(aliceItem(secondId).getByTestId('deletion-confirmation')).toBeVisible();
    await options.capture(alice, '06-deletion');
    await alicePanel.getByRole('button', { name: 'Delete the portion' }).click();
    await expect(aliceItem(secondId)).toHaveCount(0);
    await expect(bobItem(secondId)).toHaveCount(0);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(WITH_MORE_RESTRICTIVE_PORTIONS);
  });

  await test.step('7. The page marking follows the document label', async () => {
    await moveCursorToStart(alice);
    await options.captureTopOfPage(alice, '07-page-marking');
  });

  await test.step('8. The stored file carries the page marking and a binding that xmlsec1 verifies', async () => {
    await leaveAndWaitForSave([alice, bob], documentId, 1);
    // The save the portal forced when the base label changed may hold the
    // first portion alone, as it stood then: the session's last save holds it
    // SPECIAL FRANCE.
    await expect
      .poll(async () => (await storedDocx(alice, documentId)).portionParts.map((part) => part.label), { timeout: 90_000, intervals: [3_000] })
      .toEqual([SPECIAL_FRANCE_CODE]);
    const stored = await storedDocx(alice, documentId);
    expect(new Set(pageMarkingTexts(stored))).toEqual(new Set([WITH_MORE_RESTRICTIVE_PORTIONS]));
    const bindable = stored.bindableParts;
    expect(await verifyBindingSignature(await storedFile(alice, documentId), demoAuthorityCertificate())).toEqual({ status: 0, manifest: `${bindable.length}/${bindable.length}` });
  });

  await test.step('9. The French officer ends the allied officer\'s clearance, which ends his editing session at once, and the document no longer opens for him', async () => {
    await openDocument(bob, documentId);
    try {
      await saveTerms(alice, BOB, { ...BOB_TERMS, validThrough: yesterday() });
      await options.capture(alice, '09-revocation');
      await expect(editorDisconnection(bob)).toBeVisible();
      await options.capture(bob, '09-session-ended');
      const answer = await bob.goto(`/documents/${documentId}/edit`);
      expect(answer?.status()).toBe(403);
      await expect(bob.getByRole('heading', { name: 'Access denied' })).toBeVisible();
      await options.capture(bob, '09-refused');
    } finally {
      await saveTerms(alice, BOB, BOB_TERMS);
    }
  });

  await test.step('10. She uploads a Word file labelled in Microsoft 365, which gets the matching label', async () => {
    // The form shows the label that the portal reads in the file as soon as
    // she chooses it.
    const file = { name: 'Fictional report labelled in Microsoft 365.docx', mimeType: DOCX_TYPE, buffer: await readFile(LABELLED_WORD_FILE) };
    const form = await fillUploadForm(alice, file, 'carried');
    await expect(form.getByTestId('carried-label')).toHaveText(RELEASABLE_TO_NATO);
    await uploadButton(form).scrollIntoViewIfNeeded();
    await options.capture(alice, '10-upload');
    await uploadButton(form).click();
    await openedDocumentId(alice);
    await expect(alicePanel.getByTestId('base-label-marking')).toHaveText(RELEASABLE_TO_NATO);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(RELEASABLE_TO_NATO);
    await options.capture(alice, '10-uploaded');
  });

  await test.step('11. She protects a paragraph of the report already written, for French eyes only', async () => {
    await selectParagraphs(await pluginFrame(alice), REPORT_TRANSPORT.position, REPORT_TRANSPORT.position);
    await chooseLabel(newPortionForm(alice), SPECIAL_FRANCE);
    await alicePanel.getByRole('button', { name: 'Protect the selection' }).click();
    const confirmation = alicePanel.getByTestId('protection-confirmation');
    await expect(confirmation.getByTestId('protection-preview')).toHaveText(REPORT_TRANSPORT.text);
    await options.capture(alice, '11-paragraph-protection');
    await confirmation.getByRole('button', { name: 'Protect the selection' }).click();
    await expect(alicePanel.getByTestId('portion-text')).toHaveText([REPORT_TRANSPORT.text]);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(`${RELEASABLE_TO_NATO} – ${PHRASES.moreRestrictivePortions}`);
  });

  return { documentId, portionId: firstId, text: changed };
}

// Step 21, back in the text document: the portion raised to SPECIAL FRANCE,
// read outside the editor on the portion page that its placeholder links to
// in the stored file.
async function playPortionPagePart({ alice, bob }: DemoPeople, options: DemoOptions, raised: RaisedPortion): Promise<void> {
  await test.step('21. The placeholder links to the portion page, where the French officer reads the portion and the allied officer is refused', async () => {
    const [link] = (await storedDocx(alice, raised.documentId)).contentControls.flatMap((control) => control.links);
    expect(link?.target).toBe(portionPageAddress(raised));
    await alice.goto(link?.target ?? '');
    await expect(alice.getByTestId('portion-marking')).toHaveText(SPECIAL_FRANCE);
    await expect(alice.getByTestId('portion-text')).toHaveText(raised.text);
    await options.capture(alice, '21-portion-page');
    await bob.goto(link?.target ?? '');
    await expect(bob.getByTestId('portion-notice')).toHaveText('Access denied');
    await options.capture(bob, '21-portion-page-refused');
  });
}

// Step 22: the allied officer, who may open the text document but not read
// its paragraph raised to SPECIAL FRANCE, copies that paragraph's envelope
// from the stored file into a document of his own, under DIFFUSION
// RESTREINTE, a label that the label authority binds to the envelope for
// him, as it binds any label his clearance allows, without seeing the
// envelope. The French officer's panel refuses the portion: its label does
// not give the envelope attributes, on which OpenTDF released her its key.
async function playForgedLabelPart({ alice, bob }: DemoPeople, raised: RaisedPortion): Promise<void> {
  await test.step("22. The allied officer copies the SPECIAL FRANCE paragraph under a lower label that the label authority signs, which the French officer's panel refuses", async () => {
    const part = (await storedDocx(bob, raised.documentId)).portionParts.find((candidate) => candidate.id === raised.portionId);
    if (part === undefined) {
      throw new Error(`The stored text document holds no portion ${raised.portionId}`);
    }
    await expectForgedLabelRefused(alice, await forgedLabelDocument(bob, part.content));
  });
}

// A new DIFFUSION RESTREINTE document of the allied officer's that holds a
// copy of an envelope, as base64 ZTDF, under a DIFFUSION RESTREINTE label that
// the label authority bound to it for him, and the same label in clear; its
// id, once stored.
async function forgedLabelDocument(bob: Page, envelope: string): Promise<string> {
  const documentId = await newRestrictedDocument(bob);
  const frame = await pluginFrame(bob);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', DIFFUSION_RESTREINTE_CODE);
  const forged = await envelopeWithLabelBoundByAuthority(envelope, labelXml, (assertion, signingInput) =>
    labelAuthoritySignature(frame, assertion, signingInput),
  );
  await insertEnvelope(frame, {
    labelCode: DIFFUSION_RESTREINTE_CODE,
    labelXml,
    placeholder: `${DIFFUSION_RESTREINTE} – protected portion`,
    envelope: forged,
  });
  await savedPortion(bob, documentId);
  return documentId;
}

// A new text document of an officer's, under the base label DIFFUSION
// RESTREINTE, which both officers' clearances allow: an officer without it
// sees the document's marking in the list, not its name; its id.
async function newRestrictedDocument(page: Page): Promise<string> {
  const documentId = await openNewDocument(page, TEXT_TEMPLATE);
  await setBaseLabel(page, DIFFUSION_RESTREINTE);
  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  return documentId;
}

// The French officer opens a document with a forged label: her panel shows
// the portion as refused, without its text nor the label.
async function expectForgedLabelRefused(alice: Page, documentId: string): Promise<void> {
  await openDocument(alice, documentId);
  await expect.poll(() => shownPortions(alice)).toEqual([{ marking: REFUSED_LABEL, text: null, notice: MISLABELLED }]);
  await scrollToPortions(alice);
}

// Step 23, back in the text document of the first steps, which holds the
// paragraph raised to SPECIAL FRANCE alone since step 6: the French officer
// exports a sealed copy of it from the document list. The allied officer, whose
// clearance allows the document label, uploads the copy; the paragraph stays in
// its own envelope inside it, which OpenTDF keeps shut to him.
async function playSealedCopyPart({ alice, bob }: DemoPeople, options: DemoOptions, raised: RaisedPortion): Promise<void> {
  await test.step('23. The French officer exports a sealed copy of the text document, which carries its label in clear and signed, and the allied officer uploads it, its SPECIAL FRANCE paragraph still shut to him', async () => {
    const copy = await exportSealedCopy(alice, options, raised.documentId, '23-sealed-copy-export');
    // The document label in the copy's manifest is the one the stored file's
    // own binding holds, and reads as the document label's marking.
    const label = labelOfXml(copy.label);
    expect(label).not.toBeNull();
    expect(label).toEqual((await storedDocx(alice, raised.documentId)).bindings[0]?.label);
    expect(copy.marking.text).toBe(WITH_MORE_RESTRICTIVE_PORTIONS);
    await showSealedCopy(alice, copy);
    await options.capture(alice, '23-sealed-copy-label');

    // The copy goes to the allied officer, who chooses it on the upload form,
    // keeping the label the file carries. His browser opens it at once, with
    // the key that his clearance gets from OpenTDF, and the portal reads the
    // base label of the file inside, which the form shows; at the upload, it
    // receives that file.
    const form = await fillUploadForm(bob, sealedCopyFile(copy.file, copy.documentName), 'carried');
    await expect(form.getByTestId('carried-label')).toHaveText(DIFFUSION_RESTREINTE);
    await options.capture(bob, '23-sealed-copy-upload');
    await uploadButton(form).click();
    const uploadedId = await openedDocumentId(bob);
    await expect.poll(() => shownPortions(bob)).toEqual([{ marking: SPECIAL_FRANCE, text: null, notice: 'Access denied' }]);
    await scrollToPortions(bob);
    await options.capture(bob, '23-sealed-copy-uploaded');
    expect((await storedDocx(bob, uploadedId)).baseLabel).toBe(DIFFUSION_RESTREINTE_CODE);
  });
}

// A sealed copy that the French officer exported, and what its manifest holds
// in clear.
interface ExportedCopy {
  file: Buffer;
  fileName: string;
  // The name of the document it is a copy of.
  documentName: string;
  // Its document label, as the text its manifest holds, in XML or in JSON, and
  // the marking of that label.
  label: string;
  marking: { text: string; color: string | null };
  // The attribute values that OpenTDF decides on.
  attributes: string[];
}

// The French officer exports a sealed copy of a document from the document
// list, which `picture` shows. Anyone who holds the copy reads its document
// label in its manifest, in clear, and the label authority signed that label's
// binding to the copy: the keys that check the signature come from the policy
// service, through the portal's relay as the labelling panel gets them, and
// nothing from the stack's own settings, deploy/.env's certificate included,
// so that the replay runs on a hosted stack too.
async function exportSealedCopy(alice: Page, options: DemoOptions, documentId: string, picture: string): Promise<ExportedCopy> {
  await alice.goto('/');
  const exportLink = alice.locator(`a[href="/documents/${documentId}/export"]`);
  await expect(exportLink).toBeVisible();
  await exportLink.scrollIntoViewIfNeeded();
  const documentName = await alice.locator(documentLink(documentId)).innerText();
  await options.capture(alice, picture);
  const [download] = await Promise.all([alice.waitForEvent('download'), exportLink.click()]);
  // The copy is named after the document, with .tdf appended.
  const fileName = download.suggestedFilename();
  expect(fileName).toBe(`${documentName}.tdf`);
  const file = await readFile(await download.path());

  // One of the keys that the label authority publishes made the binding's
  // signature, over the assertion as the copy holds it.
  const encodedCopy = file.toString('base64');
  expect(await labelBindingByKeys(encodedCopy, await labelAuthorityKeys(alice), DOCUMENT_LABEL_ASSERTION_ID)).toEqual({
    header: { alg: 'ES256' },
    signedWith: true,
    coversAssertion: true,
  });
  const label = await boundLabelText(file);
  const { dataAttributes } = await envelopeManifestOf(encodedCopy);
  return { file, fileName, documentName, label, marking: await markingOfLabel(alice, label), attributes: dataAttributes };
}

// What anyone who holds a sealed copy reads in its manifest, whether or not
// they can open it, on a page of the scenario's own, in the place of the
// portal's: the portal shows nothing of the kind, and none is built for the
// demo. The scenario has checked what it says of the label and of its binding.
async function showSealedCopy(page: Page, copy: ExportedCopy): Promise<void> {
  // Only a colour that the SPIF writes as #RRGGBB goes into the style.
  const color = copy.marking.color !== null && /^#[0-9A-Fa-f]{6}$/.test(copy.marking.color) ? copy.marking.color : '#1f2933';
  const attributes = copy.attributes.map((attribute) => `<li>${escapeHtml(attribute)}</li>`).join('');
  await page.setContent(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(copy.fileName)}</title>
  <style>
    body { font: 16px/1.5 system-ui, sans-serif; margin: 2.5rem 3.5rem; color: #1f2933; }
    h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }
    h2 { font-size: 1.1rem; margin: 1.75rem 0 0.5rem; }
    p { margin: 0 0 0.5rem; }
    .marking { font-size: 1.75rem; font-weight: 700; color: ${color}; }
    pre { background: #f3f4f6; padding: 1rem; margin: 0; font-size: 0.85rem; white-space: pre-wrap; overflow-wrap: anywhere; }
    ul { margin: 0; padding-left: 1.25rem; }
  </style>
</head>
<body>
  <h1>${escapeHtml(copy.fileName)}</h1>
  <p>What anyone who holds this file reads in its manifest, whether or not they can open it.</p>
  <h2>Document label</h2>
  <p class="marking">${escapeHtml(copy.marking.text)}</p>
  <pre>${escapeHtml(copy.label)}</pre>
  <h2>Attribute values that OpenTDF decides on</h2>
  <ul>${attributes}</ul>
  <h2>Binding</h2>
  <p>The label authority signed the binding of this label to the copy: its signature verifies with a key that the policy service publishes.</p>
</body>
</html>`);
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// Step 24, back in the text document of the first steps, which holds the
// paragraph raised to SPECIAL FRANCE alone: the French officer cannot copy it
// out of her panel, which refuses the copy and says why, so she types it into
// the body of the document, where anyone who opens the document reads it. Her
// panel finds the copy at its next reread, warns her of it and offers to
// protect the paragraph that holds it under the label of the portion she
// copied, which she does. The panel also reported the copy to the portal, whose
// journal names the person, the portion and its label, and holds none of the
// text. The step needs the copy guard on, which is the default: with
// COPY_GUARD=false, the panel refuses no copy and looks for none.
async function playCopyInClearPart({ alice }: DemoPeople, options: DemoOptions, raised: RaisedPortion): Promise<void> {
  const panel = pluginPanel(alice);
  const warnings = panel.getByTestId('copy-in-clear');
  await test.step('24. The French officer cannot copy the SPECIAL FRANCE paragraph out of her panel, and her panel warns her of the copy in clear she types into the body, which she protects', async () => {
    await openDocument(alice, raised.documentId);
    const portionText = portionItem(alice, raised.portionId).getByTestId('portion-text');
    await expect(portionText).toHaveText(raised.text);

    // A click on a heading moves the keyboard to the panel and does nothing else.
    await copyContentsOf(alice, portionText, panel.getByRole('heading', { name: 'Protected portions', exact: true }));
    await expect(panel.getByTestId('copy-blocked')).toHaveText(COPY_BLOCKED);
    await options.capture(alice, '24-copy-blocked');

    // The whole paragraph, which holds far more than the forty characters that
    // make a copy.
    await typeCopyInOwnParagraph(alice, raised.text);
    await expect(warnings).toHaveCount(1);
    await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(copyInClear(SPECIAL_FRANCE));
    // Her panel stays down at the portion she tried to copy, while the
    // warning shows at its top.
    await warnings.scrollIntoViewIfNeeded();
    await options.capture(alice, '24-copy-in-clear');

    // Protect gives the paragraph the label of the portion copied, which the
    // confirmation shows with no choice of another.
    await warnings.getByRole('button', { name: 'Protect', exact: true }).click();
    const confirmation = panel.getByTestId('protection-confirmation');
    await expect(confirmation.getByTestId('protection-preview')).toHaveText(raised.text);
    await expect(confirmation.getByTestId('protection-label-marking')).toHaveText(SPECIAL_FRANCE);
    await options.capture(alice, '24-copy-protection');
    await confirmation.getByRole('button', { name: 'Protect the selection' }).click();
    // The protection takes the paragraph's text as the editor gives it, with
    // its break: a text that toHaveText matches ignores the break, which a
    // pattern anchored at the end of the text would not.
    await expect(panel.getByTestId('portion-marking')).toHaveText([SPECIAL_FRANCE, SPECIAL_FRANCE]);
    await expect(panel.getByTestId('portion-text')).toHaveText([raised.text, raised.text]);
    await expect(warnings).toHaveCount(0);

    // The journal's entry is in the label changes, with the person whose panel
    // found the copy, the portion and its label, and the editor's identifier
    // of the paragraph, which names no text. The label and the person's name
    // do not depend on the stack, as the person's identifier does.
    const row = await journalRow(alice, { document: raised.documentId, category: 'label' }, COPY_FOUND);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Label change');
    await expect(row).toContainText(DEMO_ACCOUNTS.alice.name);
    expect(await journalFields(row)).toEqual({ portion: raised.portionId, label: SPECIAL_FRANCE_CODE, paragraph: expect.any(String), user: expect.any(String) });
    await expect(alice.getByRole('table')).not.toContainText(raised.text);
    await options.capture(alice, '24-journal');
  });
}

// Steps 25 to 29, in the space of a mission under the demo policy, whose
// context value both officers' clearances hold (ADR 0022): its document opens
// to its members alone, and a portion in the national context to the
// nationals among them. The stack imports no mission by itself: the French
// officer, an administrator, imports the profile, signed by a mission
// authority and endorsed by an endorsing authority that the stack's demo
// authorities certify. The profile also names the syntax of the labels bound
// in the mission's envelopes and sealed copies (ADR 0028): XML until step 29,
// which leaves JSON in force until the next replay's step 25.
async function playMissionPart({ alice, bob }: DemoPeople, options: DemoOptions): Promise<void> {
  const alicePanel = pluginPanel(alice);
  const joint = options.text('Fictional paragraph: both contingents reach the field headquarters on day 1.');
  const national = options.text('Fictional national paragraph: the French contingent keeps a reserve of its own.');

  await test.step('25. The French officer imports the profile of a mission, which the Missions page shows in force', async () => {
    const version = await importNorthwindMission(alice);
    const inForce = alice.getByRole('region', { name: `Mission ${NORTHWIND_MISSION}` });
    await expect(inForce.getByRole('heading')).toHaveText(`${NORTHWIND_MISSION_NAME} (${NORTHWIND_MISSION}), version ${version}, open`);
    await options.capture(alice, '25-mission-profile');
  });

  const documentId = await test.step("26. She creates and labels a document in the mission's space, where the allied officer finds it", async () => {
    await alice.goto('/');
    await expect(missionSpace(alice, NORTHWIND_MISSION).getByRole('heading', { level: 3 })).toHaveText(NORTHWIND_MISSION_NAME);
    await options.capture(alice, '26-mission-space');
    const id = await openNewDocument(alice, TEXT_TEMPLATE, NORTHWIND_MISSION);
    await setBaseLabel(alice, NORTHWIND_26);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(NORTHWIND_26);
    await options.capture(alice, '26-mission-document');
    await bob.goto('/');
    await expect(missionSpace(bob, NORTHWIND_MISSION).locator(documentLink(id))).toHaveCount(1);
    await options.capture(bob, '26-mission-space-allied');
    return id;
  });

  const [jointId, nationalId] = await test.step('27. He seals a portion that both read, and she one in the national context, which his panel refuses', async () => {
    await openDocument(bob, documentId);
    await insertPortion(bob, { marking: NORTHWIND_26, text: joint });
    const sealedByBob = await portionIdOf(bob, joint);
    await expect(portionItem(alice, sealedByBob).getByTestId('portion-text')).toHaveText(joint);
    await insertPortion(alice, { marking: NATIONAL, text: national });
    const sealedByAlice = await portionIdOf(alice, national);
    await scrollToPortions(alice);
    await options.capture(alice, '27-mission-portions');
    const refused = portionItem(bob, sealedByAlice);
    await expect(refused.getByTestId('portion-marking')).toHaveText(NATIONAL);
    await expect(refused.getByTestId('portion-notice')).toHaveText('Access denied');
    await expect(portionItem(bob, sealedByBob).getByTestId('portion-text')).toHaveText(joint);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(`${NORTHWIND_26} – ${PHRASES.moreRestrictivePortions}`);
    await scrollToPortions(bob);
    await options.capture(bob, '27-national-portion-refused');

    await leaveAndWaitForSave([alice, bob], documentId, [sealedByBob, sealedByAlice]);
    const stored = await storedDocx(alice, documentId);
    expect(stored.baseLabel).toBe(NORTHWIND_26_CODE);
    expect(Object.fromEntries(stored.portionParts.map((part) => [part.id, part.label]))).toEqual({ [sealedByBob]: NORTHWIND_26_CODE, [sealedByAlice]: NATIONAL_CODE });
    return [sealedByBob, sealedByAlice];
  });

  await test.step('28. A person outside the mission sees no space, only a restricted document, whose portions stay shut to them', async () => {
    // Every document of the mission, those that earlier runs left included,
    // is a restricted one to them, which shows only its marking: they have as
    // many as Alice's space has rows. These come last on their page: once
    // they show, the spaces and the links before them would too.
    const inSpace = await missionSpace(alice, NORTHWIND_MISSION).getByRole('row').count();
    const chloe = await options.signInOutsider();
    await expect(outsideMissions(chloe).locator('tr.restricted-document', { hasText: MISSION_CONTEXT.value })).toHaveCount(inSpace);
    await expect(chloe.locator('section.mission-space')).toHaveCount(0);
    await expect(chloe.locator(documentLink(documentId))).toHaveCount(0);
    await options.capture(chloe, '28-outside-mission');
    for (const portionId of [jointId, nationalId]) {
      const answer = await chloe.goto(portionPagePath({ documentId, portionId }));
      expect(answer?.status()).toBe(403);
      await expect(chloe.getByRole('heading', { name: 'Access denied' })).toBeVisible();
      await expect(chloe.getByText(NORTHWIND_26)).toBeVisible();
    }
    await options.capture(chloe, '28-outside-mission-refused');
  });

  await test.step("29. The French officer imports a version of the mission's profile that names JSON, and the sealed copy she exports of its document carries its label in JSON, signed", async () => {
    await importNorthwindMission(alice, { labelSyntax: 'json' });
    const labelSyntax = alice.getByRole('region', { name: `Mission ${NORTHWIND_MISSION}` }).getByRole('row', { name: 'LabelSyntax json' });
    await expect(labelSyntax).toBeVisible();
    await labelSyntax.scrollIntoViewIfNeeded();
    await options.capture(alice, '29-mission-profile');

    const copy = await exportSealedCopy(alice, options, documentId, '29-sealed-copy-export');
    // The label is the one that the stored file's own binding holds, which
    // stays in XML.
    const stored = (await storedDocx(alice, documentId)).bindings[0]?.label ?? null;
    expect(stored).toMatchObject({ policy: 'DEMO-FR', classification: 'DIFFUSION RESTREINTE' });
    const label: unknown = JSON.parse(copy.label);
    expect(label).toMatchObject({
      ocl: { pol: stored?.policy, cls: stored?.classification, catl: stored?.categories.map(({ tagName, values }) => ({ name: tagName, vals: values })) },
    });
    expect(copy.marking.text).toBe(`${NORTHWIND_26} – ${PHRASES.moreRestrictivePortions}`);
    await showSealedCopy(alice, copy);
    await options.capture(alice, '29-sealed-copy-label');
  });
}

// Steps 12 to 20, in a workbook: the text document's steps from the base
// label to the signed binding, with the protection of rows already filled,
// the page marking showing in the print preview.
async function playWorkbookPart({ alice, bob }: DemoPeople, options: DemoOptions): Promise<void> {
  const alicePanel = pluginPanel(alice);
  const aliceItem = (id: string) => portionItem(alice, id);
  const bobItem = (id: string) => portionItem(bob, id);
  const first = options.text('Fictional stock: 1,200 rations reach the forward depot on day 1.');
  const second = options.text('Fictional convoy: the fuel trucks leave the rear base on day 2.');

  const documentId = await test.step('12. The French officer gives a new workbook its base label', async () => {
    const id = await openNewDocument(alice, WORKBOOK_TEMPLATE);
    await dismissEditorTip(alice, 15_000);
    await setBaseLabel(alice, DIFFUSION_RESTREINTE);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
    // The page's screen marking, above and below the editor.
    await expect(alice.getByTestId('screen-marking')).toHaveText([DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE]);
    await options.capture(alice, '12-workbook-base-label');
    return id;
  });

  const [firstId, secondId] = await test.step('13. She inserts two protected portions into cells', async () => {
    await insertWorkbookPortion(alice, { marking: DIFFUSION_RESTREINTE, text: first }, FIRST_CELLS);
    await insertWorkbookPortion(alice, { marking: DIFFUSION_RESTREINTE, text: second }, SECOND_CELLS);
    const ids = [await portionIdOf(alice, first), await portionIdOf(alice, second)] as const;
    await expect(aliceItem(ids[0]).getByTestId('portion-text')).toHaveText(first);
    await expect(aliceItem(ids[1]).getByTestId('portion-text')).toHaveText(second);
    // Away from the placeholders, which the bubble would cover.
    await selectCells(alice, 'B12');
    await scrollToPortions(alice);
    await options.capture(alice, '13-workbook-portions');
    return ids;
  });

  await test.step('14. The allied officer co-edits the workbook, and reads a portion over its placeholder', async () => {
    await openDocument(bob, documentId);
    await dismissEditorTip(bob, 15_000);
    await expect(bobItem(firstId).getByTestId('portion-text')).toHaveText(first);
    await expect(bobItem(secondId).getByTestId('portion-text')).toHaveText(second);
    for (const cell of ['F4', 'F7']) {
      await expect.poll(() => cellValue(bob, cell)).toBe(`${DIFFUSION_RESTREINTE} – protected portion`);
    }
    await selectCells(bob, FIRST_CELLS);
    await expect(bubble(bob).getByTestId('bubble-text')).toHaveText(first);
    await scrollToPortions(bob);
    await options.capture(bob, '14-workbook-co-editing');
  });

  await test.step('15. The French officer changes the first portion, which the allied officer sees', async () => {
    await aliceItem(firstId).getByRole('button', { name: 'Change', exact: true }).click();
    const textbox = aliceItem(firstId).getByRole('textbox', { name: 'Portion text' });
    await expect(textbox).toHaveValue(first);
    await expect(bobItem(firstId).getByTestId('portion-status')).toHaveText('Being changed by Alice Martin.');
    await scrollToPortions(bob);
    const changed = options.text('Fictional stock, changed: 1,500 rations reach the forward depot on day 1.');
    await textbox.fill(changed);
    await options.capture(bob, '15-workbook-being-changed');
    await aliceItem(firstId).getByRole('button', { name: 'Save the change' }).click();
    await expect(bobItem(firstId).getByTestId('portion-text')).toHaveText(changed);
    await expect(bobItem(firstId).getByTestId('portion-status')).toHaveCount(0);
  });

  await test.step('16. She raises it to SPECIAL FRANCE, which shuts the allied officer out', async () => {
    await aliceItem(firstId).getByRole('button', { name: 'Change', exact: true }).click();
    await expect(aliceItem(firstId).getByRole('textbox', { name: 'Portion text' })).toBeVisible();
    await chooseLabel(aliceItem(firstId), SPECIAL_FRANCE);
    await aliceItem(firstId).getByRole('button', { name: 'Save the change' }).click();
    await expect(bobItem(firstId).getByTestId('portion-marking')).toHaveText(SPECIAL_FRANCE);
    await expect(bobItem(firstId).getByTestId('portion-notice')).toHaveText('Access denied');
    await expect.poll(() => cellValue(bob, 'F4')).toBe(`${SPECIAL_FRANCE} – protected portion`);
    // The bubble he read the portion in closes.
    await expect(bubble(bob).owner()).toHaveCount(0);
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(WITH_MORE_RESTRICTIVE_PORTIONS);
    await expect(bob.getByTestId('screen-marking')).toHaveText([WITH_MORE_RESTRICTIVE_PORTIONS, WITH_MORE_RESTRICTIVE_PORTIONS]);
    await scrollToPortions(bob);
    await options.capture(bob, '16-workbook-access-denied');
  });

  await test.step('17. She deletes the second portion, whose cells empty', async () => {
    await aliceItem(secondId).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(aliceItem(secondId).getByTestId('deletion-confirmation')).toBeVisible();
    await options.capture(alice, '17-workbook-deletion');
    await alicePanel.getByRole('button', { name: 'Delete the portion' }).click();
    await expect(aliceItem(secondId)).toHaveCount(0);
    await expect(bobItem(secondId)).toHaveCount(0);
    await expect.poll(() => cellValue(bob, 'F7')).toBe('');
    await expect(alicePanel.getByTestId('document-label-marking')).toHaveText(WITH_MORE_RESTRICTIVE_PORTIONS);
  });

  const rowsId = await test.step('18. She protects two rows already filled for French eyes only, which the allied officer can no longer read', async () => {
    const confirmation = await openProtectionConfirmation(alice, SPECIAL_FRANCE, SUPPLY_ROWS.reference);
    await expect(confirmation.getByTestId('protection-preview')).toHaveText(SUPPLY_ROWS.text);
    await options.capture(alice, '18-workbook-protection');
    await confirmation.getByRole('button', { name: 'Protect the selection' }).click();
    const id = await portionIdOf(alice, 'Logistics group');
    await expect(aliceItem(id).getByTestId('portion-text')).toHaveText(SUPPLY_ROWS.text);
    await expect(bobItem(id).getByTestId('portion-notice')).toHaveText('Access denied');
    await expect.poll(() => cellValue(bob, 'A7')).toBe(`${SPECIAL_FRANCE} – protected portion`);
    // Away from the placeholder, whose bubble would stay over the print preview.
    await selectCells(alice, 'B12');
    return id;
  });

  await test.step('19. The page marking shows in the print preview', async () => {
    const header = `&LExercise NORTHWIND 26 - fictional${WITH_MORE_RESTRICTIVE_PORTIONS_CENTRE}`;
    const footer = `${WITH_MORE_RESTRICTIVE_PORTIONS_CENTRE}&RFictional workbook`;
    await expect
      .poll(() => editorHeadersAndFooters(alice))
      .toEqual([{ oddHeader: header, oddFooter: footer, evenHeader: header, evenFooter: footer, firstHeader: header, firstFooter: footer }]);
    await openPrintPreview(alice);
    await options.capture(alice, '19-workbook-print-preview');
    await closePrintPreview(alice);
  });

  await test.step('20. The stored workbook carries the page marking and a binding that xmlsec1 verifies', async () => {
    // The base label's save, made as the portions went in, held two portions too.
    await leaveAndWaitForSave([alice, bob], documentId, [firstId, rowsId]);
    const file = await storedFile(alice, documentId);
    const stored = await inspectXlsx(file);
    expect(everySheetShows(stored, WITH_MORE_RESTRICTIVE_PORTIONS_CENTRE)).toBe(true);
    expect(stored.allText).not.toContain('Logistics group');
    const bindable = stored.bindableParts;
    expect(await verifyBindingSignature(file, demoAuthorityCertificate())).toEqual({ status: 0, manifest: `${bindable.length}/${bindable.length}` });
  });
}

// A portion's entry in a person's panel.
function portionItem(page: Page, id: string): Locator {
  return pluginPanel(page).locator(`[data-portion-id="${id}"]`);
}

// The id of the portion whose text a person's panel shows.
async function portionIdOf(page: Page, text: string): Promise<string> {
  const id = await pluginPanel(page).locator('[data-portion-id]').filter({ hasText: text }).first().getAttribute('data-portion-id');
  if (id === null) {
    throw new Error(`No portion of the panel holds ${text}`);
  }
  return id;
}

// The demo SPIF's phrases in a marking language that it gives them in,
// whatever its case, as the policy service matches it.
function markingPhrases(language: string): (typeof MARKING_PHRASES)[keyof typeof MARKING_PHRASES] {
  const tag = language.toLowerCase();
  if (tag !== 'fr' && tag !== 'en') {
    throw new Error(`The demo SPIF gives its markings in fr and en, not in ${language}: set MARKING_LANGUAGE to the stack's`);
  }
  return MARKING_PHRASES[tag];
}
