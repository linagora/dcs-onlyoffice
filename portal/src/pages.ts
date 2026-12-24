import type { FastifyReply, FastifyRequest } from 'fastify';
import { isAdministrator } from './auth/administrators.ts';
import type { UserIdentity } from './auth/sessions.ts';
import type { DocumentDecision, Marking } from './document-access.ts';
import { DOCUMENT_FORMATS, type DocumentTemplate, FORMAT_NAMES, type StoredDocument } from './documents.ts';
import type { EditorLanguage, SignedEditorConfig } from './editor-config.ts';
import { JOURNAL_CATEGORIES, type JournalCategory, type JournalPage, type JournalPerson, type StoredJournalEntry } from './journal.ts';
import { firstDayOf, lastDayOf } from './validity-period.ts';

// Where an entry of the directory came from, as the policy service names it,
// and as the clearances page words it.
export const CLEARANCE_SOURCE_WORDING = {
  administrator: 'Entered by an administrator',
  seed: 'Seed file',
  'identity-provider': 'Identity provider',
  directory: 'Directory',
} as const;
export type ClearanceSource = keyof typeof CLEARANCE_SOURCE_WORDING;

export function isClearanceSource(value: unknown): value is ClearanceSource {
  return typeof value === 'string' && Object.hasOwn(CLEARANCE_SOURCE_WORDING, value);
}

// A clearance as the policy service's directory shows it, with the
// identifier it gives the entry. Its person is known by the issuer of their
// identity and their subject, which is null while the clearance waits for
// their first sign-in.
export interface ClearanceEntry {
  id: string;
  issuer: string;
  subject: string | null;
  email: string;
  name: string;
  nationality: string | null;
  policy: string;
  classification: string;
  // Each "<tag set>:<category>".
  categories: string[];
  validFrom: string;
  validUntil: string;
  source: ClearanceSource;
}

// A choice of the clearances page: the name the directory keeps, and how a
// marking words it, which is what the page shows.
export interface ClearanceChoice {
  name: string;
  marking: string;
}

// What a clearance under one policy can hold.
export interface ClearanceChoices {
  classifications: ClearanceChoice[];
  // Each named "<tag set>:<category>".
  categories: ClearanceChoice[];
}

// What the Missions page reports after an import.
export interface PageNotice {
  saved: string | null;
  error: string | null;
}

// The journal's filters as its page's form sends them, each empty when left
// out; `before` is the identifier of the last entry of the newer page.
export interface JournalQuery {
  document: string;
  person: string;
  from: string;
  through: string;
  category: JournalCategory | '';
  before: string;
}

export interface EditorPageOptions {
  title: string;
  apiScriptUrl: string;
  editorConfig: SignedEditorConfig;
  // A workbook's screen marking, with the marking of the document label the
  // stored file names, null when unknown; null for a text document.
  screenMarking: { initial: Marking | null } | null;
  // What the page tells the person above the editor, in its language, null
  // for nothing.
  notice: EditorNotice | null;
  language: EditorLanguage;
}

// What the editor's page may tell the person who opens it: that the file
// they just uploaded carried a signature of its label that another tool made
// with a construct the platform does not support, so that it could not
// validate it.
export type EditorNotice = 'signed-by-another-tool';

const EDITOR_NOTICES: Record<EditorLanguage, Record<EditorNotice, string>> = {
  en: {
    'signed-by-another-tool': 'The file you uploaded carries a signature of its label made by another tool, which the platform could not validate: it signed the file again.',
  },
  fr: {
    'signed-by-another-tool':
      'Le fichier déposé porte une signature de son étiquette faite par un autre outil, que la plateforme n’a pas pu valider : elle a signé le fichier à nouveau.',
  },
};

// The editor fills the page; a workbook's screen marking takes a strip above
// and below it, whose colours the page's script sets, and a notice a line
// above them.
const EDITOR_PAGE_STYLE = `
  html, body { height: 100%; margin: 0; }
  #editor { height: 100%; }
  body.screen-marked, body.with-notice { display: flex; flex-direction: column; }
  body.screen-marked #editor, body.with-notice #editor { flex: 1 1 auto; height: auto; min-height: 0; }
  .screen-marking { flex: none; padding: 3px 8px; text-align: center; font: bold 13px/1.4 system-ui, sans-serif; }
  .editor-notice { flex: none; margin: 0; padding: 6px 12px; background: #fff3c4; color: #1f2933; font: 14px/1.4 system-ui, sans-serif; }
`;

