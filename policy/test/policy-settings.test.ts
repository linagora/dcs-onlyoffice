import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { asClient, policyServer } from './client.ts';
import { folderWithLargeSpif, LARGE_SETTINGS } from './large-policy.ts';

// A SPIF as issued, which carries none of the platform's extensions: the
// deployment gives its policy settings beside it.
const EXAMPLE_SPIF = path.join(import.meta.dirname, 'fixtures', 'example', 'example.spif.xml');
const EXAMPLE = { name: 'EXAMPLE', oid: '2.25.283505922519774543341581604402970826256' };
// A national policy whose tag sets are all restrictive or permissive.
const NATIONAL_SPIF = path.join(import.meta.dirname, 'fixtures', 'missions', 'national.spif.xml');

// A folder holding the EXAMPLE SPIF as issued, and the settings beside it
// when given.
async function folderWithIssuedSpif(settings: unknown): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'dcs-spif-'));
  await copyFile(EXAMPLE_SPIF, path.join(folder, 'example.spif.xml'));
  if (settings !== null) {
    await writeFile(path.join(folder, 'example.spif.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  }
  return folder;
}

const SETTINGS = {
  policy: EXAMPLE,
  attributeNamespace: 'example.fictional.test',
  rollupIndicator: { tagSet: 'Administrative', category: 'STAFF' },
};

// The namespace under which the policy service provisions EXAMPLE's
// attributes, loaded from the folder.
async function namespaceOf(folder: string): Promise<unknown> {
  const server = await policyServer({ spifDirectory: folder });
  try {
    const response = await server.inject({ headers: asClient, method: 'GET', url: '/policies/EXAMPLE/opentdf' });
    assert.equal(response.statusCode, 200);
    const state: unknown = response.json();
    return typeof state === 'object' && state !== null && 'namespace' in state ? state.namespace : null;
  } finally {
    await server.close();
  }
}

// The code of the document label that the clear-parts rule computes from
// the base label EXAMPLE:1, UNCLASSIFIED, and the portion EXAMPLE:2,
// RESTRICTED, which is more restrictive; Administrative is the informative
// tag set (arc 3), whose STAFF is 1 and MEDICAL 2.
async function documentLabelCode(folder: string): Promise<unknown> {
  const server = await policyServer({ spifDirectory: folder, rollupRule: 'clear-parts' });
  try {
    const response = await server.inject({
      headers: asClient,
      method: 'POST',
      url: '/policies/EXAMPLE/document-label',
      payload: { base: 'EXAMPLE:1', portions: ['EXAMPLE:2'] },
    });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    assert.ok(typeof body === 'object' && body !== null && 'label' in body && typeof body.label === 'object' && body.label !== null && 'code' in body.label);
    return body.label.code;
  } finally {
    await server.close();
  }
}

describe('policy settings beside a SPIF', () => {
  // Names follow ADR 0003: the classification is a hierarchy, highest value
  // first, a restrictive tag set an all-of attribute, a permissive one an
  // any-of attribute, an informative one nothing.
  it("provisions the attributes of a SPIF as issued under the namespace that its policy's settings give", async () => {
    const server = await policyServer({ spifDirectory: await folderWithIssuedSpif(SETTINGS) });
    try {
      const response = await server.inject({ headers: asClient, method: 'GET', url: '/policies/EXAMPLE/opentdf' });

      assert.equal(response.statusCode, 200);
      const state: unknown = response.json();
      assert.ok(typeof state === 'object' && state !== null && 'namespace' in state && 'attributes' in state);
      assert.equal(state.namespace, 'example.fictional.test');
      assert.deepEqual(state.attributes, [
        { name: 'classification', rule: 'HIERARCHY', values: ['restricted', 'unclassified'] },
        { name: 'special-handling', rule: 'ALL_OF', values: ['alpha', 'bravo'] },
        { name: 'releasable-to', rule: 'ANY_OF', values: ['xaa', 'xbb'] },
      ]);
    } finally {
      await server.close();
    }
  });

  // Names in a security policy ignore case.
  for (const [tagSet, category] of [['Administrative', 'MEDICAL'], ['administrative', 'medical']]) {
    it(`adds the rollup indicator that the policy's settings give as ${tagSet} / ${category} to a document label under the clear-parts rule`, async () => {
      assert.equal(await documentLabelCode(await folderWithIssuedSpif({ ...SETTINGS, rollupIndicator: { tagSet, category } })), 'EXAMPLE:1/3.2');
    });
  }

  it('starts with settings that name their policy in another case', async () => {
    assert.equal(await namespaceOf(await folderWithIssuedSpif({ ...SETTINGS, policy: { ...EXAMPLE, name: 'example' } })), 'example.fictional.test');
  });

  const refusals: [string, unknown, RegExp][] = [
    ['settings of another policy', { ...SETTINGS, policy: { ...EXAMPLE, name: 'OTHER' } }, /example\.spif\.json: the settings name policy OTHER \(2\.25\.283505922519774543341581604402970826256\), not EXAMPLE/],
    ['settings of a policy with another OID', { ...SETTINGS, policy: { ...EXAMPLE, oid: '2.25.1' } }, /example\.spif\.json: the settings name policy EXAMPLE \(2\.25\.1\), not EXAMPLE \(2\.25\.283505922519774543341581604402970826256\)/],
    ['settings that are not JSON', '{ "policy": ', /example\.spif\.json: the settings are not JSON/],
    ['settings that name no policy', { attributeNamespace: 'example.fictional.test' }, /example\.spif\.json: the settings must name their policy/],
    ['a rollup indicator that is not an informative category', { ...SETTINGS, rollupIndicator: { tagSet: 'Special Handling', category: 'ALPHA' } }, /example\.spif\.json: the rollup indicator must be an informative category \(Special Handling \/ ALPHA\)/],
    ['a national context that does not name its tag set and its category', { ...SETTINGS, nationalContext: 'XAA' }, /example\.spif\.json: the national context must name its tag set and its category/],
    ['a national context that is not a category of the policy', { ...SETTINGS, nationalContext: { tagSet: 'Releasable To', category: 'XZZ' } }, /example\.spif\.json: the national context Releasable To \/ XZZ is not a category of EXAMPLE/],
    ['a national context of an informative tag set', { ...SETTINGS, nationalContext: { tagSet: 'Administrative', category: 'STAFF' } }, /example\.spif\.json: the national context Administrative \/ STAFF is a category of an informative tag set of EXAMPLE/],
  ];
  for (const [what, settings, error] of refusals) {
    it(`does not start with ${what}`, async () => {
      await assert.rejects(policyServer({ spifDirectory: await folderWithIssuedSpif(settings) }), error);
    });
  }

  it('does not start with a national context that is an obsolete category', async () => {
    const folder = await folderWithIssuedSpif({ ...SETTINGS, nationalContext: { tagSet: 'Releasable To', category: 'XAA' } });
    const spif = await readFile(EXAMPLE_SPIF, 'utf8');
    const obsolete = spif.replace('<spif:tagCategory name="XAA" lacv="1"/>', '<spif:tagCategory name="XAA" lacv="1" obsolete="true"/>');
    assert.notEqual(obsolete, spif);
    await writeFile(path.join(folder, 'example.spif.xml'), obsolete);

    await assert.rejects(policyServer({ spifDirectory: folder }), /example\.spif\.json: the national context Releasable To \/ XAA is an obsolete category of EXAMPLE/);
  });
});

// The platform's extensions, which a SPIF it wrote itself may carry, with
// the rollup indicator spelt as given.
function extensions(tagSet: string, category: string): string {
  return `<spif:extensions xmlns:dcs="urn:linagora:dcs:spif:1">
    <dcs:rollupIndicator tagSet="${tagSet}" category="${category}"/>
    <dcs:attributeNamespace name="example.fictional.test"/>
  </spif:extensions>`;
}

// A folder holding the EXAMPLE SPIF with the platform's extensions, whose
// rollup indicator is Administrative / STAFF unless given, and the settings
// beside it when given.
async function folderWithExtendedSpif(settings: unknown, [tagSet, category] = ['Administrative', 'STAFF']): Promise<string> {
  const folder = await folderWithIssuedSpif(settings);
  const spif = await readFile(EXAMPLE_SPIF, 'utf8');
  assert.ok(spif.includes('</spif:SPIF>'));
  await writeFile(path.join(folder, 'example.spif.xml'), spif.replace('</spif:SPIF>', `${extensions(tagSet, category)}\n</spif:SPIF>`));
  return folder;
}

describe('policy settings beside a SPIF that carries the extensions', () => {
  it('reads the extensions of a SPIF without settings, as before', async () => {
    assert.equal(await namespaceOf(await folderWithExtendedSpif(null)), 'example.fictional.test');
  });

  it("adds the rollup indicator that the SPIF's extensions give in another case to a document label", async () => {
    assert.equal(await documentLabelCode(await folderWithExtendedSpif(null, ['administrative', 'staff'])), 'EXAMPLE:1/3.1');
  });

  it('starts when the settings give what the extensions give, whatever the case of the namespace', async () => {
    assert.equal(await namespaceOf(await folderWithExtendedSpif({ ...SETTINGS, attributeNamespace: 'Example.Fictional.Test' })), 'example.fictional.test');
  });

  it('does not start when the settings and the extensions disagree, and names both', async () => {
    await assert.rejects(
      policyServer({ spifDirectory: await folderWithExtendedSpif({ ...SETTINGS, attributeNamespace: 'other.fictional.test' }) }),
      /example\.spif\.json: the settings give the attribute namespace other\.fictional\.test, where the SPIF's extensions give example\.fictional\.test/,
    );
    await assert.rejects(
      policyServer({ spifDirectory: await folderWithExtendedSpif({ ...SETTINGS, rollupIndicator: { tagSet: 'Administrative', category: 'MEDICAL' } }) }),
      /example\.spif\.json: the settings give the rollup indicator Administrative \/ MEDICAL, where the SPIF's extensions give Administrative \/ STAFF/,
    );
  });
});

// A deployment's folder of SPIFs holds other files, and Kubernetes lays a
// ConfigMap volume out as links to a folder of its own.
describe('the folder of the SPIFs', () => {
  it('ignores a settings file that answers no SPIF', async () => {
    const folder = await folderWithIssuedSpif(SETTINGS);
    await writeFile(path.join(folder, 'other.spif.json'), '{ "policy": ');

    assert.equal(await namespaceOf(folder), 'example.fictional.test');
  });

  it('pairs a SPIF whose name has no .spif with the settings of its name', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'dcs-spif-'));
    await copyFile(EXAMPLE_SPIF, path.join(folder, 'example.xml'));
    await writeFile(path.join(folder, 'example.json'), JSON.stringify(SETTINGS));

    assert.equal(await namespaceOf(folder), 'example.fictional.test');
  });

  it('reads a folder laid out as a ConfigMap volume', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'dcs-spif-'));
    const version = '..2026_12_20_10_00_00.000000000';
    await mkdir(path.join(folder, version));
    await copyFile(EXAMPLE_SPIF, path.join(folder, version, 'example.spif.xml'));
    await writeFile(path.join(folder, version, 'example.spif.json'), JSON.stringify(SETTINGS));
    await symlink(version, path.join(folder, '..data'));
    for (const file of ['example.spif.xml', 'example.spif.json']) {
      await symlink(path.join('..data', file), path.join(folder, file));
    }

    assert.equal(await namespaceOf(folder), 'example.fictional.test');
  });
});

