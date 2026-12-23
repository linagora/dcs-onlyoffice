import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserIdentity } from '../src/auth/sessions.ts';
import { type ClearanceChoices, type ClearanceEntry, type DerivedClearanceEntry, renderClearancesPage } from '../src/pages.ts';

// An administrator of the demo, as the portal's sign-in names them.
const ALICE: UserIdentity = {
  issuer: 'https://idp.dcs.test/',
  id: 'alice',
  name: 'Alice Martin',
  email: 'alice.martin@dcs.test',
  username: 'alice',
  groups: ['dcs-administrators'],
  administrator: true,
};

const PERIOD = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2036-01-01T00:00:00.000Z' };

function entry(id: string, fields: Partial<ClearanceEntry> & Pick<ClearanceEntry, 'email' | 'name' | 'policy' | 'classification'>): ClearanceEntry {
  return { id, issuer: ALICE.issuer, subject: null, nationality: null, categories: [], source: 'seed', ...PERIOD, ...fields };
}

// Alice holds a clearance under DEMO-FR alone, from which she derives one
// under DEMO-ALLIANCE; bob holds one under each; chloe's waits for chloe's
// first sign-in.
const ENTRIES = [
  entry('a1', { subject: 'alice', email: 'alice.martin@dcs.test', name: 'Alice Martin', nationality: 'FRA', policy: 'DEMO-FR', classification: 'DIFFUSION RESTREINTE' }),
  entry('b1', { subject: 'bob', email: 'bob.walker@dcs.test', name: 'Bob Walker', nationality: 'GBR', policy: 'DEMO-ALLIANCE', classification: 'ALLIANCE UNCLASSIFIED', source: 'administrator' }),
  entry('b2', { subject: 'bob', email: 'bob.walker@dcs.test', name: 'Bob Walker', nationality: 'GBR', policy: 'DEMO-FR', classification: 'DIFFUSION RESTREINTE' }),
  entry('c1', { email: 'chloe.bernard@dcs.test', name: 'Chloe Bernard', policy: 'DEMO-FR', classification: 'NON PROTEGE' }),
];
const DERIVED: DerivedClearanceEntry[] = [
  {
    issuer: ALICE.issuer,
    subject: 'alice',
    policy: 'DEMO-ALLIANCE',
    derivedFrom: 'DEMO-FR',
    classification: 'ALLIANCE RESTRICTED',
    categories: ['Releasable To:ALLIANCE'],
    ...PERIOD,
  },
];
const CHOICES = new Map<string, ClearanceChoices>([
  [
    'DEMO-FR',
    {
      classifications: [
        { name: 'NON PROTEGE', marking: 'NON PROTÉGÉ' },
        { name: 'DIFFUSION RESTREINTE', marking: 'DIFFUSION RESTREINTE' },
      ],
      categories: [{ name: 'Releasable To:NATO', marking: 'DIFFUSION OTAN' }],
    },
  ],
  [
    'DEMO-ALLIANCE',
    {
      classifications: [
        { name: 'ALLIANCE UNCLASSIFIED', marking: 'ALLIANCE UNCLASSIFIED' },
        { name: 'ALLIANCE RESTRICTED', marking: 'ALLIANCE RESTRICTED' },
      ],
      categories: [{ name: 'Releasable To:ALLIANCE', marking: 'RELEASABLE TO ALLIANCE' }],
    },
  ],
]);
const NO_NOTICE = { saved: null, removed: null, error: null };

// The rows of a person's group, and the names of the forms in it.
function groupOf(html: string, person: string): { rows: string[]; forms: string[] } {
  const literal = person.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const group = new RegExp(`<tbody aria-label="Clearances of ${literal}">([\\s\\S]*?)</tbody>`).exec(html)?.[1];
  assert.ok(group !== undefined, `a group for ${person}`);
  return {
    rows: group.split('<tr').slice(1),
    forms: [...group.matchAll(/<form [^>]*aria-label="([^"]+)"/g)].map((match) => match[1] ?? ''),
  };
}

describe('the Clearances page', () => {
  const html = renderClearancesPage(ALICE, { entries: ENTRIES, derived: DERIVED, policies: ['DEMO-ALLIANCE', 'DEMO-FR'] }, CHOICES, NO_NOTICE, '');

  it('groups the clearances of each person, those derived shown with the policy of the clearance they derive from, and changed by no form', () => {
    const alice = groupOf(html, 'Alice Martin (alice.martin@dcs.test)');

    assert.equal(alice.rows.length, 3);
    const derived = alice.rows.find((row) => row.includes('Derived from DEMO-FR'));
    assert.ok(derived !== undefined, 'a row for the derived clearance');
    assert.match(derived, /<td>DEMO-ALLIANCE<\/td>/);
    assert.match(derived, /ALLIANCE RESTRICTED/);
    assert.match(derived, /RELEASABLE TO ALLIANCE/);
    assert.match(derived, /Valid from 2026-01-01 through 2035-12-31/);
    assert.doesNotMatch(derived, /<form/);
  });

  it("offers to grant a person a clearance under each policy loaded they hold none under, from one of their entries, and to remove any of theirs but the last", () => {
    const alice = groupOf(html, 'Alice Martin (alice.martin@dcs.test)');
    const bob = groupOf(html, 'Bob Walker (bob.walker@dcs.test)');
    const chloe = groupOf(html, 'Chloe Bernard (chloe.bernard@dcs.test)');

    assert.deepEqual(alice.forms, ['Clearance of alice.martin@dcs.test under DEMO-FR', 'New clearance of alice.martin@dcs.test under DEMO-ALLIANCE']);
    assert.deepEqual(bob.forms, [
      'Clearance of bob.walker@dcs.test under DEMO-ALLIANCE',
      'Removal of the clearance of bob.walker@dcs.test under DEMO-ALLIANCE',
      'Clearance of bob.walker@dcs.test under DEMO-FR',
      'Removal of the clearance of bob.walker@dcs.test under DEMO-FR',
    ]);
    assert.deepEqual(chloe.forms, ['Clearance of chloe.bernard@dcs.test under DEMO-FR', 'New clearance of chloe.bernard@dcs.test under DEMO-ALLIANCE']);
    const addition = /<form [^>]*aria-label="New clearance of alice\.martin@dcs\.test under DEMO-ALLIANCE"[\s\S]*?<\/form>/.exec(html)?.[0] ?? '';
    assert.match(addition, /action="\/admin\/clearances\/new"/);
    assert.match(addition, /<input type="hidden" name="entry" value="a1">/);
    assert.match(addition, /<input type="hidden" name="policy" value="DEMO-ALLIANCE">/);
    assert.match(addition, /<option value="ALLIANCE RESTRICTED">ALLIANCE RESTRICTED<\/option>/);
    assert.match(addition, /value="Releasable To:ALLIANCE"> RELEASABLE TO ALLIANCE/);
  });

  it('says which clearance it removed', () => {
    const removed = renderClearancesPage(ALICE, { entries: ENTRIES, derived: [], policies: ['DEMO-FR'] }, CHOICES, { ...NO_NOTICE, removed: 'bob.walker@dcs.test' }, '');

    assert.match(removed, /<p class="notice" role="status">A clearance of bob\.walker@dcs\.test removed\.<\/p>/);
  });
});