const STYLE = `
  body { font-family: system-ui, sans-serif; margin: 0; color: #1f2933; }
  header { background: #1f3a5f; color: #fff; padding: 0.8rem 1.5rem; display: flex; align-items: center; gap: 1rem; }
  header h1 { font-size: 1.1rem; margin: 0; flex: 1; }
  header button { background: none; border: 1px solid #fff; color: #fff; border-radius: 4px; padding: 0.2rem 0.6rem; }
  main { padding: 1.5rem; max-width: 60rem; }
  table { border-collapse: collapse; width: 100%; }
  td { padding: 0.4rem 0.6rem; border-bottom: 1px solid #e4e7eb; }
  td.actions { text-align: right; white-space: nowrap; }
  td.actions a { margin-left: 0.8rem; }
  form { display: inline; }
  button { font: inherit; cursor: pointer; }
  header a { color: #fff; }
  td { vertical-align: top; }
  form.clearance { display: grid; gap: 0.4rem; }
  form.clearance fieldset { border: 1px solid #e4e7eb; padding: 0.3rem 0.6rem; }
  form.clearance button { justify-self: start; }
  form.upload { display: grid; gap: 0.6rem; justify-items: start; }
  .upload-hint { color: #616e7c; }
  .upload-status { margin: 0; }
  .upload-status[data-state="refused"] { color: #b42318; }
  .upload-status[data-state="warning"] { color: #b44d12; }
  .upload-label { display: grid; gap: 0.4rem; justify-items: start; min-width: 20rem; }
  .upload-label fieldset { min-width: 0; border: none; margin: 0; padding: 0; }
  .upload-label legend, .upload-label .caption, .upload-label .field > span { display: block; font-weight: 600; margin: 0.4rem 0 0.2rem; padding: 0; }
  .upload-label .hint { margin: 0 0 0.4rem; color: #616e7c; }
  .upload-label .marking { display: flex; align-items: center; gap: 0.4rem; margin: 0; font-weight: 600; }
  .upload-label .error { color: #b42318; margin: 0; }
  .upload-label .warning { margin: 0; padding: 0.4rem 0.6rem; border-left: 3px solid #e8590c; background: #fff4e6; color: #7a2e00; }
  .upload-label .form-actions { display: flex; gap: 0.6rem; }
  .notice { padding: 0.5rem 0.8rem; border-radius: 4px; background: #e3f9e5; }
  .notice.error { background: #ffe3e3; }
  .label-swatch { display: inline-block; width: 0.8rem; height: 0.8rem; margin-right: 0.4rem; border-radius: 2px; vertical-align: middle; }
  form.journal-filters, form.clearance-search { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: end; margin-bottom: 1rem; }
  table.journal { font-size: 0.9rem; }
  table.journal td { word-break: break-word; }
  .portion { border: 1px solid #e4e7eb; border-radius: 4px; padding: 0.8rem 1rem; display: grid; gap: 0.6rem; justify-items: start; }
  .portion-marking { font-weight: 600; }
  .portion-text { white-space: pre-wrap; }
  .portion-notice.muted { color: #616e7c; }
  .portion-notice.warning { color: #b44d12; }
`;

const JOURNAL_CATEGORY_NAMES: Readonly<Record<JournalCategory, string>> = {
  label: 'Label change',
  upload: 'Upload',
  save: 'Save',
  clearance: 'Clearance change',
  session: 'Editing session',
  'stored-file': 'Stored file alert',
  export: 'Sealed copy export',
  mission: 'Mission profile',
  release: 'Release',
  journal: 'Journal',
};

// What the upload form takes: the largest file, and the OpenTDF platform that
// the page's script asks for the key of a sealed copy.
export interface UploadForm {
  limitMegabytes: number;
  opentdfUrl: string;
}

// A stored document, with what the signed-in person may do with it.
export interface ListedDocument {
  document: StoredDocument;
  decision: DocumentDecision;
}

// The space of an open mission whose context value the person's clearance
// holds (ADR 0022).
export interface MissionSpace {
  id: string;
  name: string;
}

// What the list offers beside what the upload form does.
export interface ListOptions {
  // Whether each document that may be downloaded offers a sealed copy too.
  sealedCopyExport: boolean;
}

// The list shows each space the person may work in, with its documents, its
// templates and its upload form, before the documents outside any mission
// and the documents of missions that are no longer open, which open to be
// read only and take no new document; `spaces` is null when the policy
// service cannot tell which missions are open to the person, whose
// documents are then restricted rows. A document the person may not open shows
// only its base label's marking: its name and identifier can be sensitive
// too, and the restricted documents come last, ordered by marking, so that
// their place reveals nothing either. Those of a mission whose space the
// person does not see are listed with the documents outside any mission, as
// any document they may not open.
export function renderDocumentListPage(
  user: UserIdentity,
  documents: ListedDocument[],
  templates: DocumentTemplate[],
  upload: UploadForm,
  spaces: MissionSpace[] | null,
  options: ListOptions,
): string {
  const inSpace = new Set(spaces?.map((space) => space.id) ?? []);
  // Without the spaces, the portal cannot tell where a mission's document
  // opens, or whether it does: it is a restricted row.
  const outside = documents.flatMap((listed): ListedDocument[] => {
    const { document, decision } = listed;
    if (document.mission === null || (spaces !== null && !inSpace.has(document.mission) && !decision.open)) {
      return [listed];
    }
    return spaces === null ? [{ document, decision: decision.open ? { open: false, reason: 'unavailable' } : decision }] : [];
  });
  const noLongerOpen = spaces === null ? [] : documents.filter(({ document, decision }) => document.mission !== null && !inSpace.has(document.mission) && decision.open);
  const spaceSections = (spaces ?? []).map((space, index) =>
    renderSpace(
      space,
      index + 1,
      documents.filter(({ document }) => document.mission === space.id),
      templates,
      upload,
      options,
    ),
  );
  const missionsShown = spaceSections.length > 0 || noLongerOpen.length > 0;
  const spacesPart =
    spaces === null
      ? '<p class="spaces-unavailable">The mission spaces cannot be shown: the policy service cannot tell which missions are open to you. Try again later.</p>'
      : spaceSections.length === 0
        ? ''
        : `<h2>Mission spaces</h2>\n  ${spaceSections.join('\n  ')}`;
  return page(
    'Documents',
    `${renderHeader(user)}
<main>
  ${spacesPart}
  <section class="outside-missions" aria-labelledby="outside-missions">
  <h2 id="outside-missions">${missionsShown ? 'Documents outside any mission' : 'Documents'}</h2>
  ${documentTable(outside, options, 'edit', 'No document yet.')}
  <h2>Templates</h2>
  <p>${templateButtons(templates, null)}</p>
  <h2>Upload</h2>
  ${renderUploadForm(upload, null)}
  </section>
  ${noLongerOpen.length === 0 ? '' : renderNoLongerOpen(noLongerOpen, options)}
</main>
<script type="module" src="/plugin/upload.js"></script>`,
  );
}

