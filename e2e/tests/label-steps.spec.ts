import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { documentLogEntries } from './support/deployment.ts';
import { openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { baseLabelButton, baseLabelForm, categoryChoice, chooseLabel, newPortionForm, setBaseLabel } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { savedPortion } from './support/portions.ts';

// A label is chosen step by step in the panel (ADR 0023): the policy service
// answers each choice with what may still be chosen. The rules here are those
// of the demo policy: SPÉCIAL FRANCE and the releases to nations need
// DIFFUSION RESTREINTE, and exclude each other.
const NON_PROTEGE = 'NON PROTÉGÉ';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const RELEASED_TO_NATO = 'DIFFUSION RESTREINTE – DIFFUSION OTAN';
// The demo SPIF's codes for the labels the tests read back.
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';
const RELEASED_TO_NATO_CODE = 'DEMO-FR:2/2.1';
const RELEASED_TO_NATO_AND_DEU_CODE = 'DEMO-FR:2/2.1+4';

test("a portion's label is built step by step, and what the policy forbids beside each choice shows greyed with its rule", async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  const form = newPortionForm(page);
  const classification = form.getByLabel('Classification');
  const resultingLabel = form.getByTestId('resulting-label');
  const rules = form.getByTestId('label-rule');
  const insert = panel.getByRole('button', { name: 'Insert protected portion' });
  await panel.getByRole('textbox', { name: 'Portion text' }).fill(markedText('Fictional paragraph whose label is built step by step'));

  // Nothing is chosen in advance, and nothing is inserted without a label.
  await expect(resultingLabel).toHaveText('No label yet');
  await expect(insert).toBeDisabled();

  await classification.selectOption({ label: NON_PROTEGE });
  await expect(resultingLabel).toHaveText(NON_PROTEGE);
  // A rule names six values at most.
  await expect(rules).toHaveText(['Not allowed at NON PROTÉGÉ: SPÉCIAL FRANCE.', 'Not allowed at NON PROTÉGÉ: OTAN, FRA, GBR, DEU, ITA, ESP and 5 more.']);
  await expect(categoryChoice(form, 'SPÉCIAL FRANCE')).toBeDisabled();
  await expect(categoryChoice(form, 'SPÉCIAL FRANCE')).toHaveAccessibleDescription('Not allowed at NON PROTÉGÉ: SPÉCIAL FRANCE.');

  await classification.selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(resultingLabel).toHaveText(DIFFUSION_RESTREINTE);
  await expect(rules).toHaveCount(0);
  await categoryChoice(form, 'SPÉCIAL FRANCE').check();
  await expect(resultingLabel).toHaveText(SPECIAL_FRANCE);
  await expect(rules).toHaveText('Not allowed with SPÉCIAL FRANCE: OTAN, FRA, GBR, DEU, ITA, ESP and 5 more.');
  await expect(categoryChoice(form, 'OTAN')).toBeDisabled();

  // Another classification leaves out what it forbids, and says so.
  await classification.selectOption({ label: NON_PROTEGE });
  await expect(form.getByTestId('choices-left-out')).toHaveText('No longer possible, so left out: SPÉCIAL FRANCE.');
  await expect(resultingLabel).toHaveText(NON_PROTEGE);

  // Alice's clearance does not hold Germany, which may go beside one of the
  // two it holds.
  await classification.selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(form.getByTestId('choices-left-out')).toHaveCount(0);
  await categoryChoice(form, 'DEU').check();
  await expect(form.getByTestId('label-missing')).toHaveText('Your clearance allows this label only with: OTAN or FRA.');
  await expect(resultingLabel).toHaveText('No label yet');
  await expect(insert).toBeDisabled();
  await categoryChoice(form, 'OTAN').check();
  await expect(form.getByTestId('label-missing')).toHaveCount(0);
  await expect(resultingLabel).toHaveText('DIFFUSION RESTREINTE – DIFFUSION OTAN, DEU');

  await insert.click();
  await expect(panel.getByTestId('portion-marking')).toHaveText('DIFFUSION RESTREINTE – DIFFUSION OTAN, DEU');
  expect((await savedPortion(page, documentId)).labelCode).toBe(RELEASED_TO_NATO_AND_DEU_CODE);
});

test('a base label is built on demand, and only written when its author saves it', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  const form = baseLabelForm(page);
  const baseLabel = panel.getByTestId('base-label-marking');
  await expect(baseLabel).toHaveText(NON_PROTEGE);
  await expect(form).toHaveCount(0);

  await baseLabelButton(page).click();
  await expect(form.getByTestId('resulting-label')).toHaveText(NON_PROTEGE);
  await chooseLabel(form, SPECIAL_FRANCE);
  await expect(panel.getByTestId('document-label-marking')).toHaveText(NON_PROTEGE);
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toHaveCount(0);
  await expect(baseLabel).toHaveText(NON_PROTEGE);

  // The classification, then the category: one label written, in one entry of
  // the journal.
  await setBaseLabel(page, SPECIAL_FRANCE);
  await expect(panel.getByTestId('document-label-marking')).toHaveText(SPECIAL_FRANCE);
  await expect
    .poll(() => documentLogEntries(since, 'Base label changed in the panel', documentId))
    .toEqual([expect.objectContaining({ user: 'alice', before: null, after: SPECIAL_FRANCE_CODE, lowering: false })]);

  // The form starts from the label in force, which there is no point in
  // saving again.
  await baseLabelButton(page).click();
  await expect(form.getByTestId('resulting-label')).toHaveText(SPECIAL_FRANCE);
  await expect(categoryChoice(form, 'SPÉCIAL FRANCE')).toBeChecked();
  await expect(form.getByRole('button', { name: 'Save the base label' })).toBeDisabled();
});

test('a base label that a co-author changes meanwhile is not written over: the choice starts again from the new one', async ({ page, browser }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await openDocument(bob, documentId);
  const form = baseLabelForm(bob);
  await baseLabelButton(bob).click();
  await chooseLabel(form, DIFFUSION_RESTREINTE);

  await setBaseLabel(page, RELEASED_TO_NATO);

  await expect(form.getByTestId('base-label-failure')).toHaveText('The base label has just been changed: choose again, from the new one.');
  await expect(form.getByTestId('resulting-label')).toHaveText(RELEASED_TO_NATO);
  await expect(form.getByTestId('raising-only')).toBeVisible();
  await expect(categoryChoice(form, 'OTAN')).toBeDisabled();
  await expect(pluginPanel(bob).getByTestId('base-label-marking')).toHaveText(RELEASED_TO_NATO);
  await expect
    .poll(() => documentLogEntries(since, 'Base label changed in the panel', documentId))
    .toEqual([expect.objectContaining({ user: 'alice', after: RELEASED_TO_NATO_CODE })]);
  await bob.context().close();
});
