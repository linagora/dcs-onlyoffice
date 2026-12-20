import { ALICE } from './support/clearances.ts';
import { deploymentSetting, policyStatusFromDocumentServer } from './support/deployment.ts';
import { expect, test } from './support/fixtures.ts';

// The policy service answers its clients only, the portal and the
// provisioning job, which hold the client secret: a component of the stack
// that it does not trust with clearances, such as the Document Server, gets
// nothing from it, even when it names a person.
test('refuses the Document Server the labels of a person it names, and answers whoever holds the client secret', () => {
  // The person as the portal's relay names them.
  const named = { 'X-User-Issuer': encodeURIComponent(deploymentSetting('OIDC_ISSUER')), 'X-User-Id': 'alice', 'X-User-Email': encodeURIComponent(ALICE) };
  const allowedLabels = '/policies/DEMO-FR/labels/allowed';

  expect(policyStatusFromDocumentServer(allowedLabels, named)).toBe(401);
  expect(policyStatusFromDocumentServer(allowedLabels, { ...named, Authorization: `Bearer ${deploymentSetting('POLICY_CLIENT_SECRET')}` })).toBe(200);
});