// A mission's space, the `index`th of the page.
function renderSpace(space: MissionSpace, index: number, documents: ListedDocument[], templates: DocumentTemplate[], upload: UploadForm, options: ListOptions): string {
  const mission = { id: space.id, index };
  return `<section class="mission-space" data-mission="${escapeHtml(space.id)}" aria-labelledby="space-${index}">
  <h3 id="space-${index}">${escapeHtml(space.name)}</h3>
  ${documentTable(documents, options, 'edit', 'No document in this space yet.')}
  <h4>Templates</h4>
  <p>${templateButtons(templates, mission.id)}</p>
  <h4>Upload</h4>
  ${renderUploadForm(upload, mission)}
  </section>`;
}

// The documents of the missions that are no longer open, by mission, which
// open to be read only.
function renderNoLongerOpen(documents: ListedDocument[], options: ListOptions): string {
  const missions = [...new Set(documents.map(({ document }) => document.mission ?? ''))].sort();
  const tables = missions.map(
    (mission) => `<h3>${escapeHtml(mission)}</h3>
  ${documentTable(
    documents.filter(({ document }) => document.mission === mission),
    options,
    'view',
    '',
  )}`,
  );
  return `<section class="closed-missions" aria-labelledby="closed-missions">
  <h2 id="closed-missions">Missions that are no longer open</h2>
  ${tables.join('\n  ')}
  </section>`;
}

// The rows of documents, each name opening its editor or its reader, the
// restricted documents last. A document that may be modified may be released
// under another policy (ADR 0026), and each of its releases ended.
function documentTable(documents: ListedDocument[], options: ListOptions, opens: 'edit' | 'view', empty: string): string {
  const openRows = documents.flatMap(({ document, decision }) =>
    decision.open
      ? [
          `<tr>
  <td><a href="/documents/${document.id}/${opens}">${escapeHtml(document.fileName)}</a></td>
  <td class="actions">
    <a href="/documents/${document.id}/view" aria-label="Read ${escapeHtml(document.fileName)}">Read</a>
    <a href="/documents/${document.id}/download" aria-label="Download ${escapeHtml(document.fileName)}">Download</a>${
      options.sealedCopyExport
        ? `\n    <a href="/documents/${document.id}/export" aria-label="Export sealed copy of ${escapeHtml(document.fileName)}">Export sealed copy</a>`
        : ''
    }${
      opens === 'edit'
        ? `\n    <a href="/documents/${document.id}/release" aria-label="Release ${escapeHtml(document.fileName)} under another policy">Release under…</a>${document.releases
            .map((policy) => `\n    ${releaseEndForm(document, policy)}`)
            .join('')}`
        : ''
    }
  </td>
</tr>`,
        ]
      : [],
  );
  const restrictedRows = documents
    .flatMap(({ decision }) => (decision.open ? [] : [restrictionText(decision)]))
    .sort()
    .map((text) => `<tr class="restricted-document">\n  <td colspan="2">Restricted document: ${text}</td>\n</tr>`);
  return documents.length === 0 ? (empty === '' ? '' : `<p>${empty}</p>`) : `<table>${[...openRows, ...restrictedRows].join('')}</table>`;
}

// Ends a release of the document under a policy.
function releaseEndForm(document: StoredDocument, policy: string): string {
  return `<form class="release-end" method="post" action="/documents/${document.id}/releases/end">
      <input type="hidden" name="policy" value="${escapeHtml(policy)}">
      <button type="submit" aria-label="End the release of ${escapeHtml(document.fileName)} under ${escapeHtml(policy)}">End release under ${escapeHtml(policy)}</button>
    </form>`;
}

// What the release page of a document shows: the policies its place lets it
// be released under, null when the policy service cannot tell, and what
// became of the last release or end asked, if any.
export interface ReleasePageView {
  document: StoredDocument;
  targets: string[] | null;
  notice: { kind: 'done' | 'error'; text: string } | null;
}

// A release gives the document alternative labels under another policy
// (ADR 0026): it is offered under the policies the document's place lets it
// be released under, besides those it is released under already, which the
// page lists, each with a way to end it.
export function renderReleasePage(user: UserIdentity, view: ReleasePageView): string {
  const { document, targets, notice } = view;
  const released =
    document.releases.length === 0
      ? '<p>It is released under no other policy.</p>'
      : `<ul>${document.releases.map((policy) => `<li>${escapeHtml(policy)}\n    ${releaseEndForm(document, policy)}</li>`).join('')}</ul>`;
  const offered = targets?.filter((policy) => !document.releases.includes(policy)) ?? null;
  const form =
    offered === null
      ? '<p>The policies this document may be released under cannot be told right now. Try again later.</p>'
      : offered.length === 0
        ? `<p>Its place lets it be released under no${targets?.length === 0 ? '' : ' more'} other policy.</p>`
        : `<form class="release" method="post" action="/documents/${document.id}/releases">
    <label>Policy <select name="policy" required>${offered.map((policy) => `<option value="${escapeHtml(policy)}">${escapeHtml(policy)}</option>`).join('')}</select></label>
    <button type="submit">Release</button>
  </form>`;
  return page(
    'Release',
    `${renderHeader(user)}
<main>
  <h2>Release ${escapeHtml(document.fileName)}</h2>
  ${notice === null ? '' : notice.kind === 'done' ? `<p class="notice" role="status">${escapeHtml(notice.text)}</p>` : `<p class="notice error" role="alert">${escapeHtml(notice.text)}</p>`}
  <p>A release gives the document alternative labels under another policy, which the equivalences of its own policy give its labels, for those who work under that policy. It takes effect at once, and every save gives them again. Who may open the document stays as it is.</p>
  <h3>Releases</h3>
  ${released}
  <h3>Release under another policy</h3>
  ${form}
  <p><a href="/">Back to the documents</a></p>
</main>`,
  );
}

