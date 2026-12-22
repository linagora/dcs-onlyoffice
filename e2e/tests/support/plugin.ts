import { expect, type Frame, type FrameLocator, type Locator, type Page } from '@playwright/test';
import { PORTION_NAMESPACE } from './docx.ts';

export interface PluginInfoIdentity {
  userId: string | null;
  userName: string | null;
}

type CallCommand = (command: () => unknown, isClose: boolean, isCalc: boolean, callback: (result: unknown) => void) => void;

// What the editor's plugin runtime installs on the plugin frame's window.
interface AscPluginRuntime {
  // The data a command reads as Asc.scope in the editor's sandbox.
  scope?: unknown;
  plugin?: {
    info?: Record<string, unknown>;
    // Set while a command awaits the editor's answer: the SDK's single slot.
    onCallCommandCallback?: unknown;
    executeMethod?: (method: string, args: unknown[], callback: (result: unknown) => void) => void;
    callCommand?: CallCommand;
  };
}

declare global {
  interface Window {
    Asc?: AscPluginRuntime;
    // The editor's own callCommand, kept while a test simulates a failure.
    dcsWorkingCallCommand?: CallCommand;
  }
}

// Globals of the editor's sandbox, where a command runs.
interface SandboxBlock {
  SetTag(tag: string): unknown;
  GetContent(): { GetElement(index: number): { AddText(text: string): unknown; RemoveAllElements(): unknown } };
  SetLock(lock: string): unknown;
}

// A workbook's user protected range in the spreadsheet editor's internal
// model, which a command reaches through the active sheet.
interface SandboxUserProtectedRange {
  isUserCanEdit(userId: string): boolean;
}

interface SandboxApi {
  GetActiveSheet(): {
    worksheet: {
      getUserProtectedRangeByName(name: string): { obj: SandboxUserProtectedRange } | null;
      editUserProtectedRanges(from: SandboxUserProtectedRange, to: null, addToHistory: true): unknown;
    };
    GetRange(reference: string): { Merge(across: boolean): unknown; AddComment(text: string, author: string): unknown; ClearHyperlinks(): unknown };
  };
  GetDocument(): {
    GetElement(index: number): SandboxParagraph;
    GetRange(start: number, end: number): SandboxRange;
    AddFootnote(): { GetElement(index: number): SandboxParagraph } | null;
    AddElement(index: number, element: unknown): unknown;
    SetTrackRevisions(track: boolean): unknown;
    InsertContent(content: SandboxBlock[]): unknown;
    GetAllContentControls(): (SandboxBlock & { GetTag(): string; Delete(keepContent: boolean): unknown })[];
    GetCustomXmlParts(): { Add(xml: string): unknown; GetByNamespace(namespace: string): { GetXml(): string; Delete(): unknown }[] };
    GetSections(): { GetHeader(type: 'default', create: false): { GetElement(index: number): SandboxBlock | null } | null }[];
  };
  CreateBlockLvlSdt(): SandboxBlock;
  CreateTable(columns: number, rows: number): { GetCell(row: number, cell: number): { GetContent(): { GetElement(index: number): SandboxParagraph } } };
}

// A paragraph of a text document, and the range of its text.
interface SandboxParagraph {
  AddText(text: string): unknown;
  // Its whole text, or its characters from `start` to `end`.
  GetRange(start?: number, end?: number): SandboxRange;
}

interface SandboxRange {
  ExpandTo(range: SandboxRange): SandboxRange;
  GetStartPos(): number;
  Select(): unknown;
  AddComment(text: string, author: string): unknown;
}

declare const Api: SandboxApi;
declare const Asc: { scope: unknown };

const PLUGIN_PAGE = '/plugin/index.html';
const BUBBLE_PAGE = '/plugin/bubble.html';
const PLUGIN_ICON = '/plugin/resources/icon.svg';

export function pluginPanel(page: Page): FrameLocator {
  return page.frameLocator('iframe[name="frameEditor"]').frameLocator(`iframe[src*="${PLUGIN_PAGE}"]`);
}

// The close box that the editor draws at the top of the panel holding the
// plugin's page.
export function pluginPanelCloseBox(page: Page): Locator {
  const editor = page.frameLocator('iframe[name="frameEditor"]');
  return editor
    .locator('.current-plugin-box')
    .filter({ has: editor.locator(`iframe[src*="${PLUGIN_PAGE}"]`) })
    .locator('.plugin-close button');
}

