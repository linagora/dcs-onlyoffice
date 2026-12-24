import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserIdentity } from '../src/auth/sessions.ts';
import type { JournalPage } from '../src/journal.ts';
import { renderJournalPage } from '../src/pages.ts';

// An administrator, as the portal's sign-in names them.
const ADMINISTRATOR: UserIdentity = {
  issuer: 'https://idp.dcs.test/',
  id: 'alice',
  name: 'Alice Martin',
  email: 'alice.martin@dcs.test',
  username: 'alice',
  groups: [],
  administrator: true,
};

describe('the journal page', () => {
  it('lets administrators filter the releases', () => {
    const journal: JournalPage = { entries: [], older: null };
    const html = renderJournalPage(ADMINISTRATOR, { document: '', person: '', from: '', through: '', category: 'release', before: '' }, journal);

    assert.match(html, /<option value="release" selected>Release<\/option>/);
    assert.match(html, /every release of a document under another policy, refused or ended/);
  });

  it('shows the entry that starts the chain, by the number that the verifier names entries by', () => {
    const journal: JournalPage = {
      entries: [
        { id: '4807', recordedAt: new Date('2026-12-24T18:30:15.250Z'), category: 'journal', message: 'Journal chain started', documentId: null, people: [], fields: {} },
      ],
      older: null,
    };
    const html = renderJournalPage(ADMINISTRATOR, { document: '', person: '', from: '', through: '', category: 'journal', before: '' }, journal);

    assert.match(html, /<option value="journal" selected>Journal<\/option>/);
    assert.match(html, /<th>Number<\/th><th>Time<\/th><th>Category<\/th><th>Entry<\/th>/);
    assert.match(html, /<td>4807<\/td>\s*<td>2026-12-24 18:30:15<\/td>\s*<td>Journal<\/td>\s*<td>Journal chain started<\/td>/);
  });
});