// A button for each template, which creates a document in the mission's
// space, or outside any mission when it is null.
function templateButtons(templates: DocumentTemplate[], mission: string | null): string {
  const missionField = mission === null ? '' : `\n  <input type="hidden" name="mission" value="${escapeHtml(mission)}">`;
  return templates
    .map(
      (template) => `<form method="post" action="/documents">${missionField}
  <input type="hidden" name="template" value="${escapeHtml(template.id)}">
  <button type="submit">New document from ${escapeHtml(template.fileName)}</button>
</form>`,
    )
    .join(' ');
}

// What the upload form's file field offers: each format's extension and
// media type, and the extension of a sealed copy, which the export gives.
const UPLOAD_ACCEPT = [
  ...Object.values(DOCUMENT_FORMATS).flatMap(({ extension, contentType }) => [extension, contentType]),
  '.tdf',
].join(',');

// A DOCX or an XLSX, or a sealed copy of one, into the mission's space, the
// `index`th of the page, or outside any mission when it is null. The page's
// script, which the page loads once for every form, has the label the chosen
// file carries read at once, and builds another step by step (ADR 0024); it
// opens a sealed copy in the person's browser, and sends the form the file
// inside it.
function renderUploadForm(upload: UploadForm, mission: { id: string; index: number } | null): string {
  const hint = mission === null ? 'upload-copy-hint' : `upload-copy-hint-${mission.index}`;
  const missionField = mission === null ? '' : `\n  <input type="hidden" name="mission" value="${escapeHtml(mission.id)}">`;
  return `<form class="upload" method="post" action="/documents/upload" enctype="multipart/form-data" data-opentdf="${escapeHtml(upload.opentdfUrl)}" data-limit-megabytes="${upload.limitMegabytes}">${missionField}
  <label>${FORMAT_NAMES} file, up to ${upload.limitMegabytes} MB <input type="file" name="file" accept="${UPLOAD_ACCEPT}" aria-describedby="${hint}" required></label>
  <span id="${hint}" class="upload-hint">A sealed copy (.tdf) works too: your browser opens it with the platform's key service, which checks your clearance, and uploads the file inside.</span>
  <div class="upload-label"></div>
</form>`;
}

// The answer to the addresses of a document the person may not open, which
// never names it.
export function renderRestrictedDocumentPage(user: UserIdentity, decision: Exclude<DocumentDecision, { open: true }>): string {
  const explanation =
    decision.reason === 'clearance'
      ? `This document's base label is beyond your clearance: ${restrictionText(decision)}`
      : 'Whether this document opens for you cannot be decided right now. Try again later.';
  return page(
    'Access denied',
    `${renderHeader(user)}
<main>
  <h2>Access denied</h2>
  <p>${explanation}</p>
  <p><a href="/">Back to the documents</a></p>
</main>`,
  );
}

// Shown while the session the portal ended after a base label change sends
// its last save; the page tries again by itself.
export function renderSavingDocumentPage(user: UserIdentity): string {
  return page(
    'Saving the document',
    `${renderHeader(user)}
<main>
  <h2>Saving the document</h2>
  <p>This document's editing session ended, as its base label or a clearance no longer lets someone in. The document opens as soon as its last changes are saved.</p>
  <p><a href="/">Back to the documents</a></p>
</main>`,
    2,
  );
}

function restrictionText(decision: Exclude<DocumentDecision, { open: true }>): string {
  if (decision.reason === 'unavailable') {
    return '<span class="marking">access cannot be checked right now</span>';
  }
  return renderMarking(decision.marking);
}

function renderMarking(marking: Marking | null): string {
  if (marking === null) {
    return '<span class="marking">label unknown</span>';
  }
  const swatch = marking.color === null ? '' : `<span class="label-swatch" style="background-color: ${escapeHtml(marking.color)}"></span>`;
  return `<span class="marking">${swatch}${escapeHtml(marking.text)}</span>`;
}

// A clearance that the policy service derives for a person through the
// equivalences of SPIFs (ADR 0025), which no administrator changes: it
// follows the one it derives from.
export interface DerivedClearanceEntry {
  issuer: string;
  subject: string;
  policy: string;
  // The policy of the clearance it derives from.
  derivedFrom: string;
  classification: string;
  // Each "<tag set>:<category>".
  categories: string[];
  validFrom: string;
  validUntil: string;
}

// The directory as the clearances page shows it: its entries, the clearances
// derived for their people, and the policies the instance loads, under each
// of which an administrator may grant a person a clearance.
export interface ClearanceDirectoryView {
  entries: ClearanceEntry[];
  derived: DerivedClearanceEntry[];
  policies: string[];
}

// What the clearances page reports after a change: the address of the person
// whose clearance an administrator saved or removed.
export interface ClearanceNotice {
  saved: string | null;
  removed: string | null;
  error: string | null;
}

// A person of the directory: the entries they hold or wait to hold, and the
// clearances derived for them.
interface PersonClearances {
  held: [ClearanceEntry, ...ClearanceEntry[]];
  derived: DerivedClearanceEntry[];
}

// The people of the directory, in the order of their first entry. A person
// is known by the issuer and subject of their identity, and while their
// clearances wait for their first sign-in, by their issuer and address.
function peopleOf(directory: ClearanceDirectoryView): PersonClearances[] {
  const keyOf = (issuer: string, subject: string | null, email: string): string => JSON.stringify(subject === null ? [issuer, null, email] : [issuer, subject]);
  const people = new Map<string, PersonClearances>();
  for (const entry of directory.entries) {
    const key = keyOf(entry.issuer, entry.subject, entry.email);
    const person = people.get(key);
    if (person === undefined) {
      people.set(key, { held: [entry], derived: [] });
    } else {
      person.held.push(entry);
    }
  }
  for (const derived of directory.derived) {
    people.get(keyOf(derived.issuer, derived.subject, ''))?.derived.push(derived);
  }
  return [...people.values()];
}

