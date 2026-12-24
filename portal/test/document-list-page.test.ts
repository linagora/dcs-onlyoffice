import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserIdentity } from '../src/auth/sessions.ts';
import type { DocumentDecision } from '../src/document-access.ts';
import type { StoredDocument } from '../src/documents.ts';
import type { JournalPage } from '../src/journal.ts';
import { type ListedDocument, type MissionSpace, renderDocumentListPage, renderJournalPage, renderReleasePage, type UploadForm } from '../src/pages.ts';

// A member of the Northwind exercise, as the portal's sign-in names them.
const ALICE: UserIdentity = {
  issuer: 'https://idp.dcs.test/',
  id: 'alice',
  name: 'Alice Martin',
  email: 'alice.martin@dcs.test',
  username: 'alice',
  groups: [],
  administrator: false,
};

const OPEN: DocumentDecision = { open: true };
const RESTRICTED: DocumentDecision = { open: false, reason: 'clearance', marking: { text: 'RESTRICTED / SOUTHERN CROSS 27', color: null } };
const TEMPLATES = [{ id: 'exercise-northwind', format: 'docx' as const, fileName: 'exercise-northwind.docx' }];
const UPLOAD: UploadForm = { limitMegabytes: 20, opentdfUrl: 'https://opentdf.dcs.test' };
const NORTHWIND: MissionSpace = { id: 'northwind', name: 'Fictional Northwind exercise' };

function stored(id: string, mission: string | null, releases: readonly string[] = []): StoredDocument {
  return { id, format: 'docx', fileName: `${id}.docx`, filePath: `/documents/${id}.docx`, key: `${id}-0-1`, latestSignature: null, mission, releases };
}

function listed(id: string, mission: string | null, decision: DocumentDecision = OPEN, releases: readonly string[] = []): ListedDocument {
  return { document: stored(id, mission, releases), decision };
}

function page(documents: ListedDocument[], spaces: MissionSpace[] | null): string {
  return renderDocumentListPage(ALICE, documents, TEMPLATES, UPLOAD, spaces, { sealedCopyExport: false });
}

