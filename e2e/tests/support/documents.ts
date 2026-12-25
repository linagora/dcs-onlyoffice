import { type BrowserContext, errors, expect, type Locator, type Page, test } from '@playwright/test';
import JSZip from 'jszip';
import { clipboardText, emptyClipboard } from './clipboard.ts';
import { DOMAIN, PORTAL } from './deployment.ts';
import { bubble } from './plugin.ts';

// Annotation naming a document a test created; the page fixture attaches its
// stored DOCX to the test's results as evidence.
export const CREATED_DOCUMENT = 'created document';

// The part of the portal's home page that lists the documents outside any
// mission, with their templates and upload form.
export function outsideMissions(page: Page): Locator {
  return page.locator('section.outside-missions');
}

// The space of a mission open to the person, on the portal's home page, with
// its documents, templates and upload form (ADR 0022).
export function missionSpace(page: Page, mission: string): Locator {
  return page.locator(`section.mission-space[data-mission="${mission}"]`);
}

// The part of the portal's home page of a place: the space of the mission
// given, or the documents outside any mission when it is null.
export function placeSection(page: Page, mission: string | null): Locator {
  return mission === null ? outsideMissions(page) : missionSpace(page, mission);
}

// The link to a stored document's editor, on the home page.
export function documentLink(documentId: string): string {
  return `a[href="/documents/${documentId}/edit"]`;
}

// Creates a fresh document from a portal template so that each test works on
// its own copy, then waits until the editor is ready: outside any mission, or
// in the space of the mission given.
export async function openNewDocument(page: Page, templateFileName: string, mission: string | null = null): Promise<string> {
  await page.goto('/');
  await placeSection(page, mission).getByRole('button', { name: `New document from ${templateFileName}` }).click();
  return openedDocumentId(page);
}

// The path of a document's editor page.
const EDITOR_PATH = /^\/documents\/([a-z0-9-]+)\/edit$/;
// The path of a portion page, which speaks the editor's language.
const PORTION_PAGE_PATH = /^\/documents\/[a-z0-9-]+\/portions\/[^/]+$/;

// Waits until the portal has opened the editor on a document the test just
// created, and gives the document's id. The address may name the editor's
// language (openEditorsIn).
export async function openedDocumentId(page: Page): Promise<string> {
  await page.waitForURL((url) => EDITOR_PATH.test(url.pathname));
  const match = EDITOR_PATH.exec(new URL(page.url()).pathname);
  if (match?.[1] === undefined) {
    throw new Error(`Unexpected editor URL ${page.url()}`);
  }
  test.info().annotations.push({ type: CREATED_DOCUMENT, description: match[1] });
  await waitForEditorReady(page);
  return match[1];
}

export async function openDocument(page: Page, documentId: string): Promise<void> {
  await page.goto(`/documents/${documentId}/edit`);
  await waitForEditorReady(page);
}

// Opens a browser context's editors and portion pages in a language whatever
// the stack's EDITOR_LANGUAGE, as ?lang= in their address does: an editor
// page or a portion page that the context opens gets it, and so does the
// portal's redirect to an editor page after a form, for a new or an uploaded
// document. An address that names a language keeps it. Routing turns the
// browser's HTTP cache off: each opening loads the editor's scripts again.
export async function openEditorsIn(context: BrowserContext, language: 'en' | 'fr'): Promise<void> {
  const portal = new URL(PORTAL).origin;
  await context.route(
    (url) =>
      url.origin === portal &&
      (url.pathname === '/documents' || url.pathname === '/documents/upload' || EDITOR_PATH.test(url.pathname) || PORTION_PAGE_PATH.test(url.pathname)),
    async (route) => {
      const request = route.request();
      if (!request.isNavigationRequest()) {
        await route.fallback();
        return;
      }
      if (request.method() === 'GET') {
        const address = editorAddressIn(request.url(), language);
        await (address === null ? route.fallback() : route.continue({ url: address }));
        return;
      }
      // The browser follows the redirect without routing its target.
      const response = await route.fetch({ maxRedirects: 0 });
      const location = response.headers()['location'];
      const address = location === undefined ? null : editorAddressIn(new URL(location, request.url()).toString(), language);
      await route.fulfill(address === null ? { response } : { response, headers: { ...response.headers(), location: address } });
    },
  );
}

// An editor page's or a portion page's address in a language; null for any
// other page, and for an address that names a language already.
function editorAddressIn(address: string, language: string): string | null {
  const url = new URL(address);
  if (!(EDITOR_PATH.test(url.pathname) || PORTION_PAGE_PATH.test(url.pathname)) || url.searchParams.has('lang')) {
    return null;
  }
  url.searchParams.set('lang', language);
  return url.toString();
}