// The cells that name the person of a row.
function personCells(entry: ClearanceEntry): string {
  const subject = entry.subject === null ? '<em>Waiting for the first sign-in</em>' : escapeHtml(entry.subject);
  return `<td>${escapeHtml(entry.name)}<br><small>${escapeHtml(entry.email)}</small></td>
  <td>${subject}<br><small>${escapeHtml(entry.issuer)}</small></td>
  <td>${escapeHtml(entry.nationality ?? '')}</td>`;
}

// An entry's form, among the choices the SPIF offers, and the form that
// removes it, for a person who holds others.
function renderHeldRow(entry: ClearanceEntry, choices: ReadonlyMap<string, ClearanceChoices>, removable: boolean): string {
  const offered = choices.get(entry.policy) ?? {
    classifications: [{ name: entry.classification, marking: entry.classification }],
    categories: entry.categories.map((name) => ({ name, marking: name.replace(':', ': ') })),
  };
  const classifications = offered.classifications
    .map((choice) => `<option value="${escapeHtml(choice.name)}"${choice.name === entry.classification ? ' selected' : ''}>${escapeHtml(choice.marking)}</option>`)
    .join('');
  const categories = offered.categories
    .map(
      (choice) =>
        `<label><input type="checkbox" name="category" value="${escapeHtml(choice.name)}"${entry.categories.includes(choice.name) ? ' checked' : ''}> ${escapeHtml(choice.marking)}</label>`,
    )
    .join('<br>');
  const removal = removable
    ? `
    <form class="clearance-removal" method="post" action="/admin/clearances/removal" aria-label="Removal of the clearance of ${escapeHtml(entry.email)} under ${escapeHtml(entry.policy)}">
      <input type="hidden" name="entry" value="${escapeHtml(entry.id)}">
      <button type="submit">Remove</button>
    </form>`
    : '';
  return `<tr>
  ${personCells(entry)}
  <td>${escapeHtml(entry.policy)}</td>
  <td>${escapeHtml(CLEARANCE_SOURCE_WORDING[entry.source])}</td>
  <td>
    <form class="clearance" method="post" action="/admin/clearances" aria-label="Clearance of ${escapeHtml(entry.email)} under ${escapeHtml(entry.policy)}">
      <input type="hidden" name="entry" value="${escapeHtml(entry.id)}">
      <label>Highest classification <select name="classification">${classifications}</select></label>
      <fieldset><legend>Categories</legend>${categories}</fieldset>
      <input type="hidden" name="validFromWas" value="${escapeHtml(entry.validFrom)}">
      <input type="hidden" name="validUntilWas" value="${escapeHtml(entry.validUntil)}">
      <label>Valid from <input type="date" name="validFrom" value="${escapeHtml(firstDayOf(entry.validFrom))}"></label>
      <label>Valid through <input type="date" name="validThrough" value="${escapeHtml(lastDayOf(entry.validUntil))}"></label>
      <button type="submit">Save</button>
    </form>${removal}
  </td>
</tr>`;
}

// A derived clearance, as its markings word it, which no form changes.
function renderDerivedRow(person: ClearanceEntry, derived: DerivedClearanceEntry, choices: ReadonlyMap<string, ClearanceChoices>): string {
  const offered = choices.get(derived.policy) ?? null;
  const wording = (list: readonly ClearanceChoice[], name: string): string => escapeHtml(list.find((choice) => choice.name === name)?.marking ?? name);
  const categories = derived.categories.map((name) => wording(offered?.categories ?? [], name)).join(', ');
  return `<tr class="derived">
  ${personCells(person)}
  <td>${escapeHtml(derived.policy)}</td>
  <td>Derived from ${escapeHtml(derived.derivedFrom)}</td>
  <td>
    <p>${wording(offered?.classifications ?? [], derived.classification)}${categories === '' ? '' : `<br>${categories}`}</p>
    <p>Valid from ${escapeHtml(firstDayOf(derived.validFrom))} through ${escapeHtml(lastDayOf(derived.validUntil))}</p>
  </td>
</tr>`;
}

// The form that grants a person a clearance under a policy they hold none
// under, which names them by one of their entries.
function renderAdditionRow(person: ClearanceEntry, policy: string, offered: ClearanceChoices): string {
  const classifications = offered.classifications.map((choice) => `<option value="${escapeHtml(choice.name)}">${escapeHtml(choice.marking)}</option>`).join('');
  const categories = offered.categories
    .map((choice) => `<label><input type="checkbox" name="category" value="${escapeHtml(choice.name)}"> ${escapeHtml(choice.marking)}</label>`)
    .join('<br>');
  return `<tr class="addition">
  ${personCells(person)}
  <td>${escapeHtml(policy)}</td>
  <td></td>
  <td>
    <details>
      <summary>Grant a clearance under ${escapeHtml(policy)}</summary>
      <form class="clearance" method="post" action="/admin/clearances/new" aria-label="New clearance of ${escapeHtml(person.email)} under ${escapeHtml(policy)}">
        <input type="hidden" name="entry" value="${escapeHtml(person.id)}">
        <input type="hidden" name="policy" value="${escapeHtml(policy)}">
        <label>Highest classification <select name="classification">${classifications}</select></label>
        <fieldset><legend>Categories</legend>${categories}</fieldset>
        <label>Valid from <input type="date" name="validFrom" required></label>
        <label>Valid through <input type="date" name="validThrough" required></label>
        <button type="submit">Grant</button>
      </form>
    </details>
  </td>
</tr>`;
}