// Under the clear-parts rule, a document whose portions are more restrictive
// than its base label gets its policy's rollup indicator: a policy without one
// stops the service at its start, not at a save.
describe('the rollup indicator that the clear-parts rule needs', () => {
  it('stops the service at its start when a policy has none', async () => {
    await assert.rejects(
      policyServer({ spifDirectory: await folderWithIssuedSpif({ ...SETTINGS, rollupIndicator: null }), rollupRule: 'clear-parts' }),
      /EXAMPLE names no rollup indicator, which the clear-parts rule needs: give one in example\.spif\.json/,
    );
  });

  it('stops the service at its start when a policy has no informative category to name', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'dcs-spif-'));
    const spif = await readFile(NATIONAL_SPIF, 'utf8');
    const uninformative = spif.replace(/ *<spif:securityCategoryTagSet name="Composition"[\s\S]*?<\/spif:securityCategoryTagSet>\n/, '');
    assert.notEqual(uninformative, spif);
    await writeFile(path.join(folder, 'national.spif.xml'), uninformative);

    await assert.rejects(policyServer({ spifDirectory: folder, rollupRule: 'clear-parts' }), /has no informative category to name as its rollup indicator, which the clear-parts rule needs/);
  });

  it('starts without one under the high-water-mark rule', async () => {
    const server = await policyServer({ spifDirectory: await folderWithIssuedSpif({ ...SETTINGS, rollupIndicator: null }), rollupRule: 'high-water-mark' });
    await server.close();
  });
});

