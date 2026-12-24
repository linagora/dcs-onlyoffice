import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { receptionAlternative, releaseAlternative, releaseTargets } from '../src/alternative-labels.ts';
import type { Label } from '../src/labels.ts';
import type { SecurityPolicy } from '../src/spif/model.ts';
import { loadPolicies } from '../src/spif/reader.ts';
import { folderWithEquivalences } from './equivalence-policies.ts';

// A label of HOMELAND (fixtures/equivalences), its categories by tag set.
function homelandLabel(classification: string, categories: Record<string, string[]> = {}): Label {
  const types: Record<string, Label['categories'][number]['type']> = { 'Special Handling': 'RESTRICTIVE', 'Releasable To': 'PERMISSIVE', Composition: 'INFORMATIVE' };
  return { policy: 'HOMELAND', classification, categories: Object.entries(categories).map(([tagSet, values]) => ({ tagSet, type: types[tagSet] ?? 'INFORMATIVE', values })) };
}

// The nation's and the league's policies, loaded from that folder.
async function bothPolicies(folder?: Promise<string>): Promise<{ homeland: SecurityPolicy; league: SecurityPolicy }> {
  const policies = await loadPolicies(await (folder ?? folderWithEquivalences()));
  const named = (name: string): SecurityPolicy => {
    const policy = policies.find((loaded) => loaded.name === name);
    assert.ok(policy !== undefined, `${name} is loaded`);
    return policy;
  };
  return { homeland: named('HOMELAND'), league: named('LEAGUE') };
}

describe('the alternative label of a release', () => {
  it('gives a label the equivalents that the SPIF of its policy declares toward the policy released under, applied at origination', async () => {
    const { homeland, league } = await bothPolicies();

    const released = releaseAlternative(homeland, league)(homelandLabel('CONFIDENTIAL', { 'Special Handling': ['CRYPTO', 'EYES ONLY'], 'Releasable To': ['LEAGUE'] }));

    assert.deepEqual(released, {
      ok: true,
      label: {
        policy: 'LEAGUE',
        classification: 'LEAGUE CONFIDENTIAL',
        categories: [
          { tagSet: 'Special Handling', type: 'RESTRICTIVE', values: ['CRYPTO', 'EYES ONLY'] },
          { tagSet: 'Releasable To', type: 'PERMISSIVE', values: ['LEAGUE'] },
        ],
      },
    });
  });

  it('refuses a label that holds values without an equivalent applied at origination, and names them', async () => {
    const { homeland, league } = await bothPolicies();

    // SECRET and XHM are equivalent to the league's at reception only; XAB is
    // equivalent to nothing.
    assert.deepEqual(releaseAlternative(homeland, league)(homelandLabel('SECRET', { 'Releasable To': ['LEAGUE', 'XHM', 'XAB'] })), {
      ok: false,
      refusal: { reason: 'no-equivalent', values: ['SECRET', 'Releasable To:XHM', 'Releasable To:XAB'] },
    });
  });

  it('adds the categories that the equivalence of its classification requires of the alternative label (ADatP-4774.1 Tables 7 and 8)', async () => {
    const { homeland, league } = await bothPolicies();

    // RESTRICTED is equivalent to LEAGUE RESTRICTED releasable to the league.
    const released = releaseAlternative(homeland, league)(homelandLabel('RESTRICTED', { 'Special Handling': ['CRYPTO'] }));

    assert.deepEqual(released, {
      ok: true,
      label: {
        policy: 'LEAGUE',
        classification: 'LEAGUE RESTRICTED',
        categories: [
          { tagSet: 'Special Handling', type: 'RESTRICTIVE', values: ['CRYPTO'] },
          { tagSet: 'Releasable To', type: 'PERMISSIVE', values: ['LEAGUE'] },
        ],
      },
    });
  });

  it('refuses a label that does not make the choice an equivalence leaves among the categories it requires, and names them', async () => {
    // RESTRICTED is equivalent to LEAGUE RESTRICTED released to anyone of the
    // league's Releasable To.
    const anyRelease = (spif: string): string =>
      spif.replace('<spif:categoryGroup tagSetRef="Releasable To" tagType="enumerated" enumType="permissive" lacv="1"/>', '<spif:categoryGroup tagSetRef="Releasable To" tagType="enumerated" enumType="permissive"/>');
    const { homeland, league } = await bothPolicies(folderWithEquivalences({ homeland: anyRelease }));
    const release = releaseAlternative(homeland, league);

    assert.deepEqual(release(homelandLabel('RESTRICTED', { 'Special Handling': ['CRYPTO'] })), {
      ok: false,
      refusal: { reason: 'unmade-choice', choices: ['Releasable To:LEAGUE', 'Releasable To:XHM', 'Releasable To:XAB'] },
    });
    assert.equal(release(homelandLabel('RESTRICTED', { 'Releasable To': ['LEAGUE'] })).ok, true);
  });

  it('leaves out a category value whose equivalence discards it', async () => {
    const discardingXab = (spif: string): string =>
      spif.replace(
        '<spif:tagCategory name="XAB" lacv="3"/>',
        '<spif:tagCategory name="XAB" lacv="3">\n          <spif:equivalentSecCategoryTag policyRef="LEAGUE" tagSetId="2.25.251723226071083664635429650629674350582.2"\n              tagType="enumerated" enumType="permissive" lacv="3" applied="encrypt" action="discard"/>\n        </spif:tagCategory>',
      );
    const { homeland, league } = await bothPolicies(folderWithEquivalences({ homeland: discardingXab }));

    assert.deepEqual(releaseAlternative(homeland, league)(homelandLabel('OPEN', { 'Releasable To': ['LEAGUE', 'XAB'] })), {
      ok: true,
      label: { policy: 'LEAGUE', classification: 'LEAGUE UNCLASSIFIED', categories: [{ tagSet: 'Releasable To', type: 'PERMISSIVE', values: ['LEAGUE'] }] },
    });
  });
});

