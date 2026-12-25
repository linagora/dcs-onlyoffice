import type { Page } from '@playwright/test';
import { boundLabelCertificate } from './support/deployment.ts';
import { exportedCopy, openDocument, openedDocumentId, openNewDocument } from './support/documents.ts';
import { type DocxInspection, labelOfXml, type PortionPart } from './support/docx.ts';
import { DOCUMENT_LABEL_ASSERTION_ID, type EnvelopeAssertion, envelopeManifestOf, labelBindingOf } from './support/envelopes.ts';
import { expect, test } from './support/fixtures.ts';
import { setBaseLabel } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { importNorthwindMission, NORTHWIND_MISSION, type ProfileTerms } from './support/mission-profiles.ts';
import { insertEnvelope, pluginFrame } from './support/plugin.ts';
import { forceSavedDocx, insertPortion, portionPagePath, shownPortions } from './support/portions.ts';
import { refusalOnChoice, sealedCopyFile, upload } from './support/uploads.ts';

// The syntax of the labels bound in the envelopes and the sealed copies of a
// mission's documents: the one that the mission's profile in force names (ADR
// 0028). A change of profile leaves what was sealed before it as it is, and
// readers open both syntaxes.

const MISSION = 'DIFFUSION RESTREINTE – NORTHWIND 26';
const NATIONAL = 'DIFFUSION RESTREINTE – NATIONAL';
// The demo SPIF's codes of those labels.
const CODES = { mission: 'DEMO-FR:2/4.2', national: 'DEMO-FR:2/4.1' } as const;
const REPORT_NAME = 'Fictional mission report.docx';
const SIGNED_BY_THE_LABEL_AUTHORITY = { header: { alg: 'ES256' }, signedWith: true, coversAssertion: true };

// Imports a version of the mission's profile in a page of its own, so that
// the editor stays open.
async function importBesideEditor(page: Page, terms: ProfileTerms): Promise<void> {
  const missions = await page.context().newPage();
  await importNorthwindMission(missions, terms);
  await missions.close();
}

// Goes through steps while the mission's profile names JSON, then imports a
// version that names XML again, even when a step fails: what runs next on the
// stack expects it.
async function whileLabelsAreInJson<Result>(page: Page, steps: () => Promise<Result>): Promise<Result> {
  await importBesideEditor(page, { labelSyntax: 'json' });
  try {
    return await steps();
  } finally {
    await importBesideEditor(page, { labelSyntax: 'xml' });
  }
}

function portionLabelled(docx: DocxInspection, code: string): PortionPart {
  const part = docx.portionParts.find((candidate) => candidate.label === code);
  if (part === undefined) {
    throw new Error(`The saved document holds no portion labelled ${code}`);
  }
  return part;
}

// The assertion that binds the label of an envelope or a sealed copy, as
// base64 ZTDF; null when it has none.
async function labelAssertion(envelope: string): Promise<EnvelopeAssertion | null> {
  return (await envelopeManifestOf(envelope)).assertions[0] ?? null;
}

// The originator and the dates of a label in XML, as the members of
// ADatP-4774.7 give them.
interface OriginatorAndDates {
  dcr: string | null;
  drv: string | null;
  orig: { type: 'rfc822'; id: string | null };
}

function originatorAndDatesOf(labelXml: string): OriginatorAndDates {
  const read = (pattern: RegExp): string | null => pattern.exec(labelXml)?.[1] ?? null;
  return {
    dcr: read(/CreationDateTime>([^<]+)</),
    drv: read(/ReviewDateTime="([^"]+)"/),
    orig: { type: 'rfc822', id: read(/OriginatorID[^>]*IDType="rfc822Name"[^>]*>([^<]+)</) },
  };
}