// Opens the editor's Insert tab and clicks the panel's button there, found by
// its icon: when the tab is too wide for the window, the toolbar hides the
// captions of its last buttons, and their names with them. The panel's
// button on the side of the editor shows the same icon, hence the search
// within the tab. ElixirOffice's ribbon folds instead the groups that do not
// fit the window into drop-down buttons, from the right, and moves them into a
// pop-up outside the tab, hidden until opened, which names the tab by its id,
// ins: the panel's button, which the editor adds at the end of the tab, then
// sits in the pop-up of the last of them, which the test opens, as a user
// would.
export async function clickPluginToolbarButton(page: Page): Promise<void> {
  const editor = page.frameLocator('iframe[name="frameEditor"]');
  await editor.getByText('Insert', { exact: true }).first().click();
  const tab = editor.getByRole('tabpanel', { name: 'Insert', exact: true });
  const icon = editor.locator(`.icon[style*="${PLUGIN_ICON}"]`);
  const inTab = tab.getByRole('button').filter({ has: icon });
  const inFoldedGroup = editor
    .locator('.elx-group-popup[data-tab="ins"]')
    .getByRole('button', { includeHidden: true })
    .filter({ has: icon });
  await expect(inTab.or(inFoldedGroup)).toBeAttached();
  if ((await inFoldedGroup.count()) > 0) {
    await tab.locator('.elx-collapsed-group button').last().click();
  }
  await inTab.or(inFoldedGroup).click();
}

// Opens the editor's context menu at a point of the document, once the panel
// offers new portions: the panel adds its entries to the editor's menus only
// when it knows the labels it may offer, and the editor asks it for them as
// the menu opens, not afterwards.
export async function openContextMenu(page: Page): Promise<void> {
  await expect(pluginPanel(page).getByRole('button', { name: 'Insert protected portion' })).toBeVisible();
  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 }, button: 'right' });
}

// The portion the panel highlights, whose placeholder holds the cursor or
// the selection.
export function highlightedPortion(page: Page): Locator {
  return pluginPanel(page).locator('[data-testid="portion-item"][aria-current="true"]');
}

// The bubble: the window the panel opens next to the cursor when it shows a
// portion.
export function bubble(page: Page): FrameLocator {
  return page.frameLocator('iframe[name="frameEditor"]').frameLocator(`iframe[src*="${BUBBLE_PAGE}"]`);
}

// The bubble pages the editor loads from now on, one for each window the
// panel opens.
export function watchBubbleOpenings(page: Page): string[] {
  const openings: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(BUBBLE_PAGE)) {
      openings.push(request.url());
    }
  });
  return openings;
}

// The frame where ONLYOFFICE's own scripts run.
export function editorFrame(page: Page): Frame {
  const frame = page.frame({ name: 'frameEditor' });
  if (frame === null) {
    throw new Error('The page holds no editor');
  }
  return frame;
}