// The clearances of the people whose name or e-mail address holds the text
// searched, if any, grouped by person: one form per entry, where the person
// and the policy are fixed, and the terms and the validity period are
// edited, among the choices the SPIF offers; the clearances derived for the
// person, which no form changes; and one form per policy loaded that the
// person holds no clearance under.
export function renderClearancesPage(
  user: UserIdentity,
  directory: ClearanceDirectoryView,
  choices: ReadonlyMap<string, ClearanceChoices>,
  notice: ClearanceNotice,
  search: string,
): string {
  const groups = peopleOf(directory)
    .map(({ held, derived }) => {
      const [first] = held;
      const additions = directory.policies.flatMap((policy) => {
        const offered = choices.get(policy);
        return offered === undefined || held.some((entry) => entry.policy === policy) ? [] : [renderAdditionRow(first, policy, offered)];
      });
      const rows = [...held.map((entry) => renderHeldRow(entry, choices, held.length > 1)), ...derived.map((one) => renderDerivedRow(first, one, choices)), ...additions];
      return `<tbody aria-label="Clearances of ${escapeHtml(first.name)} (${escapeHtml(first.email)})">${rows.join('')}</tbody>`;
    })
    .join('');
  const messages = [
    notice.saved === null ? '' : `<p class="notice" role="status">Clearance of ${escapeHtml(notice.saved)} saved.</p>`,
    notice.removed === null ? '' : `<p class="notice" role="status">A clearance of ${escapeHtml(notice.removed)} removed.</p>`,
    notice.error === null ? '' : `<p class="notice error" role="alert">${escapeHtml(notice.error)}</p>`,
  ].join('');
  const table =
    directory.entries.length === 0
      ? `<p>${search === '' ? 'The directory holds no clearance.' : 'No clearance matches the search.'}</p>`
      : `<table>
    <thead><tr><th>Person</th><th>Identity</th><th>Nationality</th><th>Policy</th><th>Source</th><th>Clearance</th></tr></thead>
    ${groups}
  </table>`;
  return page(
    'Clearances',
    `${renderHeader(user)}
<main>
  <h2>Clearances</h2>
  <p>A change applies at once: OpenTDF reads it at the next key request, a change that lets someone read less ends their editing sessions on the documents it no longer lets them open, and their labelling panel forgets within seconds the portions it no longer lets them read. A clearance is valid from the start of its first day to the end of its last day, UTC.</p>
  <p>Each person is known by the issuer of their identity and the subject it names them by. A clearance granted before the person's first sign-in waits under their issuer and e-mail address, and is attached to their subject at that sign-in.</p>
  <p>The SPIF of a policy may say how it reads the labels of another: a person cleared under the first then holds a clearance derived under the other, which follows the one it derives from, and which no form changes. A clearance a person holds under a policy prevails over any derived for them under it. A person keeps at least one clearance, by which the directory knows them.</p>
  ${messages}
  <form class="clearance-search" role="search" method="get" action="/admin/clearances" aria-label="Search the clearances">
    <label>Name or e-mail address <input type="search" name="search" value="${escapeHtml(search)}"></label>
    <button type="submit">Search</button>
  </form>
  ${table}
</main>`,
  );
}

// A mission's profile in force, as the policy service shows it to an
// administrator whose clearance allows its label.
export interface MissionProfileView {
  mission: string;
  version: number;
  name: string;
  state: string;
  signers: { 'mission authority': string; 'endorsing authority': string };
  fields: { path: string; value: string }[];
}

// A mission whose newest profile no longer verifies, or no longer designates
// the policies as the instance loads them, since the policy service started.
export interface MissionWithoutProfileView {
  mission: string;
  version: number;
  reason: string;
}

// What the policy service shows an administrator of the missions: those
// whose profile's label their clearance allows, and how many others there
// are.
export interface MissionsView {
  profiles: MissionProfileView[];
  withoutProfile: MissionWithoutProfileView[];
  hidden: number;
}

// The form that imports a profile, then the profile in force of each mission
// the administrator's clearance allows, field by field, the missions without
// one with the reason, and how many others there are; null when the
// instance imports no profile.
export function renderMissionsPage(user: UserIdentity, missions: MissionsView | null, notice: PageNotice): string {
  const messages = [
    notice.saved === null ? '' : `<p class="notice" role="status">${escapeHtml(notice.saved)}</p>`,
    notice.error === null ? '' : `<p class="notice error" role="alert">${escapeHtml(notice.error)}</p>`,
  ].join('');
  const sections =
    missions === null
      ? '<p>This instance imports no mission profile: its policy service has no trust anchors for mission authorities and endorsing authorities.</p>'
      : renderMissions(missions);
  return page(
    'Missions',
    `${renderHeader(user)}
<main>
  <h2>Missions</h2>
  <p>A profile is imported once its mission authority's signature and its endorsement verify, the policies it designates are those the instance loads, and only if its version is newer than the one the instance holds for its mission. Every import and refusal goes into the journal.</p>
  ${messages}
  <form class="mission-import" method="post" action="/admin/missions" enctype="multipart/form-data" aria-label="Import a mission profile">
    <label>Mission profile <input type="file" name="profile" accept=".xml,application/xml,text/xml" required></label>
    <button type="submit">Import</button>
  </form>
  <h2>Profiles in force</h2>
  ${sections}
</main>`,
  );
}

