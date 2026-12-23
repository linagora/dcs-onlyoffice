import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearanceDerivation, type HeldClearance } from '../src/directory/derived-clearance.ts';
import { loadPolicies } from '../src/spif/reader.ts';
import { folderWithEquivalences } from './equivalence-policies.ts';

const PERIOD = { validFrom: new Date('2026-03-01T00:00:00Z'), validUntil: new Date('2031-03-01T00:00:00Z') };

// A clearance held under a policy, each category as "<tag set>:<category>".
function held(policy: string, classification: string, categories: string[] = []): HeldClearance {
  return {
    policy,
    classification,
    categories: categories.map((text) => {
      const [tagSet = '', name = ''] = text.split(':');
      return { tagSet, name };
    }),
    ...PERIOD,
  };
}

describe('the clearances derived through equivalences', () => {
  it('derives under the league the classification and the values that the nation reads at reception as those of a clearance held under it', async () => {
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences()));

    assert.deepEqual(derive([held('HOMELAND', 'RESTRICTED', ['Special Handling:CRYPTO', 'Releasable To:LEAGUE'])]), [
      {
        policy: 'LEAGUE',
        derivedFrom: 'HOMELAND',
        classification: 'LEAGUE RESTRICTED',
        categories: [
          { tagSet: 'Special Handling', name: 'CRYPTO' },
          { tagSet: 'Releasable To', name: 'LEAGUE' },
        ],
        ...PERIOD,
      },
    ]);
  });

  it('derives nothing from an equivalence applied at origination only', async () => {
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences()));

    // CONFIDENTIAL and EYES ONLY are equivalent to the league's at origination
    // only: the highest classification read at reception at or below
    // CONFIDENTIAL is LEAGUE RESTRICTED.
    const [derived] = derive([held('HOMELAND', 'CONFIDENTIAL', ['Special Handling:EYES ONLY', 'Releasable To:LEAGUE'])]);
    assert.equal(derived?.classification, 'LEAGUE RESTRICTED');
    assert.deepEqual(derived?.categories, [{ tagSet: 'Releasable To', name: 'LEAGUE' }]);
  });

  it('derives a classification only when the categories derived hold those its equivalence requires of the label', async () => {
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences()));

    // LEAGUE RESTRICTED reads as RESTRICTED for a label releasable to the
    // league: released to XHM alone, the clearance derives the classification
    // below.
    const [derived] = derive([held('HOMELAND', 'RESTRICTED', ['Releasable To:XHM'])]);
    assert.equal(derived?.classification, 'LEAGUE UNCLASSIFIED');
    assert.deepEqual(derived?.categories, [{ tagSet: 'Releasable To', name: 'XHM' }]);
  });

  it('derives the highest classification read at or below the one held, which holds the classifications below it', async () => {
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences()));

    assert.equal(derive([held('HOMELAND', 'SECRET', ['Releasable To:LEAGUE'])])[0]?.classification, 'LEAGUE SECRET');
    assert.equal(derive([held('HOMELAND', 'OPEN')])[0]?.classification, 'LEAGUE UNCLASSIFIED');
  });

  it('derives nothing under a policy the person holds a clearance under, even one no longer valid', async () => {
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences()));
    const ended = { ...held('LEAGUE', 'LEAGUE UNCLASSIFIED'), validFrom: new Date('2024-01-01T00:00:00Z'), validUntil: new Date('2025-01-01T00:00:00Z') };

    assert.deepEqual(derive([held('HOMELAND', 'SECRET', ['Releasable To:LEAGUE']), ended]), []);
  });

  it('derives nothing under a policy that is not loaded', async () => {
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences({ league: null })));

    assert.deepEqual(derive([held('HOMELAND', 'SECRET', ['Releasable To:LEAGUE'])]), []);
  });

  it('reads a classification that several of the nation are equivalent to as the highest of them', async () => {
    // RESTRICTED is equivalent to LEAGUE UNCLASSIFIED too, which then reads as
    // RESTRICTED: OPEN no longer derives it.
    const both = '<spif:equivalentClassification policyRef="LEAGUE" lacv="1" applied="both"/>';
    const policies = await loadPolicies(
      await folderWithEquivalences({ homeland: (spif) => spif.replace('<spif:equivalentClassification policyRef="LEAGUE" lacv="2"', `${both}\n      $&`) }),
    );

    assert.deepEqual(clearanceDerivation(policies)([held('HOMELAND', 'OPEN')]), []);
    assert.equal(clearanceDerivation(policies)([held('HOMELAND', 'RESTRICTED', ['Releasable To:LEAGUE'])])[0]?.classification, 'LEAGUE RESTRICTED');
  });

  it('derives nothing when the categories derived do not hold those the equivalent policy requires of every label', async () => {
    const requiringCrypto = (spif: string): string =>
      spif.replace(
        /(<spif:equivalentPolicy name="LEAGUE" id="[\d.]+")\/>/,
        '$1>\n      <spif:requiredCategory operation="all">\n        <spif:categoryGroup tagSetRef="Special Handling" tagType="enumerated" enumType="restrictive" lacv="1"/>\n      </spif:requiredCategory>\n    </spif:equivalentPolicy>',
      );
    const derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences({ homeland: requiringCrypto })));

    assert.deepEqual(derive([held('HOMELAND', 'SECRET', ['Releasable To:LEAGUE'])]), []);
    assert.equal(derive([held('HOMELAND', 'SECRET', ['Special Handling:CRYPTO', 'Releasable To:LEAGUE'])])[0]?.classification, 'LEAGUE SECRET');
  });
});

