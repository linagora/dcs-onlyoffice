import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { MISSION_CONTEXT, MISSION_RELEASE, newerProfileVersion, NORTHWIND_MISSION, NORTHWIND_MISSION_NAME, signedMissionProfile } from './support/mission-profiles.ts';

// The open missions that the policy service gives a person, through the
// policy relay, as the panel and the portal read them.
async function openMissions(page: Page): Promise<unknown[]> {
  const answer = await page.evaluate(async () => {
    const response = await fetch('/api/policy/missions');
    return { status: response.status, body: (await response.json()) as unknown };
  });
  expect(answer.status).toBe(200);
  const { missions } = answer.body as { missions: unknown[] }; // SAFETY: the status says the policy service answered its listing
  return missions;
}

// Alice is an administrator, whose clearance allows the profile's label and
// holds the mission's context value; chloe's holds neither.
test('an administrator imports a mission profile, sees it in force, an import of the same version is refused, and the mission is open to whom its context value is granted', async ({ page, browser }) => {
  // The stack keeps every profile from one run to the next, and a mission
  // keeps its context value until it is closed: each run imports a newer
  // version of the one mission, which the demo's replay imports too.
  const mission = NORTHWIND_MISSION;
  const version = newerProfileVersion();
  const profile = await signedMissionProfile(version);

  await page.goto('/');
  await page.getByRole('link', { name: 'Missions' }).click();
  await page.getByLabel('Mission profile', { exact: true }).setInputFiles(profile);
  await page.getByRole('button', { name: 'Import' }).click();

  await expect(page.getByRole('status')).toHaveText(`Version ${version} of the profile of mission ${mission} imported.`);
  const inForce = page.getByRole('region', { name: `Mission ${mission}` });
  await expect(inForce.getByRole('heading')).toHaveText(`${NORTHWIND_MISSION_NAME} (${mission}), version ${version}, open`);
  await expect(inForce).toContainText('Signed by CN=Fictional mission authority, endorsed by CN=Fictional endorsing authority.');
  await expect(inForce.getByRole('row', { name: 'LabelSyntax xml' })).toBeVisible();

  await page.getByLabel('Mission profile', { exact: true }).setInputFiles(profile);
  await page.getByRole('button', { name: 'Import' }).click();

  const notNewer = `Version ${version} of mission ${mission} is not newer than version ${version}, the newest the service holds`;
  await expect(page.getByRole('alert')).toHaveText(`The profile was not imported: ${notNewer}`);
  const imported = await journalRow(page, { category: 'mission' }, mission);
  const fields = await Promise.all((await imported.all()).map((row) => journalFields(row)));
  expect(fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        mission,
        version: String(version),
        signers: { 'mission authority': 'CN=Fictional mission authority', 'endorsing authority': 'CN=Fictional endorsing authority' },
      }),
      expect.objectContaining({ mission, version: String(version), reason: notNewer }),
    ]),
  );

  expect(await openMissions(page)).toContainEqual({ id: mission, name: NORTHWIND_MISSION_NAME, policy: 'DEMO-FR', context: MISSION_CONTEXT, release: MISSION_RELEASE });
  const chloe = await signedInPage(browser, DEMO_ACCOUNTS.chloe);
  expect(await openMissions(chloe)).not.toContainEqual(expect.objectContaining({ id: mission }));
  await chloe.context().close();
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