// The HTML of an element of the page that its opening tag starts, up to the
// closing tag that ends it, which must not nest an element of its kind.
function section(html: string, opening: string): string {
  const start = html.indexOf(opening);
  assert.notEqual(start, -1, `No ${opening} in the page`);
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

describe('the document list', () => {
  it('shows each space of an open mission with its documents, and the documents outside any mission apart', () => {
    const html = page([listed('briefing-0001', 'northwind'), listed('notes-0002', null)], [NORTHWIND]);

    const space = section(html, '<section class="mission-space" data-mission="northwind"');
    assert.match(space, /<h3 id="space-1">Fictional Northwind exercise<\/h3>/);
    assert.match(space, /<a href="\/documents\/briefing-0001\/edit">briefing-0001\.docx<\/a>/);
    assert.doesNotMatch(space, /notes-0002/);
    assert.match(space, /<input type="hidden" name="mission" value="northwind">\s*<input type="hidden" name="template" value="exercise-northwind">/);
    assert.match(space, /<form class="upload"[^>]*>\s*<input type="hidden" name="mission" value="northwind">/);
    assert.match(space, /<div class="upload-label"><\/div>/);

    const outside = section(html, '<section class="outside-missions"');
    assert.match(outside, /<h2 id="outside-missions">Documents outside any mission<\/h2>/);
    assert.match(outside, /<a href="\/documents\/notes-0002\/edit">notes-0002\.docx<\/a>/);
    assert.doesNotMatch(outside, /briefing-0001|name="mission"/);
    assert.equal(html.match(/<script type="module" src="\/plugin\/upload\.js"><\/script>/g)?.length, 1);
  });

  it('lists the documents of a mission that is no longer open apart, to be read only, without templates or upload', () => {
    const html = page([listed('report-0003', 'southern-cross'), listed('notes-0002', null)], []);

    const closed = section(html, '<section class="closed-missions"');
    assert.match(closed, /<h2 id="closed-missions">Missions that are no longer open<\/h2>\s*<h3>southern-cross<\/h3>/);
    assert.match(closed, /<a href="\/documents\/report-0003\/view">report-0003\.docx<\/a>/);
    assert.doesNotMatch(closed, /\/edit"|<form/);
    assert.match(section(html, '<section class="outside-missions"'), /<h2 id="outside-missions">Documents outside any mission<\/h2>/);
    assert.doesNotMatch(html, /Mission spaces/);
  });

  it("lists a document of a mission whose space the person does not see as a restricted row, with the documents outside any mission", () => {
    const html = page([listed('plan-0004', 'southern-cross', RESTRICTED)], [NORTHWIND]);

    assert.match(section(html, '<section class="outside-missions"'), /<tr class="restricted-document">\s*<td colspan="2">Restricted document: <span class="marking"[^>]*>RESTRICTED \/ SOUTHERN CROSS 27<\/span><\/td>/);
    assert.doesNotMatch(html, /plan-0004|closed-missions/);
  });

  it('lists the documents as before when the person sees no mission', () => {
    const html = page([listed('notes-0002', null)], []);

    assert.match(html, /<h2 id="outside-missions">Documents<\/h2>/);
    assert.doesNotMatch(html, /Mission spaces|mission-space|closed-missions|name="mission"/);
  });

  it('offers to release each document that may be modified under another policy, and to end each of its releases', () => {
    const html = page([listed('notes-0002', null, OPEN, ['DEMO-ALLIANCE']), listed('report-0003', 'southern-cross', OPEN, ['DEMO-ALLIANCE'])], []);

    const outside = section(html, '<section class="outside-missions"');
    assert.match(outside, /<a href="\/documents\/notes-0002\/release" aria-label="Release notes-0002\.docx under another policy">Release under…<\/a>/);
    assert.match(
      outside,
      /<form class="release-end" method="post" action="\/documents\/notes-0002\/releases\/end">\s*<input type="hidden" name="policy" value="DEMO-ALLIANCE">\s*<button type="submit" aria-label="End the release of notes-0002\.docx under DEMO-ALLIANCE">End release under DEMO-ALLIANCE<\/button>\s*<\/form>/,
    );
    // A document of a mission that is no longer open is read only.
    assert.doesNotMatch(section(html, '<section class="closed-missions"'), /release/i);
  });

  it("says the spaces cannot be shown, and lists the missions' documents as restricted rows outside any mission, when the policy service cannot tell which missions are open", () => {
    const html = page([listed('briefing-0001', 'northwind'), listed('plan-0004', 'southern-cross', RESTRICTED), listed('notes-0002', null)], null);

    assert.match(html, /The mission spaces cannot be shown: the policy service cannot tell which missions are open to you\. Try again later\./);
    const outside = section(html, '<section class="outside-missions"');
    assert.match(outside, /<a href="\/documents\/notes-0002\/edit">notes-0002\.docx<\/a>/);
    assert.deepEqual(outside.match(/<tr class="restricted-document">\s*<td colspan="2">Restricted document: .*?<\/td>/g), [
      '<tr class="restricted-document">\n  <td colspan="2">Restricted document: <span class="marking">RESTRICTED / SOUTHERN CROSS 27</span></td>',
      '<tr class="restricted-document">\n  <td colspan="2">Restricted document: <span class="marking">access cannot be checked right now</span></td>',
    ]);
    assert.doesNotMatch(html, /briefing-0001|plan-0004|closed-missions/);
  });
});

describe('the release page of a document', () => {
  it('offers the policies its place lets it be released under, besides those it is released under, which it lists with a way to end each', () => {
    const html = renderReleasePage(ALICE, { document: stored('notes-0002', null, ['DEMO-ALLIANCE']), targets: ['DEMO-ALLIANCE', 'DEMO-NATION'], notice: null });

    assert.match(html, /<h2>Release notes-0002\.docx<\/h2>/);
    assert.match(html, /<li>DEMO-ALLIANCE\s*<form class="release-end" method="post" action="\/documents\/notes-0002\/releases\/end">/);
    assert.match(
      html,
      /<form class="release" method="post" action="\/documents\/notes-0002\/releases">\s*<label>Policy <select name="policy" required><option value="DEMO-NATION">DEMO-NATION<\/option><\/select><\/label>\s*<button type="submit">Release<\/button>\s*<\/form>/,
    );
    assert.match(html, /<a href="\/">Back to the documents<\/a>/);
  });

  it('says why a release was refused, and when its place lets the document be released under no other policy', () => {
    const html = renderReleasePage(ALICE, {
      document: stored('notes-0002', null),
      targets: [],
      notice: { kind: 'error', text: 'These values have no equivalent under that policy: Releasable To:FRA.' },
    });

    assert.match(html, /<p class="notice error" role="alert">These values have no equivalent under that policy: Releasable To:FRA\.<\/p>/);
    assert.match(html, /<p>Its place lets it be released under no other policy\.<\/p>/);
    assert.doesNotMatch(html, /<form class="release"/);
    assert.match(html, /<p>It is released under no other policy\.<\/p>/);
  });

  it('says when the policies it may be released under cannot be told', () => {
    const html = renderReleasePage(ALICE, { document: stored('notes-0002', null), targets: null, notice: null });

    assert.match(html, /The policies this document may be released under cannot be told right now\. Try again later\./);
  });
});

describe('the journal page', () => {
  it('lets administrators filter the releases', () => {
    const journal: JournalPage = { entries: [], older: null };
    const html = renderJournalPage({ ...ALICE, administrator: true }, { document: '', person: '', from: '', through: '', category: 'release', before: '' }, journal);

    assert.match(html, /<option value="release" selected>Release<\/option>/);
    assert.match(html, /every release of a document under another policy, refused or ended/);
  });
});
