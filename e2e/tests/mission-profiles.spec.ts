import { DEMO_ACCOUNTS } from './support/accounts.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { signedMissionProfile } from './support/mission-profiles.ts';

// Alice is an administrator, whose clearance allows the profile's label.
test('an administrator imports a mission profile, sees it in force, and an import of the same version is refused', async ({ page }) => {
  // The stack keeps every profile from one run to the next.
  const mission = `e2e-exercise-${Date.now()}`;
  const profile = await signedMissionProfile(mission, 1);

  await page.goto('/');
  await page.getByRole('link', { name: 'Missions' }).click();
  await page.getByLabel('Mission profile', { exact: true }).setInputFiles(profile);
  await page.getByRole('button', { name: 'Import' }).click();

  await expect(page.getByRole('status')).toHaveText(`Version 1 of the profile of mission ${mission} imported.`);
  const inForce = page.getByRole('region', { name: `Mission ${mission}` });
  await expect(inForce.getByRole('heading')).toHaveText(`Fictional e2e exercise (${mission}), version 1, open`);
  await expect(inForce).toContainText('Signed by CN=Fictional e2e mission authority, endorsed by CN=Fictional e2e endorsing authority.');
  await expect(inForce.getByRole('row', { name: 'LabelSyntax xml' })).toBeVisible();

  await page.getByLabel('Mission profile', { exact: true }).setInputFiles(profile);
  await page.getByRole('button', { name: 'Import' }).click();

  await expect(page.getByRole('alert')).toHaveText(
    `The profile was not imported: Version 1 of mission ${mission} is not newer than version 1, the newest the service holds`,
  );
  const imported = await journalRow(page, { category: 'mission' }, mission);
  const fields = await Promise.all((await imported.all()).map((row) => journalFields(row)));
  expect(fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        mission,
        version: '1',
        signers: { 'mission authority': 'CN=Fictional e2e mission authority', 'endorsing authority': 'CN=Fictional e2e endorsing authority' },
      }),
      expect.objectContaining({ mission, version: '1', reason: `Version 1 of mission ${mission} is not newer than version 1, the newest the service holds` }),
    ]),
  );
});

test.describe('signed in as bob', () => {
  test.use({ account: DEMO_ACCOUNTS.bob });

  // The policy relay, which the panel calls with the client secret, reaches
  // no route of the import either.
  test('the Missions page, its imports and the routes behind them are reserved to administrators', async ({ page }) => {
    const pageAnswer = await page.goto('/admin/missions');
    expect(pageAnswer?.status()).toBe(403);

    const statuses = await page.evaluate(async () => {
      const form = new FormData();
      form.append('profile', new Blob(['<MissionProfile xmlns="urn:linagora:dcs:mission-profile:1"/>'], { type: 'application/xml' }), 'profile.xml');
      const write = await fetch('/admin/missions', { method: 'POST', body: form, redirect: 'manual' });
      const relayed = await fetch('/api/policy/missions/profiles');
      return { write: write.status, relayed: relayed.status };
    });
    expect(statuses).toEqual({ write: 403, relayed: 403 });
  });
});
