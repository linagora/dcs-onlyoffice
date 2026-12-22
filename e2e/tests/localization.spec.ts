import { copyContentsOf } from './support/clipboard.ts';
import { moveCursorToStart, openNewDocument, waitForEditorReady } from './support/documents.ts';
import { parsedTag } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { chooseLabel, newPortionForm } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, placeholderLinks } from './support/portions.ts';
import { selectCells, SUPPLY_ROWS, typeIntoCell } from './support/workbooks.ts';

const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
// The words of the portion that the test retypes into the body, to raise the
// warning of a copy in clear: without the marker that ends the portion's
// text, which no text of the body may carry, and with more than the forty
// characters that make a copy.
const PORTION_WORDS = 'Fictional French portion that a reader could retype into the body';

// French captions are longer: at the default width, the toolbar drops the
// captions of its last buttons, the panel's among them.
test.use({ viewport: { width: 1920, height: 1080 } });

test('with the editor in French, the panel, the Insert tab button and new portions are in French', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  // The suite runs with the portal's default language, English; the address
  // reopens the document in French for this session only.
  await page.goto(`/documents/${documentId}/edit?lang=fr`);
  await waitForEditorReady(page);
  const panel = pluginPanel(page);
  const editor = page.frameLocator('iframe[name="frameEditor"]');

  await expect(panel.getByRole('heading')).toHaveText(['Étiquette du document', 'Nouvelle portion protégée', 'Portions protégées']);
  await expect(panel.getByText('Étiquette de base', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Modifier l’étiquette de base' })).toBeVisible();
  await expect(panel.getByText('Aucune portion protégée pour l’instant.')).toBeVisible();

  await editor.getByText('Insertion', { exact: true }).first().click();
  // The toolbar breaks the caption over two lines.
  await editor.getByRole('button', { name: /^Portion\s*protégée$/ }).click();
  await expect(panel.getByTestId('insertion-requested')).toHaveText(
    'Choisissez une étiquette et saisissez le texte. La portion sera insérée après le paragraphe où se trouve le curseur.',
  );

  const form = newPortionForm(page);
  await expect(form.getByTestId('resulting-label')).toHaveText('Pas encore d’étiquette');
  await chooseLabel(form, SPECIAL_FRANCE);
  await expect(form.getByTestId('label-rule')).toHaveText('Impossible avec SPÉCIAL FRANCE : OTAN, FRA, GBR, DEU, ITA, ESP et 5 autres.');
  await panel.getByRole('textbox', { name: 'Texte de la portion' }).fill(markedText(PORTION_WORDS));
  await panel.getByRole('button', { name: 'Insérer la portion protégée' }).click();
  await expect(panel.getByTestId('portion-item')).toHaveCount(1);

  // The panel refuses to copy the portion's text, and says why in French.
  await copyContentsOf(page, panel.getByTestId('portion-text'), panel.getByRole('heading', { name: 'Portions protégées', exact: true }));
  await expect(panel.getByTestId('copy-blocked')).toHaveText('La copie est bloquée : une copie garderait le texte de cette portion en clair.');

  const docx = await forceSavedDocx(page, documentId, (saved) => saved.contentControls.length === 1);
  const placeholder = `${SPECIAL_FRANCE} – portion protégée`;
  const portionId = docx.portionParts[0]?.id ?? '';
  expect(docx.contentControls.map((control) => ({ ...control, tag: parsedTag(control.tag) }))).toEqual([
    {
      alias: 'Portion protégée',
      tag: expect.objectContaining({ id: portionId }),
      lock: 'sdtContentLocked',
      text: placeholder,
      links: placeholderLinks({ documentId, portionId }, placeholder),
    },
  ]);

  // The words of the portion typed into the body are a copy in clear, which
  // the panel says in French.
  await moveCursorToStart(page);
  await page.keyboard.type(PORTION_WORDS);
  await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(
    `Un paragraphe du document contient en clair du texte d’une portion ${SPECIAL_FRANCE}, que peut lire toute personne qui ouvre le document.`,
  );
  await expect(panel.getByTestId('copy-in-clear').getByRole('button', { name: 'Afficher' })).toBeVisible();
  // It offers to protect the paragraph that holds the copy, too.
  await expect(panel.getByTestId('copy-in-clear').getByRole('button', { name: 'Protéger', exact: true })).toBeVisible();
});

test('with the spreadsheet editor in French, the panel offers and explains the protection of the selection in French', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind-logistics.xlsx');
  await page.goto(`/documents/${documentId}/edit?lang=fr`);
  await waitForEditorReady(page);
  const panel = pluginPanel(page);
  const protect = panel.getByRole('button', { name: 'Protéger la sélection' });

  await selectCells(page, SUPPLY_ROWS.reference);
  await protect.click();
  const confirmation = panel.getByTestId('protection-confirmation');
  await expect(confirmation.getByTestId('protection-warning')).toHaveText(
    'Le contenu sélectionné est déjà passé en clair par l’éditeur : il n’est protégé qu’à partir de maintenant, et les copies faites avant, comme les fichiers de travail de l’éditeur pour cette session, le gardent.',
  );
  await expect(confirmation.getByText('Choisissez une étiquette ci-dessus pour le protéger.')).toBeVisible();
  await confirmation.getByRole('button', { name: 'Annuler' }).click();

  await selectCells(page, 'H20');
  await protect.click();
  await expect(panel.getByTestId('protection-failure')).toHaveText(
    'Les cellules sélectionnées sont vides : saisissez le texte de la portion et insérez-la.',
  );
});

test('with the spreadsheet editor in French, the warning of a copy in clear in the cells of a row is in French', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind-logistics.xlsx');
  await page.goto(`/documents/${documentId}/edit?lang=fr`);
  await waitForEditorReady(page);
  const panel = pluginPanel(page);

  await chooseLabel(newPortionForm(page), SPECIAL_FRANCE);
  await panel.getByRole('textbox', { name: 'Texte de la portion' }).fill(markedText(PORTION_WORDS));
  await selectCells(page, 'F4:G4');
  await panel.getByRole('button', { name: 'Insérer la portion protégée' }).click();
  await expect(panel.getByTestId('portion-item')).toHaveCount(1);

  // The words of the portion typed into two cells of a row, neither of which
  // holds the forty characters of a copy, are a copy in clear, which the panel
  // says in French.
  await typeIntoCell(page, 'F12', PORTION_WORDS.slice(0, 38));
  await typeIntoCell(page, 'G12', PORTION_WORDS.slice(39));
  await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(
    `Une ligne d’une feuille contient en clair du texte d’une portion ${SPECIAL_FRANCE}, que peut lire toute personne qui ouvre le document.`,
  );
  await expect(panel.getByTestId('copy-in-clear').getByRole('button', { name: 'Afficher' })).toBeVisible();
  await expect(panel.getByTestId('copy-in-clear').getByRole('button', { name: 'Protéger', exact: true })).toBeVisible();
});