test('a portion sealed in a mission whose profile names JSON opens beside one sealed in XML before, and still does once the profile names XML again', async ({ page }) => {
  await importNorthwindMission(page);
  const documentId = await openNewDocument(page, 'exercise-northwind.docx', NORTHWIND_MISSION);
  await setBaseLabel(page, MISSION);
  const before = markedText('Fictional paragraph sealed before the change of syntax');
  const after = markedText('Fictional paragraph sealed after the change of syntax');
  const opened = [
    { marking: NATIONAL, text: after, notice: null },
    { marking: MISSION, text: before, notice: null },
  ];
  await insertPortion(page, { marking: MISSION, text: before });

  const portionPage = await whileLabelsAreInJson(page, async () => {
    await insertPortion(page, { marking: NATIONAL, text: after });
    const docx = await forceSavedDocx(page, documentId, (saved) => saved.baseLabel === CODES.mission && saved.portionParts.length === 2);

    // The portion sealed before the change keeps its label in XML; the next
    // one binds its label in JSON, signed too.
    const inXml = portionLabelled(docx, CODES.mission);
    const inJson = portionLabelled(docx, CODES.national);
    expect(await labelAssertion(inXml.content)).toMatchObject({ id: 'portion-label', statementFormat: 'xml-structured' });
    const bound = await labelAssertion(inJson.content);
    expect(bound).toMatchObject({ id: 'portion-label', statementFormat: 'json-structured' });
    expect(await labelBindingOf(inJson.content, boundLabelCertificate())).toEqual(SIGNED_BY_THE_LABEL_AUTHORITY);
    // The label in clear beside it stays in XML, with the same originator and
    // the same dates.
    expect(labelOfXml(inJson.labelXml)).toMatchObject({ policy: 'DEMO-FR', classification: 'DIFFUSION RESTREINTE' });
    const label: unknown = JSON.parse(bound?.statementValue ?? 'null');
    expect(label).toMatchObject({
      ocl: { pol: 'DEMO-FR', cls: 'DIFFUSION RESTREINTE', catl: [{ name: 'Context', type: 'P', vals: ['NATIONAL'] }], ...originatorAndDatesOf(inJson.labelXml) },
    });

    // A panel opened afresh, the portion page and the sealed copy.
    await expect.poll(() => shownPortions(page)).toEqual(opened);
    await openDocument(page, documentId);
    await expect.poll(() => shownPortions(page)).toEqual(opened);
    const copy = (await exportedCopy(page, documentId)).toString('base64');
    expect(await labelAssertion(copy)).toMatchObject({ id: DOCUMENT_LABEL_ASSERTION_ID, statementFormat: 'json-structured' });
    expect(await labelBindingOf(copy, boundLabelCertificate(), DOCUMENT_LABEL_ASSERTION_ID)).toEqual(SIGNED_BY_THE_LABEL_AUTHORITY);
    const path = portionPagePath({ documentId, portionId: inJson.id ?? '' });
    await page.goto(path);
    await expect(page.getByTestId('portion-text')).toHaveText(after);
    return path;
  });

  await openDocument(page, documentId);
  await expect.poll(() => shownPortions(page)).toEqual(opened);
  await page.goto(portionPage);
  await expect(page.getByTestId('portion-text')).toHaveText(after);
});

test('a sealed copy opens in the mission whichever syntax its profile names since, and labels in JSON are read outside any mission', async ({ page }) => {
  await importNorthwindMission(page);
  const documentId = await openNewDocument(page, 'exercise-northwind.docx', NORTHWIND_MISSION);
  await setBaseLabel(page, MISSION);
  const first = markedText('Fictional paragraph of a copy labelled in XML');
  const second = markedText('Fictional paragraph of a copy labelled in JSON');
  await insertPortion(page, { marking: MISSION, text: first });
  await forceSavedDocx(page, documentId, (saved) => saved.baseLabel === CODES.mission && saved.portionParts.length === 1);
  const labelledInXml = await exportedCopy(page, documentId);
  expect(await labelAssertion(labelledInXml.toString('base64'))).toMatchObject({ statementFormat: 'xml-structured' });

  const { labelledInJson, sealedInJson } = await whileLabelsAreInJson(page, async () => {
    expect(await upload(page, sealedCopyFile(labelledInXml, REPORT_NAME), 'carried', NORTHWIND_MISSION)).toBe(303);
    const uploadedId = await openedDocumentId(page);
    await expect.poll(() => shownPortions(page)).toEqual([{ marking: MISSION, text: first, notice: null }]);
    await insertPortion(page, { marking: NATIONAL, text: second });
    const docx = await forceSavedDocx(page, uploadedId, (saved) => saved.portionParts.length === 2);
    return { labelledInJson: await exportedCopy(page, uploadedId), sealedInJson: portionLabelled(docx, CODES.national) };
  });
  expect(await labelAssertion(labelledInJson.toString('base64'))).toMatchObject({ statementFormat: 'json-structured' });
  expect(await labelAssertion(sealedInJson.content)).toMatchObject({ statementFormat: 'json-structured' });

  expect(await upload(page, sealedCopyFile(labelledInJson, REPORT_NAME), 'carried', NORTHWIND_MISSION)).toBe(303);
  await openedDocumentId(page);
  await expect.poll(() => shownPortions(page)).toEqual([
    { marking: NATIONAL, text: second, notice: null },
    { marking: MISSION, text: first, notice: null },
  ]);

  // Outside any mission, the browser opens the copy too: what is refused is
  // the file inside, for its base label, which is a mission's.
  expect(await refusalOnChoice(page, sealedCopyFile(labelledInJson, REPORT_NAME))).toContain(
    "The base label holds NORTHWIND 26 of Context, which only a document of a mission's space holds.",
  );

  // A document outside any mission may hold the portion, whose label is not
  // the mission's.
  await openNewDocument(page, 'exercise-northwind.docx');
  await insertEnvelope(await pluginFrame(page), {
    labelCode: CODES.national,
    labelXml: sealedInJson.labelXml,
    placeholder: `${NATIONAL} – protected portion`,
    envelope: sealedInJson.content,
  });
  await expect.poll(() => shownPortions(page)).toEqual([{ marking: NATIONAL, text: second, notice: null }]);
});