describe('the policies a document may be released under', () => {
  it('are, outside missions, the policies loaded toward which the SPIF of its policy declares equivalences', async () => {
    const { homeland, league } = await bothPolicies();
    const outsideMissions = { governing: homeland, missionReleasePolicies: null };

    assert.deepEqual(releaseTargets([homeland, league], homeland, outsideMissions), [league]);
    // The league's SPIF declares no equivalence.
    assert.deepEqual(releaseTargets([homeland, league], league, outsideMissions), []);
    assert.deepEqual(releaseTargets([homeland], homeland, outsideMissions), []);
  });

  it('are, in a mission space, the policies its profile designates besides the governing one', async () => {
    const { homeland, league } = await bothPolicies();

    assert.deepEqual(releaseTargets([homeland, league], homeland, { governing: homeland, missionReleasePolicies: [league] }), [league]);
    assert.deepEqual(releaseTargets([homeland, league], homeland, { governing: homeland, missionReleasePolicies: [] }), []);
  });

  it('never hold the policy that governs the place, under which readers get an alternative label of their own', async () => {
    const { homeland, league } = await bothPolicies();

    assert.deepEqual(releaseTargets([homeland, league], homeland, { governing: league, missionReleasePolicies: null }), []);
  });
});

describe('the alternative label of an upload under the policy that governs its place', () => {
  // A label of LEAGUE (fixtures/equivalences), its categories by tag set.
  function leagueLabel(classification: string, categories: Record<string, string[]> = {}): Label {
    return { ...homelandLabel(classification, categories), policy: 'LEAGUE' };
  }

  it('reads a label as the SPIF of the governing policy reads it at reception, as derived clearances do', async () => {
    const { homeland, league } = await bothPolicies();

    const read = receptionAlternative(homeland, league)(leagueLabel('LEAGUE RESTRICTED', { 'Special Handling': ['CRYPTO'], 'Releasable To': ['LEAGUE', 'XHM'] }));

    assert.deepEqual(read, {
      ok: true,
      label: {
        policy: 'HOMELAND',
        classification: 'RESTRICTED',
        categories: [
          { tagSet: 'Special Handling', type: 'RESTRICTIVE', values: ['CRYPTO'] },
          { tagSet: 'Releasable To', type: 'PERMISSIVE', values: ['LEAGUE', 'XHM'] },
        ],
      },
    });
  });

  it('gives no alternative label to a label that holds values without an equivalent at reception, and names them', async () => {
    const { homeland, league } = await bothPolicies();
    const read = receptionAlternative(homeland, league);

    // LEAGUE CONFIDENTIAL and EYES ONLY are equivalent to the nation's at
    // origination only, and XAB to nothing; LEAGUE RESTRICTED reads as
    // RESTRICTED only for a label releasable to the league.
    assert.deepEqual(read(leagueLabel('LEAGUE CONFIDENTIAL', { 'Special Handling': ['EYES ONLY'], 'Releasable To': ['XAB'] })), {
      ok: false,
      refusal: { reason: 'no-equivalent', values: ['LEAGUE CONFIDENTIAL', 'Special Handling:EYES ONLY', 'Releasable To:XAB'] },
    });
    assert.deepEqual(read(leagueLabel('LEAGUE RESTRICTED', { 'Releasable To': ['XHM'] })), { ok: false, refusal: { reason: 'no-equivalent', values: ['LEAGUE RESTRICTED'] } });
  });
});