describe('the equivalences between the policies loaded', () => {
  const refusal = async (homeland: (spif: string) => string, reason: RegExp): Promise<void> => {
    await assert.rejects(loadPolicies(await folderWithEquivalences({ homeland })), (error: unknown) => error instanceof Error && reason.test(error.message));
  };

  it('stop the service when one names a classification that the policy loaded does not have', async () => {
    await refusal(
      (spif) => spif.replace('policyRef="LEAGUE" lacv="1" applied="both"', 'policyRef="LEAGUE" lacv="9" applied="both"'),
      /^homeland\.spif\.xml: classification OPEN is equivalent to classification 9 of LEAGUE, which it does not have$/,
    );
  });

  it('stop the service when one names a category that the policy loaded does not have', async () => {
    await refusal(
      (spif) => spif.replace('enumType="permissive" lacv="2" applied="decrypt"', 'enumType="permissive" lacv="7" applied="decrypt"'),
      /^homeland\.spif\.xml: category Releasable To:XHM is equivalent to category 7 of LEAGUE's Releasable To, which it does not have$/,
    );
    await refusal(
      (spif) => spif.replace('tagSetId="2.25.251723226071083664635429650629674350582.1"', 'tagSetId="2.25.251723226071083664635429650629674350582.9"'),
      /tag set 2\.25\.251723226071083664635429650629674350582\.9, which LEAGUE does not have$/,
    );
  });

  it('stop the service when one requires a category that the policy loaded does not have', async () => {
    await refusal(
      (spif) => spif.replace('<spif:categoryGroup tagSetRef="Releasable To"', '<spif:categoryGroup tagSetRef="Caveats"'),
      /^homeland\.spif\.xml: the equivalent of classification RESTRICTED under LEAGUE requires a category of tag set Caveats, which LEAGUE does not have$/,
    );
  });

  it('stop the service when the classifications they read at reception come in another order', async () => {
    // LEAGUE UNCLASSIFIED would read as RESTRICTED, and LEAGUE RESTRICTED as
    // OPEN: deriving LEAGUE RESTRICTED from OPEN would hold the classification
    // below it, which reads as RESTRICTED.
    const swapped = (spif: string): string =>
      spif
        .replace('policyRef="LEAGUE" lacv="1" applied="both"', 'policyRef="LEAGUE" lacv="X" applied="both"')
        .replace('<spif:equivalentClassification policyRef="LEAGUE" lacv="2" applied="both">', '<spif:equivalentClassification policyRef="LEAGUE" lacv="1" applied="both">')
        .replace('lacv="X"', 'lacv="2"');
    await refusal(swapped, /^homeland\.spif\.xml: LEAGUE's LEAGUE UNCLASSIFIED reads as RESTRICTED, above OPEN, as which its higher LEAGUE RESTRICTED reads$/);
  });

  it('stop the service when the classifications they give a label issued come in another order', async () => {
    // CONFIDENTIAL would be equivalent to LEAGUE UNCLASSIFIED when a label is
    // issued, below LEAGUE RESTRICTED, to which the lower RESTRICTED is.
    await refusal(
      (spif) => spif.replace('policyRef="LEAGUE" lacv="3" applied="encrypt"', 'policyRef="LEAGUE" lacv="1" applied="encrypt"'),
      /^homeland\.spif\.xml: classification RESTRICTED is equivalent to LEAGUE's LEAGUE RESTRICTED when a label is issued, above LEAGUE UNCLASSIFIED, to which its higher CONFIDENTIAL is then$/,
    );
  });

  it('stop the service when one reads at reception a category of the other type', async () => {
    const cryptoAsRelease = (spif: string): string =>
      spif.replace(
        'tagSetId="2.25.251723226071083664635429650629674350582.1"\n              tagType="enumerated" enumType="restrictive" lacv="1" applied="both"',
        'tagSetId="2.25.251723226071083664635429650629674350582.2"\n              tagType="enumerated" enumType="permissive" lacv="3" applied="both"',
      );
    await refusal(cryptoAsRelease, /^homeland\.spif\.xml: category Special Handling:CRYPTO, restrictive, reads LEAGUE's permissive Releasable To:XAB at reception$/);
  });

  it('stop the service when one gives the category it is equivalent to another type than its own', async () => {
    await refusal(
      (spif) => spif.replace('enumType="restrictive" lacv="2" applied="encrypt"', 'enumType="permissive" lacv="2" applied="encrypt"'),
      /^homeland\.spif\.xml: category Special Handling:EYES ONLY is equivalent to LEAGUE's Special Handling:EYES ONLY as a permissive category, which it is not$/,
    );
  });

  it('stop the service when one refers to a policy that the SPIF does not declare, even one not loaded', async () => {
    await assert.rejects(
      loadPolicies(await folderWithEquivalences({ homeland: (spif) => spif.replace('policyRef="LEAGUE" lacv="4"', 'policyRef="ENTENTE" lacv="4"'), league: null })),
      /^Error: homeland\.spif\.xml: classification SECRET has an equivalent under ENTENTE, which the SPIF does not declare among its equivalent policies$/,
    );
  });

  it('stop the service when the policy loaded under that name has another OID', async () => {
    await refusal(
      (spif) => spif.replace('<spif:equivalentPolicy name="LEAGUE" id="2.25.251723226071083664635429650629674350582"', '<spif:equivalentPolicy name="LEAGUE" id="2.25.1"'),
      /^homeland\.spif\.xml: the equivalent policy LEAGUE \(2\.25\.1\) is not policy LEAGUE \(2\.25\.251723226071083664635429650629674350582\), loaded from league\.spif\.xml$/,
    );
  });
});