// Starts the editor with a configuration the portal signed earlier, as an
// editor page kept open since would when it reconnects. It runs on a page the
// portal serves: Chromium keeps a page that Playwright serves itself from
// loading the editor's script, on the stack's private network. The page
// records the names of the events the editor raises. An editor that fails to
// load one of its modules raises none: on a page that watchEditorLoads
// watches, it is started once more. The editor has loaded in the test's
// browser before, so the wait is shorter than a first load's, which leaves a
// test the time to clean up after a failure.
export async function openWithEarlierConfig(page: Page, config: EditorPageConfig): Promise<void> {
  await startWithEarlierConfig(page, config);
  await waitForEditorStart(page, earlierEditorStarted, 60_000, async () => {
    await startWithEarlierConfig(page, config);
  });
}

// Whether the editor that openWithEarlierConfig started has started, which it
// tells before it raises any other event.
async function earlierEditorStarted(page: Page): Promise<boolean> {
  const started: unknown = await page.evaluate(() => Reflect.get(window, 'dcsEditorStarted'));
  return started === true;
}

async function startWithEarlierConfig(page: Page, config: EditorPageConfig): Promise<void> {
  await page.goto('/');
  await page.evaluate(
    async ({ config, apiScriptUrl }) => {
      document.body.innerHTML = '<div id="editor" style="height: 100vh"></div>';
      document.body.style.margin = '0';
      await new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = apiScriptUrl;
        script.addEventListener('load', () => {
          resolve();
        });
        script.addEventListener('error', () => {
          reject(new Error(`${apiScriptUrl} did not load`));
        });
        document.head.append(script);
      });
      const docsApi = Reflect.get(window, 'DocsAPI') as { DocEditor: new (id: string, config: unknown) => unknown }; // SAFETY: api.js has just installed it
      const events: string[] = [];
      Object.assign(window, { dcsEditorEvents: events });
      const record = (name: string) => () => {
        events.push(name);
      };
      new docsApi.DocEditor('editor', {
        ...config,
        events: {
          // The editor has started, before it raises any other event.
          onAppReady: () => {
            Reflect.set(window, 'dcsEditorStarted', true);
          },
          onDocumentReady: record('onDocumentReady'),
          onError: record('onError'),
          onOutdatedVersion: record('onOutdatedVersion'),
          onRequestRefreshFile: record('onRequestRefreshFile'),
          onWarning: record('onWarning'),
        },
      });
    },
    { config, apiScriptUrl: `https://docs.${DOMAIN}/web-apps/apps/api/documents/api.js` },
  );
}

// The events that the editor started by openWithEarlierConfig has raised.
export async function earlierEditorEvents(page: Page): Promise<string[]> {
  const events: unknown = await page.evaluate(() => Reflect.get(window, 'dcsEditorEvents'));
  return Array.isArray(events) ? events.map(String) : [];
}

// ONLYOFFICE's editor sometimes runs one of its own modules before another
// that it uses is ready, and then never becomes ready. The message depends on
// what is missing, for instance "Cannot read properties of undefined (reading
// 'extend')" or "Common.Utils.applicationPixelRatio is not a function", so the
// stack tells: RequireJS, in the Document Server's web apps, runs each module
// from its execCb. Loading the page again gets past it, as it would for a user.
// ONLYOFFICE has the report,
// https://github.com/ONLYOFFICE/DocumentServer/issues/3822.
function isModuleLoadingError(error: Error): boolean {
  const stack = error.stack ?? '';
  return stack.includes('/web-apps/') && stack.includes('execCb');
}

// Pages whose editor failed to load since their last navigation.
const failedEditorLoads = new WeakSet<Page>();

// Records the editor's loading failures on a page, before it opens a document.
export function watchEditorLoads(page: Page): void {
  page.on('pageerror', (error) => {
    if (isModuleLoadingError(error)) {
      failedEditorLoads.add(page);
    }
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      failedEditorLoads.delete(page);
    }
  });
}

export async function waitForEditorReady(page: Page): Promise<void> {
  await waitForEditorStart(page, editorPageReady, 180_000, async () => {
    await page.reload();
  });
}

async function editorPageReady(page: Page): Promise<boolean> {
  return (await page.locator('body').getAttribute('data-document-ready')) === 'true';
}

// Waits until the editor on a page has started, as `hasStarted` tells, and
// loads it once more with `loadAgain` when ONLYOFFICE has failed to load one
// of its modules, which the editor never gets past on its own.
async function waitForEditorStart(
  page: Page,
  hasStarted: (page: Page) => Promise<boolean>,
  timeout: number,
  loadAgain: () => Promise<void>,
): Promise<void> {
  if ((await editorLoadOutcome(page, hasStarted, timeout)) === 'failed') {
    await loadAgain();
    expect(await editorLoadOutcome(page, hasStarted, timeout)).toBe('started');
  }
}

async function editorLoadOutcome(page: Page, hasStarted: (page: Page) => Promise<boolean>, timeout: number): Promise<'started' | 'failed'> {
  const outcome = async (): Promise<'started' | 'failed' | 'loading'> => {
    if (await hasStarted(page)) {
      return 'started';
    }
    return failedEditorLoads.has(page) ? 'failed' : 'loading';
  };
  await expect.poll(outcome, { timeout }).not.toBe('loading');
  return (await outcome()) === 'started' ? 'started' : 'failed';
}