// The labelling plugin's frame, once the plugin runtime has started in it:
// the frame appears before the editor has sent the runtime its code, which
// defines callCommand, and its init message, which gives the plugin's info.
export async function pluginFrame(page: Page): Promise<Frame> {
  let found: Frame | null = null;
  await expect
    .poll(
      async () => {
        const frame = page.frames().find((candidate) => candidate.url().includes(PLUGIN_PAGE)) ?? null;
        found = frame !== null && (await pluginRuntimeStarted(frame)) ? frame : null;
        return found !== null;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  if (found === null) {
    throw new Error('The labelling plugin never started in its iframe');
  }
  return found;
}

// A watch on a panel for a text.
export interface PanelWatch {
  // Whether the panel showed the text since the watch began, even for an
  // instant: each change to the panel is looked at as it happens.
  shown: () => Promise<boolean>;
}

export async function watchPanelFor(page: Page, text: string): Promise<PanelWatch> {
  const frame = await pluginFrame(page);
  const seen = await frame.evaluateHandle((watched) => {
    const found = { shown: false };
    const shows = (node: Node): boolean => node.textContent?.includes(watched) === true;
    new MutationObserver((records) => {
      found.shown ||= records.some((record) => (record.type === 'characterData' ? shows(record.target) : [...record.addedNodes].some(shows)));
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    return found;
  }, text);
  return { shown: async () => seen.evaluate((found) => found.shown) };
}

async function pluginRuntimeStarted(frame: Frame): Promise<boolean> {
  try {
    return await frame.evaluate(() => {
      const plugin = window.Asc?.plugin;
      return typeof plugin?.callCommand === 'function' && typeof plugin.info === 'object' && plugin.info !== null;
    });
  } catch (error: unknown) {
    // The frame may still be loading the plugin's page.
    if (error instanceof Error) {
      return false;
    }
    throw error;
  }
}

export async function pluginInfoIdentity(frame: Frame): Promise<PluginInfoIdentity> {
  return frame.evaluate(() => {
    const info = window.Asc?.plugin?.info ?? {};
    return {
      userId: typeof info.userId === 'string' ? info.userId : null,
      userName: typeof info.userName === 'string' ? info.userName : null,
    };
  });
}

// Calls an editor method from the plugin's frame, as the plugin itself does.
export async function executeEditorMethod(frame: Frame, name: string, parameters: unknown[]): Promise<unknown> {
  return frame.evaluate(
    async ({ name, parameters }) =>
      new Promise((resolve) => {
        window.Asc?.plugin?.executeMethod?.(name, parameters, (result) => {
          resolve(result ?? null);
        });
      }),
    { name, parameters },
  );
}

// Simulates an editor that fails every command the plugin sends, as if the
// editor had broken, until restoreEditorCommands is called.
export async function breakEditorCommands(frame: Frame, message: string): Promise<void> {
  await frame.evaluate((failure) => {
    const plugin = window.Asc?.plugin;
    if (plugin?.callCommand === undefined) {
      throw new Error('The plugin runtime has no callCommand');
    }
    window.dcsWorkingCallCommand = plugin.callCommand;
    plugin.callCommand = () => {
      throw new Error(failure);
    };
  }, message);
}

export async function restoreEditorCommands(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const plugin = window.Asc?.plugin;
    if (plugin !== undefined && window.dcsWorkingCallCommand !== undefined) {
      plugin.callCommand = window.dcsWorkingCallCommand;
    }
  });
}

// How a portion's part stores its content: its text in clear, base64-encoded,
// or an envelope.
type StoredEncoding = 'base64' | 'ztdf';

// A portion the test writes itself, bypassing the panel.
interface WrittenPortion {
  labelCode: string;
  labelXml: string;
  placeholder: string;
}

export interface UnencryptedPortion extends WrittenPortion {
  text: string;
}

// A portion written with an envelope taken from another portion, under the
// label given here.
export interface EnvelopePortion extends WrittenPortion {
  envelope: string;
}

// Writes a portion as iteration 2 did, before encryption: its text in clear,
// base64-encoded, in its part.
export async function insertUnencryptedPortion(frame: Frame, portion: UnencryptedPortion): Promise<void> {
  await writePortion(frame, portion, 'base64', Buffer.from(portion.text).toString('base64'));
}

// Writes a portion with an existing envelope, as a co-author able to edit
// the file could, under a label that is not the one bound to it, or as the
// panel did before placeholders linked to their portions' pages: its
// placeholder holds no link. Gives the id of the portion written.
export async function insertEnvelope(frame: Frame, portion: EnvelopePortion): Promise<string> {
  return writePortion(frame, portion, 'ztdf', portion.envelope);
}

// Writes a portion bypassing the panel, and gives its id.
async function writePortion(frame: Frame, portion: WrittenPortion, encoding: StoredEncoding, content: string): Promise<string> {
  const id = crypto.randomUUID();
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const { tag, placeholder, xml } = Asc.scope as { tag: string; placeholder: string; xml: string }; // SAFETY: the scope set just above
              const document = Api.GetDocument();
              const block = Api.CreateBlockLvlSdt();
              block.SetTag(tag);
              block.GetContent().GetElement(0).AddText(placeholder);
              block.SetLock('sdtContentLocked');
              document.InsertContent([block]);
              document.GetCustomXmlParts().Add(xml);
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      portionScope(id, portion, encoding, content),
    ),
  );
  return id;
}

// Gives a portion's placeholder another label in clear in its tag, bypassing
// the panel, as any editor could; its part and its envelope stay as they were.
export async function relabelPortionTag(frame: Frame, portionId: string, labelCode: string): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const { id, label } = Asc.scope as { id: string; label: string }; // SAFETY: the scope set just above
              for (const control of Api.GetDocument().GetAllContentControls()) {
                let tag: unknown = null;
                try {
                  tag = JSON.parse(control.GetTag());
                } catch {
                  // Not a portion's placeholder.
                }
                if (typeof tag === 'object' && tag !== null && 'id' in tag && tag.id === id) {
                  // The editor changes a locked placeholder's tag once unlocked.
                  control.SetLock('unlocked');
                  control.SetTag(JSON.stringify({ ...tag, label }));
                  control.SetLock('sdtContentLocked');
                }
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      { id: portionId, label: labelCode },
    ),
  );
}

