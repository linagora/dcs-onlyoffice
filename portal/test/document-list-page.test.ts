import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserIdentity } from '../src/auth/sessions.ts';
import type { DocumentDecision } from '../src/document-access.ts';
import type { StoredDocument } from '../src/documents.ts';
import { type ListedDocument, type MissionSpace, renderDocumentListPage, type UploadForm } from '../src/pages.ts';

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
const UPLOAD: UploadForm = { labels: [{ code: 'DEMO-NATION:1', marking: { text: 'UNPROTECTED', color: null } }], limitMegabytes: 20, opentdfUrl: 'https://opentdf.dcs.test' };
const NORTHWIND: MissionSpace = {
  id: 'northwind',
  name: 'Fictional Northwind exercise',
  uploadLabels: [{ code: 'DEMO-NATION:1/1.2', marking: { text: 'UNPROTECTED / NORTHWIND 26', color: null } }],
};

function listed(id: string, mission: string | null, decision: DocumentDecision = OPEN): ListedDocument {
  const document: StoredDocument = { id, format: 'docx', fileName: `${id}.docx`, filePath: `/documents/${id}.docx`, key: `${id}-0-1`, latestSignature: null, mission };
  return { document, decision };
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
    assert.match(space, /<option value="DEMO-NATION:1\/1\.2">UNPROTECTED \/ NORTHWIND 26<\/option>/);
    assert.doesNotMatch(space, /value="DEMO-NATION:1"/);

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
