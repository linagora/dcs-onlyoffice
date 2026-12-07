import { openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { markedText } from './support/marker.ts';
import { breakEditorCommands, pluginFrame, pluginInfoIdentity, pluginPanel, pluginPanelCloseBox, restoreEditorCommands } from './support/plugin.ts';
import { insertPortion } from './support/portions.ts';

const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';

test('the labelling panel opens with the document and shows who is signed in', async ({ page }) => {
  await openDocument(page, 'exercise-northwind');

  const panel = pluginPanel(page);
  await expect(panel.owner()).toBeVisible();
  await expect(panel.getByTestId('identity-name')).toHaveText('Alice Martin');
  await expect(panel.getByTestId('identity-account')).toHaveText('alice');
});

// Undocumented behaviour 1: where the plugin page comes from.
test('the plugin iframe is served from the portal origin', { tag: '@cross-browser' }, async ({ page }) => {
  await openDocument(page, 'exercise-northwind');

  const frame = await pluginFrame(page);
  test.info().annotations.push({ type: 'plugin iframe URL', description: frame.url() });
  expect(new URL(frame.url()).origin).toBe(new URL(page.url()).origin);
});

// Undocumented behaviour 2: calls from the panel to the portal carry the session.
test('the portal session cookie is sent from the plugin iframe', { tag: '@cross-browser' }, async ({ page }) => {
  await openDocument(page, 'exercise-northwind');

  const frame = await pluginFrame(page);
  const identity = await frame.evaluate(async () => {
    const response = await fetch('/api/me', { credentials: 'same-origin' });
    const body: unknown = response.ok ? await response.json() : null;
    return { status: response.status, body };
  });
  expect(identity).toEqual({ status: 200, body: expect.objectContaining({ id: 'alice' }) });
});

// Undocumented behaviour 3: whether the editor tells the plugin who the user is.
test('the editor exposes the user identity to the plugin', async ({ page }) => {
  await openDocument(page, 'exercise-northwind');

  const frame = await pluginFrame(page);
  await expect(pluginPanel(page).getByTestId('identity-name')).toBeVisible();
  const identity = await pluginInfoIdentity(frame);
  test.info().annotations.push({ type: 'Asc.plugin.info identity', description: JSON.stringify(identity) });
  expect(identity).toEqual({ userId: 'alice', userName: 'Alice Martin' });
});

test('the panel warns while the document cannot be reread, until a reread succeeds', async ({ page }) => {
  await openDocument(page, 'exercise-northwind');
  const panel = pluginPanel(page);
  await expect(panel.getByTestId('identity-name')).toHaveText('Alice Martin');
  const frame = await pluginFrame(page);

  await breakEditorCommands(frame, 'Fictional editor failure');
  await expect(panel.getByTestId('reread-warning')).toContainText('Fictional editor failure');

  await restoreEditorCommands(frame);
  await expect(panel.getByTestId('reread-warning')).toHaveCount(0);
});

// The editor leaves the close box of the panel to the plugin: it sends the
// plugin -1 with the id of the panel's frame, which names none of its windows.
test('the close box of the panel closes it', async ({ page }) => {
  await openDocument(page, 'exercise-northwind');
  const panel = pluginPanel(page);
  await expect(panel.getByTestId('identity-name')).toHaveText('Alice Martin');

  await pluginPanelCloseBox(page).click();
  await expect(panel.owner()).toHaveCount(0);
});

// The editor shows the panel in a frame that its reader cannot scroll
// (scrolling="no"). A test's click scrolls it all the same; the wheel does
// not, so the panel scrolls within that frame for the wheel to reach what
// lies below its height.
test('the wheel scrolls the panel down to the buttons of its last portion', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  for (const number of [1, 2, 3, 4]) {
    await insertPortion(page, {
      marking: DIFFUSION_RESTREINTE,
      text: markedText(`Fictional paragraph ${number}, long enough to take several lines of the panel, as a paragraph of a real note would`),
    });
  }
  const panel = pluginPanel(page);
  // The panel shows a portion's text and buttons once it has read the portion:
  // a portion read after the wheel would push the last buttons back down.
  const deleteButtons = panel.getByTestId('portion-item').getByRole('button', { name: 'Delete', exact: true });
  await expect(deleteButtons).toHaveCount(4);
  const lastDelete = deleteButtons.last();
  await expect(lastDelete).not.toBeInViewport();

  const box = await panel.owner().boundingBox();
  if (box === null) {
    throw new Error('The panel is not displayed');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 5_000);
  await expect(lastDelete).toBeInViewport();
});
