import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserIdentity } from '../src/auth/sessions.ts';
import { renderMissionsPage } from '../src/pages.ts';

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

const NO_NOTICE = { saved: null, error: null };

describe('the Missions page', () => {
  it('lists the missions without a profile in force, with their version and the reason, and counts those it does not show', () => {
    const html = renderMissionsPage(
      ALICE,
      {
        profiles: [],
        withoutProfile: [{ mission: 'northwind', version: 3, reason: 'The policy DEMO-NATION (2.25.1) is loaded with version 4, where the profile designates version <3>' }],
        hidden: 2,
      },
      NO_NOTICE,
    );

    assert.match(html, /<h3>Missions without a profile in force<\/h3>/);
    assert.match(html, /<tr><td>northwind<\/td><td>3<\/td><td>The policy DEMO-NATION \(2\.25\.1\) is loaded with version 4, where the profile designates version &lt;3&gt;<\/td><\/tr>/);
    assert.match(html, /<p>2 missions are not shown: your clearance does not allow the label of their profile, or the instance no longer loads the policy of that label\.<\/p>/);
    assert.doesNotMatch(html, /No mission has a profile in force/);
  });

  it('says no mission has a profile in force when it has none to show nor count', () => {
    const html = renderMissionsPage(ALICE, { profiles: [], withoutProfile: [], hidden: 0 }, NO_NOTICE);

    assert.match(html, /<p>No mission has a profile in force\.<\/p>/);
    assert.doesNotMatch(html, /Missions without a profile in force/);
  });
});