// The high-water-mark rule intersects permissive categories: the document
// label of a mission space's document with a portion in the national context
// would hold no context value, and its sealed copies would open to readers
// outside the mission (ADR 0022).
describe('the national context under the high-water-mark rule', () => {
  it('stops the service at its start', async () => {
    await assert.rejects(
      policyServer({ spifDirectory: await folderWithIssuedSpif({ ...SETTINGS, nationalContext: { tagSet: 'Releasable To', category: 'XAA' } }), rollupRule: 'high-water-mark' }),
      /EXAMPLE declares a national context in example\.spif\.json, which needs the clear-parts rule: under high-water-mark, the document label of a mission space's document with a portion in the national context would hold no context value/,
    );
  });

  it('starts under the clear-parts rule', async () => {
    const server = await policyServer({ spifDirectory: await folderWithIssuedSpif({ ...SETTINGS, nationalContext: { tagSet: 'Releasable To', category: 'XAA' } }), rollupRule: 'clear-parts' });
    await server.close();
  });
});

// The code of the label under which the service takes a document that has
// none, with the policy of a folder alone.
async function codeWithoutLabel(folder: string): Promise<unknown> {
  const server = await policyServer({ spifDirectory: folder });
  try {
    const response = await server.inject({ headers: asClient, method: 'POST', url: '/labels/decisions', payload: { codes: [null] } });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    const decisions: unknown = typeof body === 'object' && body !== null && 'decisions' in body ? body.decisions : null;
    assert.ok(Array.isArray(decisions));
    const [decision]: unknown[] = decisions;
    assert.ok(typeof decision === 'object' && decision !== null && 'label' in decision && typeof decision.label === 'object' && decision.label !== null && 'code' in decision.label);
    return decision.label.code;
  } finally {
    await server.close();
  }
}