function renderMissions({ profiles, withoutProfile, hidden }: MissionsView): string {
  const withoutProfileSection =
    withoutProfile.length === 0
      ? ''
      : `<section class="missions-without-profile" aria-label="Missions without a profile in force">
  <h3>Missions without a profile in force</h3>
  <p>The newest profile of each of these missions no longer verifies, or designates a policy the instance no longer loads as it designates it: the mission has no profile in force until its mission authority issues a new version.</p>
  <table>
    <thead><tr><th>Mission</th><th>Version</th><th>Reason</th></tr></thead>
    <tbody>${withoutProfile.map((mission) => `<tr><td>${escapeHtml(mission.mission)}</td><td>${mission.version}</td><td>${escapeHtml(mission.reason)}</td></tr>`).join('')}</tbody>
  </table>
</section>`;
  return `${profiles
    .map(
      (profile) => `<section class="mission" aria-label="Mission ${escapeHtml(profile.mission)}">
  <h3>${escapeHtml(profile.name)} (${escapeHtml(profile.mission)}), version ${profile.version}, ${escapeHtml(profile.state)}</h3>
  <p>Signed by ${escapeHtml(profile.signers['mission authority'])}, endorsed by ${escapeHtml(profile.signers['endorsing authority'])}.</p>
  <table>
    <thead><tr><th>Field</th><th>Value</th></tr></thead>
    <tbody>${profile.fields.map((field) => `<tr><td>${escapeHtml(field.path)}</td><td>${escapeHtml(field.value)}</td></tr>`).join('')}</tbody>
  </table>
</section>`,
    )
    .join('')}${profiles.length === 0 && withoutProfile.length === 0 && hidden === 0 ? '<p>No mission has a profile in force.</p>' : ''}${withoutProfileSection}${
    hidden === 0
      ? ''
      : `<p>${hidden} mission${hidden === 1 ? ' is' : 's are'} not shown: your clearance does not allow the label of ${hidden === 1 ? 'its' : 'their'} profile, or the instance no longer loads the policy of that label.</p>`
  }`;
}

// The journal, newest first, one page at a time, with the form of its filters.
export function renderJournalPage(user: UserIdentity, query: JournalQuery, journal: JournalPage): string {
  const categories = JOURNAL_CATEGORIES.map(
    (category) => `<option value="${category}"${category === query.category ? ' selected' : ''}>${JOURNAL_CATEGORY_NAMES[category]}</option>`,
  ).join('');
  const rows = journal.entries.map(renderJournalEntry).join('');
  const filtered = (changes: Partial<JournalQuery>): string => {
    const parameters = new URLSearchParams(Object.entries({ ...query, ...changes }).filter(([, value]) => value !== ''));
    return `/admin/journal${parameters.size === 0 ? '' : `?${parameters.toString()}`}`;
  };
  const navigation = [
    query.before === '' ? '' : `<a href="${escapeHtml(filtered({ before: '' }))}">Newest entries</a>`,
    journal.older === null ? '' : `<a href="${escapeHtml(filtered({ before: journal.older }))}">Older entries</a>`,
  ]
    .filter((link) => link !== '')
    .join(' ');
  return page(
    'Journal',
    `${renderHeader(user)}
<main>
  <h2>Journal</h2>
  <p>Every change of labels and of access, every copy in clear that a labelling panel finds, every alert on a stored file, every sealed copy exported or refused, every mission profile imported or refused, and every release of a document under another policy, refused or ended, newest first. Entries are only ever added, and never hold a portion's text. After the entry that starts the journal chain, each holds the digest of the one before it. Times are UTC.</p>
  <form class="journal-filters" method="get" action="/admin/journal" aria-label="Journal filters">
    <label>Document <input name="document" value="${escapeHtml(query.document)}"></label>
    <label>Person <input name="person" value="${escapeHtml(query.person)}"></label>
    <label>From <input type="date" name="from" value="${escapeHtml(query.from)}"></label>
    <label>Through <input type="date" name="through" value="${escapeHtml(query.through)}"></label>
    <label>Category <select name="category"><option value="">All</option>${categories}</select></label>
    <button type="submit">Filter</button>
  </form>
  <table class="journal">
    <thead><tr><th>Number</th><th>Time</th><th>Category</th><th>Entry</th><th>Document</th><th>People</th><th>Details</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${journal.entries.length === 0 ? '<p>No entry.</p>' : ''}
  <nav>${navigation}</nav>
</main>`,
  );
}

function renderJournalEntry(entry: StoredJournalEntry): string {
  const document =
    entry.documentId === null
      ? ''
      : `<a href="${escapeHtml(`/admin/journal?${new URLSearchParams({ document: entry.documentId }).toString()}`)}">${escapeHtml(entry.documentId)}</a>`;
  const fields = Object.entries(entry.fields)
    .map(([name, value]) => `${escapeHtml(name)}: ${escapeHtml(value === null ? 'none' : typeof value === 'string' ? value : JSON.stringify(value))}`)
    .join('<br>');
  return `<tr>
  <td>${escapeHtml(entry.id)}</td>
  <td>${escapeHtml(entry.recordedAt.toISOString().replace('T', ' ').slice(0, 19))}</td>
  <td>${JOURNAL_CATEGORY_NAMES[entry.category]}</td>
  <td>${escapeHtml(entry.message)}</td>
  <td>${document}</td>
  <td>${entry.people.map(renderJournalPerson).join('<br>')}</td>
  <td>${fields}</td>
</tr>`;
}

// A person as the portal knew them, else by their identifier.
function renderJournalPerson(person: JournalPerson): string {
  const email = person.email === null ? '' : ` <${person.email}>`;
  return `${escapeHtml(`${person.name ?? person.id}${email}`)} (${escapeHtml(person.role)})`;
}

