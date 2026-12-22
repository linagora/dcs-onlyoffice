import { expect, type Locator, type Page } from '@playwright/test';
import { pluginPanel } from './plugin.ts';

// What the demo policy's markings put before the nations of a release, in
// French and in English. The panel names the nations without it.
const RELEASE_PREFIXES = ['DIFFUSION ', 'RELEASABLE TO '];

// What the panel shows of the label being chosen until the policy service has
// answered the last choice.
const UNANSWERED = '…';

// The panel's form for a new portion.
export function newPortionForm(page: Page): Locator {
  return pluginPanel(page).locator('section[aria-labelledby="new-portion-title"]');
}

// The button that opens the panel's form for a new base label, which only an
// author has.
export function baseLabelButton(page: Page): Locator {
  return pluginPanel(page).getByRole('button', { name: 'Change the base label' });
}

export function baseLabelForm(page: Page): Locator {
  return pluginPanel(page).getByTestId('base-label-form');
}

// The category of a tag set, by its words: a box, or a round button where its
// tag set takes one value only.
export function categoryChoice(form: Locator, name: string): Locator {
  return form.getByRole('checkbox', { name, exact: true }).or(form.getByRole('radio', { name, exact: true }));
}

// Builds the label of a marking step by step in one of the panel's forms,
// from whatever the form shows: it keeps its author's last choices.
export async function chooseLabel(form: Locator, marking: string): Promise<void> {
  const { classification, categories } = partsOf(marking);
  const resultingLabel = form.getByTestId('resulting-label');
  const answered = async (): Promise<void> => {
    await expect(resultingLabel).not.toHaveText(UNANSWERED);
  };

  // Leaving a category out may free another, which the label had to hold
  // beside it: what is checked is read again after each one.
  const unwanted = async (): Promise<string | undefined> => (await checkedCategories(form)).find((name) => !categories.includes(name));

  await form.getByLabel('Classification').selectOption({ label: classification });
  await answered();
  for (let name = await unwanted(); name !== undefined; name = await unwanted()) {
    await form.getByRole('checkbox', { name, exact: true }).uncheck();
    await answered();
  }
  for (const name of categories) {
    await categoryChoice(form, name).check();
    await answered();
  }
  await expect(resultingLabel).toHaveText(marking);
}

// Gives the open document a base label, built step by step, and waits until
// the panel has written it.
export async function setBaseLabel(page: Page, marking: string): Promise<void> {
  const form = baseLabelForm(page);
  await baseLabelButton(page).click();
  await chooseLabel(form, marking);
  await form.getByRole('button', { name: 'Save the base label' }).click();
  await expect(form).toBeHidden();
  await expect(pluginPanel(page).getByTestId('base-label-marking')).toHaveText(marking);
}

// What the classification menu of a form offers, with those the policy
// refuses.
export async function offeredClassifications(form: Locator): Promise<string[]> {
  return form.getByLabel('Classification').locator('option').allTextContents();
}

// The words of a form's categories, those the policy refuses beside the
// choices made included.
export async function offeredCategories(form: Locator): Promise<string[]> {
  return form.getByRole('checkbox').or(form.getByRole('radio')).evaluateAll(namesOfBoxes);
}

// Those chosen that their author may leave out.
async function checkedCategories(form: Locator): Promise<string[]> {
  return form.getByRole('checkbox', { checked: true, disabled: false }).evaluateAll(namesOfBoxes);
}

// Runs in the panel's page.
function namesOfBoxes(boxes: Element[]): string[] {
  return boxes.map((box) => box.closest('label')?.textContent ?? '');
}

// What a marking of the demo policy says of its label, in the panel's words.
function partsOf(marking: string): { classification: string; categories: string[] } {
  const [classification = '', ...phrases] = marking.split(' – ');
  return {
    classification,
    categories: phrases.flatMap((phrase) => {
      const prefix = RELEASE_PREFIXES.find((candidate) => phrase.startsWith(candidate));
      return prefix === undefined ? [phrase] : phrase.slice(prefix.length).split(', ');
    }),
  };
}