// Puts `xml` in place of the document's Custom XML parts of a namespace,
// bypassing the panel, as any editor could.
export async function replaceCustomXmlParts(frame: Frame, namespace: string, xml: string): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const replacement = Asc.scope as { namespace: string; xml: string }; // SAFETY: the scope set just above
              const parts = Api.GetDocument().GetCustomXmlParts();
              for (const part of parts.GetByNamespace(replacement.namespace)) {
                part.Delete();
              }
              parts.Add(replacement.xml);
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      { namespace, xml },
    ),
  );
}

// Adds Custom XML parts to the document, bypassing the panel.
export async function addCustomXmlParts(frame: Frame, xmls: string[]): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (parts) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = parts;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const added = Asc.scope as string[]; // SAFETY: the scope set just above
              const customXmlParts = Api.GetDocument().GetCustomXmlParts();
              for (const xml of added) {
                customXmlParts.Add(xml);
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      xmls,
    ),
  );
}

// Gives a portion's part another label in clear, bypassing the panel, as any
// editor could; the envelope stays as it was.
export async function relabelPortionPart(frame: Frame, portionId: string, labelCode: string): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const { id, label, namespace } = Asc.scope as { id: string; label: string; namespace: string }; // SAFETY: the scope set just above
              const parts = Api.GetDocument().GetCustomXmlParts();
              for (const part of parts.GetByNamespace(namespace)) {
                const xml = part.GetXml();
                if (/ id=["']([^"']*)["']/.exec(xml)?.[1] === id) {
                  part.Delete();
                  parts.Add(xml.replace(/ label=["'][^"']*["']/, ` label="${label}"`));
                }
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      { id: portionId, label: labelCode, namespace: PORTION_NAMESPACE },
    ),
  );
}

// Removes a portion's placeholder and part, bypassing the panel, as a tool
// able to edit the file could.
export async function removePortion(frame: Frame, portionId: string): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const { id, namespace } = Asc.scope as { id: string; namespace: string }; // SAFETY: the scope set just above
              const document = Api.GetDocument();
              const parts = document.GetCustomXmlParts();
              for (const part of parts.GetByNamespace(namespace)) {
                if (/ id=["']([^"']*)["']/.exec(part.GetXml())?.[1] === id) {
                  part.Delete();
                }
              }
              for (const control of document.GetAllContentControls()) {
                if (control.GetTag().includes(id)) {
                  control.SetLock('unlocked');
                  control.Delete(false);
                }
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      { id: portionId, namespace: PORTION_NAMESPACE },
    ),
  );
}

// Changes the words of the page marking that opens the first section's
// default header, as an author could once they unlock it. The panel's
// commands must be held.
export async function rewordPageMarking(frame: Frame, words: string): Promise<void> {
  await frame.evaluate(
    async (scope) =>
      new Promise<void>((resolve, reject) => {
        const runtime = window.Asc;
        const callCommand = window.dcsWorkingCallCommand;
        if (runtime === undefined || callCommand === undefined) {
          reject(new Error('The panel\'s commands are not held'));
          return;
        }
        runtime.scope = scope;
        callCommand.call(
          runtime.plugin,
          () => {
            // Runs in the editor's sandbox, with Api and Asc.scope only.
            const text = Asc.scope as string; // SAFETY: the scope set just above
            const marking = Api.GetDocument().GetSections()[0]?.GetHeader('default', false)?.GetElement(0) ?? null;
            if (marking === null) {
              return false;
            }
            marking.SetLock('unlocked');
            const paragraph = marking.GetContent().GetElement(0);
            paragraph.RemoveAllElements();
            paragraph.AddText(text);
            return true;
          },
          false,
          true,
          () => {
            resolve();
          },
        );
      }),
    words,
  );
}

// Merges cells of a workbook's active sheet, bypassing the panel, as a
// co-author does in the editor.
export async function mergeCells(frame: Frame, reference: string): Promise<void> {
  await changeCells(frame, { reference, kind: 'merge' });
}

// Comments on the first of the cells of a workbook's active sheet, bypassing
// the panel, as a co-author does in the editor.
export async function commentOnCells(frame: Frame, reference: string, comment: string): Promise<void> {
  await changeCells(frame, { reference, kind: 'comment', comment });
}