export function renderMessagePage(title: string, message: string): string {
  return page(
    title,
    `<header><h1>DCS</h1></header>
<main>
  <h2>${escapeHtml(title)}</h2>
  <p>${escapeHtml(message)}</p>
  <p><a href="/">Back to the portal</a></p>
</main>`,
  );
}

// A page that says one thing, answered with that status.
export function sendMessagePage(reply: FastifyReply, status: number, title: string, message: string): FastifyReply {
  return reply.code(status).type('text/html; charset=utf-8').send(renderMessagePage(title, message));
}

// Whether a request comes from a browser that shows pages, rather than from
// a script, which reads JSON.
export function acceptsPage(request: FastifyRequest): boolean {
  return (request.headers.accept ?? '').includes('text/html');
}

// A workbook's page shows its screen marking above and below the editor,
// which ONLYOFFICE's spreadsheet editor leaves out on screen: the script fills
// the strips from the stored label, then from the panel's.
export function renderEditorPage(options: EditorPageOptions): string {
  const { screenMarking, notice, language } = options;
  const strip = screenMarking === null ? '' : '<div class="screen-marking" data-testid="screen-marking"></div>';
  const initialMarking =
    screenMarking === null ? '' : `\n  <script type="application/json" id="screen-marking">${serializeForScript(screenMarking.initial)}</script>`;
  const classes = [...(screenMarking === null ? [] : ['screen-marked']), ...(notice === null ? [] : ['with-notice'])];
  const noticeLine = notice === null ? '' : `<p class="editor-notice" role="status" lang="${language}" data-testid="editor-notice">${escapeHtml(EDITOR_NOTICES[language][notice])}</p>\n  `;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(options.title)}</title>
  <style>${EDITOR_PAGE_STYLE}</style>
</head>
<body${classes.length === 0 ? '' : ` class="${classes.join(' ')}"`}>
  ${noticeLine}${strip}
  <div id="editor"></div>
  ${strip}
  <script type="application/json" id="editor-config">${serializeForScript(options.editorConfig)}</script>${initialMarking}
  <script src="${escapeHtml(options.apiScriptUrl)}"></script>
  <script src="/static/editor.js"></script>
</body>
</html>`;
}

// What a portion page shows: one protected portion of a stored document,
// read outside the editor.
export interface PortionPageOptions {
  document: StoredDocument;
  portionId: string;
  // The OpenTDF platform that the page's script asks for the portion's key.
  opentdfUrl: string;
  // Whether the page's script refuses to copy the portion's text out.
  copyGuard: boolean;
  // The editor's language, which the page and its script speak.
  language: EditorLanguage;
}

interface HeaderTexts {
  clearances: string;
  missions: string;
  journal: string;
  signedInAs: string;
  signOut: string;
}

// The portal's pages are in English; a portion page, read from a document,
// speaks the editor's language, and so does its header.
const HEADER_TEXTS: Record<EditorLanguage, HeaderTexts> = {
  en: { clearances: 'Clearances', missions: 'Missions', journal: 'Journal', signedInAs: 'Signed in as', signOut: 'Sign out' },
  fr: { clearances: 'Habilitations', missions: 'Missions', journal: 'Journal', signedInAs: 'Session ouverte par', signOut: 'Se déconnecter' },
};

const PORTION_PAGE_TEXTS: Record<EditorLanguage, { title: string; description: (fileName: string) => string }> = {
  en: {
    title: 'Protected portion',
    description: (fileName) => `A portion of ${fileName}. This page shows it as the platform stores it now: a copy of the document you hold may differ.`,
  },
  fr: {
    title: 'Portion protégée',
    description: (fileName) =>
      `Une portion de ${fileName}. Cette page la montre telle que la plateforme la stocke maintenant : une copie du document que vous détenez peut différer.`,
  },
};

// The page's script comes from the plugin's build: it reads the portion's
// part as the platform stores it, and opens its envelope in the reader's
// browser, as the panel does. What it shows comes after the page, and screen
// readers announce it; it speaks the language of the page's root element.
export function renderPortionPage(user: UserIdentity, options: PortionPageOptions): string {
  const texts = PORTION_PAGE_TEXTS[options.language];
  return page(
    texts.title,
    `${renderHeader(user, options.language)}
<main>
  <h2>${escapeHtml(texts.title)}</h2>
  <p>${texts.description(escapeHtml(options.document.fileName))}</p>
  <div id="portion" class="portion" aria-live="polite" data-document="${escapeHtml(options.document.id)}" data-portion="${escapeHtml(options.portionId)}" data-opentdf="${escapeHtml(options.opentdfUrl)}" data-copy-guard="${options.copyGuard ? 'true' : 'false'}"></div>
  <script type="module" src="/plugin/portion.js"></script>
</main>`,
    null,
    options.language,
  );
}

function renderHeader(user: UserIdentity, language: EditorLanguage = 'en'): string {
  const texts = HEADER_TEXTS[language];
  return `<header>
  <h1><a href="/">DCS</a></h1>
  ${isAdministrator(user) ? `<a href="/admin/clearances">${texts.clearances}</a> <a href="/admin/missions">${texts.missions}</a> <a href="/admin/journal">${texts.journal}</a>` : ''}
  <span>${texts.signedInAs} ${escapeHtml(user.name)}</span>
  <form method="post" action="/auth/logout"><button type="submit">${texts.signOut}</button></form>
</header>`;
}

function page(title: string, body: string, refreshSeconds: number | null = null, language: EditorLanguage = 'en'): string {
  return `<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8">${refreshSeconds === null ? '' : `\n  <meta http-equiv="refresh" content="${refreshSeconds}">`}
  <title>${escapeHtml(title)} - DCS</title>
  <style>${STYLE}</style>
</head>
<body>${body}</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// JSON embedded in a script element must not be able to close that element.
function serializeForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}