export interface EditorPageConfig {
  documentType: string;
  document: { key: string; permissions: { edit: boolean } };
  editorConfig: { mode: string; user: { id: string; name: string } };
}

export async function editorPageConfig(page: Page): Promise<EditorPageConfig> {
  const config: unknown = JSON.parse((await page.locator('#editor-config').textContent()) ?? 'null');
  if (!isEditorPageConfig(config)) {
    throw new Error('The editor page carries no editor configuration');
  }
  return config;
}

export async function editorDocumentKey(page: Page): Promise<string> {
  return (await editorPageConfig(page)).document.key;
}

// What ONLYOFFICE Docs tells an editor that the portal disconnects.
export function editorDisconnection(page: Page): Locator {
  return page.frameLocator('iframe[name="frameEditor"]').getByText('The file cannot be accessed right now.');
}

function isEditorPageConfig(value: unknown): value is EditorPageConfig {
  if (typeof value !== 'object' || value === null || !('documentType' in value) || !('document' in value) || !('editorConfig' in value)) {
    return false;
  }
  const { documentType, document, editorConfig } = value;
  return (
    typeof documentType === 'string' &&
    typeof document === 'object' &&
    document !== null &&
    'key' in document &&
    typeof document.key === 'string' &&
    typeof editorConfig === 'object' &&
    editorConfig !== null &&
    'user' in editorConfig &&
    typeof editorConfig.user === 'object' &&
    editorConfig.user !== null &&
    'id' in editorConfig.user &&
    'name' in editorConfig.user
  );
}

export async function typeInDocument(page: Page, text: string): Promise<void> {
  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 } });
  await page.keyboard.type(text);
}

// The editor draws the document on a canvas; copying everything is how a user
// gets its text out, and needs the clipboard permissions. The clipboard is
// emptied first: until the editor copies, it would give an earlier test's text.
export async function readDocumentText(page: Page): Promise<string> {
  await emptyClipboard(page);
  let text = '';
  await expect
    .poll(
      async () => {
        await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 } });
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('ControlOrMeta+c');
        text = await clipboardText(page);
        return text.length;
      },
      { timeout: 30_000, intervals: [500, 1_000, 2_000] },
    )
    .toBeGreaterThan(0);
  return text;
}

interface BrowserResponse {
  status: number;
  contentType: string | null;
  body: Buffer;
}

// Requests go through the browser: it resolves the stack's host names and
// carries the session cookie, which Playwright's Node-side client does not.
// A body, when given, goes as JSON.
export async function browserFetch(page: Page, url: string, method: 'GET' | 'POST' = 'GET', body: unknown = null): Promise<BrowserResponse> {
  const result = await page.evaluate(
    async ({ url, method, json }) => {
      const response = await fetch(url, {
        method,
        credentials: 'same-origin',
        ...(json === null ? {} : { headers: { 'Content-Type': 'application/json' }, body: json }),
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return { status: response.status, contentType: response.headers.get('content-type'), base64: btoa(binary) };
    },
    { url, method, json: body === null ? null : JSON.stringify(body) },
  );
  return { status: result.status, contentType: result.contentType, body: Buffer.from(result.base64, 'base64') };
}

// The sealed copy that the portal exports of a document.
export async function exportedCopy(page: Page, documentId: string): Promise<Buffer> {
  const response = await browserFetch(page, `/documents/${documentId}/export`);
  expect(response.status).toBe(200);
  return response.body;
}

export async function requestForceSave(page: Page, documentId: string): Promise<number> {
  const response = await browserFetch(page, `/documents/${documentId}/forcesave`, 'POST');
  return response.status;
}

export async function storedDocumentText(page: Page, documentId: string): Promise<string> {
  const response = await browserFetch(page, `/documents/${documentId}/download`);
  expect(response.status).toBe(200);
  return docxText(response.body);
}

export async function docxText(docx: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (documentXml === undefined) {
    throw new Error('The DOCX has no word/document.xml part');
  }
  return [...documentXml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map(([paragraph]) => [...paragraph.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(([, text]) => text).join(''))
    .join('\n');
}

// ONLYOFFICE greets each new browser with a tip about its latest feature,
// drawn over the labelling panel: it goes once dismissed. Its button is a
// plain element, without the button role.
export async function dismissEditorTip(page: Page, timeout: number): Promise<void> {
  try {
    await page.frameLocator('iframe[name="frameEditor"]').getByText('Got it', { exact: true }).click({ timeout });
  } catch (error: unknown) {
    if (!(error instanceof errors.TimeoutError)) {
      throw error;
    }
  }
}

// Puts the cursor at the start of the document, out of every portion: the
// bubble closes, and the first page shows from its top.
export async function moveCursorToStart(page: Page): Promise<void> {
  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 } });
  await page.keyboard.press('ControlOrMeta+Home');
  await expect(bubble(page).owner()).toHaveCount(0);
}
