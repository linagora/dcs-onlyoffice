import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { DAN, entryCell } from './support/clearances.ts';
import { deploymentSetting, withPendingClearance } from './support/deployment.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';

const WAITING = 'Waiting for the first sign-in';

// Dan holds no clearance: one granted to him before his next sign-in waits
// under the stack's issuer and his e-mail address, and is attached to his
// subject when he signs in. He then reads what it allows.
test("a clearance granted before the person's sign-in is attached to their subject at that sign-in, which the journal records", async ({ page, browser }) => {
  await withPendingClearance(DAN, DEMO_ACCOUNTS.dan.name, 'NON PROTEGE', async () => {
    await page.goto('/admin/clearances');
    await expect(entryCell(page, DAN, 'identity')).toContainText(WAITING);

    const dan = await signedInPage(browser, DEMO_ACCOUNTS.dan);
    const allowed = await dan.evaluate(async () => (await fetch('/api/policy/policies/DEMO-FR/labels/allowed')).json());
    await dan.context().close();

    expect(Array.isArray(allowed) ? allowed.map((label: { code?: unknown }) => label.code) : allowed).toEqual(['DEMO-FR:1']);
    await page.goto('/admin/clearances');
    const identity = entryCell(page, DAN, 'identity');
    await expect(identity).not.toContainText(WAITING);
    await expect(identity).toContainText(deploymentSetting('OIDC_ISSUER'));
    const shown = await identity.innerText();
    const attached = await journalRow(page, { person: DEMO_ACCOUNTS.dan.name, category: 'clearance' }, 'Clearance attached');
    const fields = await journalFields(attached.first());
    expect(fields).toMatchObject({ policy: 'DEMO-FR', issuer: deploymentSetting('OIDC_ISSUER'), source: 'administrator' });
    // The page showed the subject that the journal records, which the
    // provider gave at sign-in.
    expect(shown).toContain(String(fields.subject));
  });
});