describe('the default label', () => {
  it("is the one the policy's settings give, whatever the case of its names", async () => {
    const restricted = { classification: 'restricted', categories: [{ tagSet: 'special handling', category: 'alpha' }] };
    assert.equal(await codeWithoutLabel(await folderWithIssuedSpif({ ...SETTINGS, defaultLabel: restricted })), 'EXAMPLE:2/1.1');
    assert.equal(await codeWithoutLabel(await folderWithLargeSpif()), 'DEMO-LARGE:1');
  });

  it('is the least restrictive label of a policy whose settings give none', async () => {
    assert.equal(await codeWithoutLabel(await folderWithIssuedSpif(SETTINGS)), 'EXAMPLE:1');
  });

  it('is the label that the first base label of a document lowers or not', async () => {
    const server = await policyServer({ spifDirectory: await folderWithIssuedSpif({ ...SETTINGS, defaultLabel: { classification: 'RESTRICTED' } }) });
    const lowering = async (to: string): Promise<unknown> => {
      const response = await server.inject({ headers: asClient, method: 'POST', url: '/labels/lowering', payload: { from: null, to } });
      return response.json();
    };

    assert.deepEqual(await lowering('EXAMPLE:1'), { lowering: true });
    assert.deepEqual(await lowering('EXAMPLE:2'), { lowering: false });
    assert.deepEqual(await lowering('EXAMPLE:2/1.1'), { lowering: false });
    await server.close();
  });

  for (const [what, settings] of [
    ['gives none', { ...LARGE_SETTINGS, defaultLabel: undefined }],
    ['has no settings', null],
  ] as const) {
    it(`stops the service at its start when a policy of too many categories to list every label ${what}`, async () => {
      await assert.rejects(
        policyServer({ spifDirectory: await folderWithLargeSpif(settings), rollupRule: 'high-water-mark' }),
        /DEMO-LARGE has too many categories to list every label: give its default label, defaultLabel, in large\.spif\.json, beside its SPIF/,
      );
    });
  }

  const refusals: [string, unknown, RegExp][] = [
    ['does not name its classification', 'RESTRICTED', /example\.spif\.json: the default label must name its classification/],
    ['does not name the tag set of a category', { classification: 'RESTRICTED', categories: ['ALPHA'] }, /example\.spif\.json: a category of the default label must name its tag set and its category/],
    ['names what the policy does not have', { classification: 'SECRET' }, /example\.spif\.json: the default label is not a label of EXAMPLE: Unknown classification SECRET/],
    [
      'is one the policy does not allow',
      { classification: 'UNCLASSIFIED', categories: [{ tagSet: 'Special Handling', category: 'ALPHA' }] },
      /example\.spif\.json: the default label is not a label of EXAMPLE: ALPHA is not allowed at UNCLASSIFIED/,
    ],
    [
      'holds the rollup indicator, which only a document label holds',
      { classification: 'UNCLASSIFIED', categories: [{ tagSet: 'Administrative', category: 'STAFF' }] },
      /example\.spif\.json: the default label holds the rollup indicator, Administrative \/ STAFF, which only a document label holds/,
    ],
    [
      "holds a value of the tag set of the national context, which only the documents of a mission's space hold",
      { classification: 'RESTRICTED', categories: [{ tagSet: 'Releasable To', category: 'XAA' }] },
      /example\.spif\.json: the default label holds XAA of Releasable To, the tag set of the national context, which only a document of a mission's space holds/,
    ],
  ];
  for (const [what, defaultLabel, error] of refusals) {
    it(`stops the service at its start when it ${what}`, async () => {
      const settings = { ...SETTINGS, nationalContext: { tagSet: 'Releasable To', category: 'XAA' }, defaultLabel };
      await assert.rejects(policyServer({ spifDirectory: await folderWithIssuedSpif(settings) }), error);
    });
  }
});