// Takes the links off cells of a workbook's active sheet, bypassing the
// panel, as the panel wrote placeholders before they linked to their
// portions' pages.
export async function unlinkCells(frame: Frame, reference: string): Promise<void> {
  await changeCells(frame, { reference, kind: 'unlink' });
}

type CellChange = { reference: string } & ({ kind: 'merge' } | { kind: 'comment'; comment: string } | { kind: 'unlink' });

async function changeCells(frame: Frame, change: CellChange): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const cellChange = Asc.scope as CellChange; // SAFETY: the scope set just above
              const cells = Api.GetActiveSheet().GetRange(cellChange.reference);
              if (cellChange.kind === 'merge') {
                cells.Merge(false);
              } else if (cellChange.kind === 'comment') {
                cells.AddComment(cellChange.comment, 'Fictional co-author');
              } else {
                cells.ClearHyperlinks();
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      change,
    ),
  );
}

// Selects whole paragraphs of a text document's body, from the first to the
// last, by their position among the body's elements.
export async function selectParagraphs(frame: Frame, first: number, last: number): Promise<void> {
  await actOnTextDocument(frame, { kind: 'selection', first, last });
}

// Selects a text document's body from the start of a paragraph to the start
// of a later one, which the selection then only touches.
export async function selectUntilParagraph(frame: Frame, first: number, next: number): Promise<void> {
  await actOnTextDocument(frame, { kind: 'selection-until', first, next });
}

// Adds a footnote after the first word of a paragraph of a text document's
// body, bypassing the panel, as a co-author does in the editor.
export async function addFootnote(frame: Frame, position: number, text: string): Promise<void> {
  await actOnTextDocument(frame, { kind: 'footnote', position, text });
}

// Inserts a table of fictional cells among a text document's body elements,
// bypassing the panel, as a co-author does in the editor. Its first cell
// holds the text given.
export async function insertTable(frame: Frame, position: number, firstCell = 'Fictional cell'): Promise<void> {
  await actOnTextDocument(frame, { kind: 'table', position, firstCell });
}

// Adds text at the end of a paragraph of a text document's body, bypassing
// the panel, as a co-author typing in it does.
export async function addToParagraph(frame: Frame, position: number, text: string): Promise<void> {
  await actOnTextDocument(frame, { kind: 'addition', position, text });
}

// Comments on a paragraph of a text document's body, bypassing the panel, as
// a co-author does in the editor.
export async function commentOnParagraph(frame: Frame, position: number, comment: string): Promise<void> {
  await actOnTextDocument(frame, { kind: 'comment', position, comment });
}

// Starts or stops tracking the changes of a text document, as a co-author
// does in the editor's Collaboration tab.
export async function trackChanges(frame: Frame, track: boolean): Promise<void> {
  await actOnTextDocument(frame, { kind: 'tracking', track });
}

type TextDocumentAction =
  | { kind: 'selection'; first: number; last: number }
  | { kind: 'selection-until'; first: number; next: number }
  | { kind: 'footnote'; position: number; text: string }
  | { kind: 'table'; position: number; firstCell: string }
  | { kind: 'addition'; position: number; text: string }
  | { kind: 'comment'; position: number; comment: string }
  | { kind: 'tracking'; track: boolean };

async function actOnTextDocument(frame: Frame, action: TextDocumentAction): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (scope) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = scope;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const requested = Asc.scope as TextDocumentAction; // SAFETY: the scope set just above
              const document = Api.GetDocument();
              if (requested.kind === 'selection') {
                document.GetElement(requested.first).GetRange().ExpandTo(document.GetElement(requested.last).GetRange()).Select();
              } else if (requested.kind === 'selection-until') {
                const start = document.GetElement(requested.first).GetRange().GetStartPos();
                document.GetRange(start, document.GetElement(requested.next).GetRange().GetStartPos()).Select();
              } else if (requested.kind === 'footnote') {
                // The note goes after the selection, which a whole paragraph's
                // range would end in the next one.
                document.GetElement(requested.position).GetRange(0, 1).Select();
                document.AddFootnote()?.GetElement(0).AddText(requested.text);
              } else if (requested.kind === 'table') {
                const table = Api.CreateTable(2, 2);
                table.GetCell(0, 0).GetContent().GetElement(0).AddText(requested.firstCell);
                document.AddElement(requested.position, table);
              } else if (requested.kind === 'addition') {
                document.GetElement(requested.position).AddText(requested.text);
              } else if (requested.kind === 'comment') {
                document.GetElement(requested.position).GetRange().AddComment(requested.comment, 'Fictional co-author');
              } else {
                document.SetTrackRevisions(requested.track);
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      action,
    ),
  );
}

// The plugin SDK keeps a single callback slot, so the panel's commands are
// held off, and the test waits for the one the editor may still be answering
// before it sends its own.
export async function holdPanelCommands(frame: Frame): Promise<void> {
  await breakEditorCommands(frame, 'Held off while the test writes to the document');
  await expect
    .poll(async () => frame.evaluate(() => (window.Asc?.plugin?.onCallCommandCallback ?? null) === null), { timeout: 30_000 })
    .toBe(true);
}

async function whilePanelCommandsHeld(frame: Frame, write: () => Promise<void>): Promise<void> {
  await holdPanelCommands(frame);
  try {
    await write();
  } finally {
    await restoreEditorCommands(frame);
  }
}

function portionScope(id: string, portion: WrittenPortion, encoding: StoredEncoding, content: string): { tag: string; placeholder: string; xml: string } {
  return {
    tag: JSON.stringify({ v: 1, id, label: portion.labelCode }),
    placeholder: portion.placeholder,
    xml: portionPartXml({ id, labelCode: portion.labelCode, labelXml: portion.labelXml, encoding, content }),
  };
}

// A portion's part, as the panel writes its first version.
export function portionPartXml(part: { id: string; labelCode: string; labelXml: string; encoding: StoredEncoding; content: string }): string {
  return (
    `<dcs:portion xmlns:dcs="${PORTION_NAMESPACE}" id="${part.id}" version="1" label="${part.labelCode}">` +
    `<dcs:label>${part.labelXml}</dcs:label>` +
    `<dcs:content encoding="${part.encoding}">${part.content}</dcs:content>` +
    '</dcs:portion>'
  );
}

// The label authority's signature, base64url, of the binding of a label
// assertion, given all but its binding, for a JWS signing input, as the
// policy service gives it to the signed-in person through the portal's relay:
// when the label names them as originator and their clearance allows it.
export async function labelAuthoritySignature(frame: Frame, assertion: object, signingInput: string): Promise<string> {
  const signature = await frame.evaluate(
    async (request) => {
      const response = await fetch('/api/policy/labels/assertion-signature', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      const body: unknown = await response.json();
      return typeof body === 'object' && body !== null && 'signature' in body && typeof body.signature === 'string' ? body.signature : null;
    },
    { assertion, signingInput },
  );
  if (signature === null) {
    throw new Error('The label authority did not sign the binding');
  }
  return signature;
}

// The ADatP-4774 XML of a label, as the plugin gets it from the policy
// service, through the portal's relay.
export async function labelXmlOf(frame: Frame, policy: string, code: string): Promise<string> {
  const xml = await frame.evaluate(
    async ({ policy, code }) => {
      const response = await fetch(`/api/policy/policies/${encodeURIComponent(policy)}/labels/adatp4774`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const body: unknown = await response.json();
      return typeof body === 'object' && body !== null && 'xml' in body && typeof body.xml === 'string' ? body.xml : null;
    },
    { policy, code },
  );
  if (xml === null) {
    throw new Error(`The policy service gave no XML for label ${code}`);
  }
  return xml;
}

// Removes a workbook portion's user protected range, bypassing the panel, as
// a co-author could through the editor's internal model: its lock lifted in
// this browser, for the command only.
export async function removeUserProtectedRange(frame: Frame, title: string): Promise<void> {
  await whilePanelCommandsHeld(frame, async () =>
    frame.evaluate(
      async (rangeTitle) =>
        new Promise<void>((resolve, reject) => {
          const runtime = window.Asc;
          const callCommand = window.dcsWorkingCallCommand;
          if (runtime === undefined || callCommand === undefined) {
            reject(new Error('The plugin runtime has no callCommand'));
            return;
          }
          runtime.scope = rangeTitle;
          callCommand.call(
            runtime.plugin,
            () => {
              // Runs in the editor's sandbox, with Api and Asc.scope only.
              const name = Asc.scope as string; // SAFETY: the scope set just above
              const worksheet = Api.GetActiveSheet().worksheet;
              const found = worksheet.getUserProtectedRangeByName(name);
              if (found === null) {
                return false;
              }
              Reflect.set(found.obj, 'isUserCanEdit', () => true);
              try {
                worksheet.editUserProtectedRanges(found.obj, null, true);
              } finally {
                Reflect.deleteProperty(found.obj, 'isUserCanEdit');
              }
              return true;
            },
            false,
            true,
            () => {
              resolve();
            },
          );
        }),
      title,
    ),
  );
}
