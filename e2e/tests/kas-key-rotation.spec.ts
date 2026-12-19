import { randomBytes } from 'node:crypto';
import { kasKeyReport, provisioningJobLog } from './support/deployment.ts';
import { browserFetch, openDocument, openNewDocument } from './support/documents.ts';
import type { PortionPart } from './support/docx.ts';
import { envelopeManifest, envelopeManifestOf } from './support/envelopes.ts';
import { expect, test } from './support/fixtures.ts';
import { arrayField, field } from './support/json.ts';
import { markedText } from './support/marker.ts';
import { PLATFORM, platformBaseKey } from './support/opentdf.ts';
import { pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, insertPortion } from './support/portions.ts';

const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';

// The KAS key an envelope is sealed for.
async function keyOf(part: PortionPart | undefined): Promise<string | null> {
  if (part === undefined) {
    throw new Error('The saved DOCX lacks a portion part');
  }
  const [keyAccess] = (await envelopeManifest(part)).keyAccess;
  return keyAccess?.kid ?? null;
}

// The stack keeps the new key after this test: a key rotated out never comes
// back, and the tests that follow only ask for the base key there is.
test('after a rotation of the KAS key, the portions sealed before still open, new portions and sealed copies are sealed for the new key, even in an editor opened before it, and the report of each key lists what it protects', async ({
  page,
}) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const before = markedText('Fictional paragraph sealed before the rotation');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: before });
  const [first] = (await forceSavedDocx(page, documentId, (saved) => saved.portionParts.length === 1)).portionParts;
  const replacedKey = (await platformBaseKey(page)).kid;
  expect(await keyOf(first)).toBe(replacedKey);

  const newKey = `e2e-${randomBytes(6).toString('hex')}`;
  const rotation = provisioningJobLog(newKey);
  expect(rotation).toContain('KAS key rotated');
  expect(rotation).toContain(`{"keyId":"${replacedKey}","status":"rotated"`);
  const activeKey = { kasUri: `${PLATFORM}/kas`, kid: newKey, algorithm: 'hpqt:secp384r1-mlkem1024' };
  expect(await platformBaseKey(page)).toEqual(activeKey);

  // A run again changes nothing, and deploy/.env, which still names a key
  // that a rotation turned out, by this test or an earlier one, brings none
  // back.
  expect(provisioningJobLog(newKey)).toContain('"changes":{"kas":0,"keys":0,"baseKey":0}');
  expect(provisioningJobLog(null)).toContain('KAS key setting names a key rotated out');
  expect(await platformBaseKey(page)).toEqual(activeKey);

  // The editor stays open: its panel seals the next portion for the new key.
  const after = markedText('Fictional paragraph sealed after the rotation');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: after });
  const parts = (await forceSavedDocx(page, documentId, (saved) => saved.portionParts.length === 2)).portionParts;
  const second = parts.find((part) => part.id !== first?.id);
  expect(await keyOf(parts.find((part) => part.id === first?.id))).toBe(replacedKey);
  expect(await keyOf(second)).toBe(newKey);

  // The KAS still unwraps with the key it rotated out.
  await openDocument(page, documentId);
  const panel = pluginPanel(page);
  await expect(panel.getByTestId('portion-text').filter({ hasText: before })).toHaveCount(1);
  await expect(panel.getByTestId('portion-text').filter({ hasText: after })).toHaveCount(1);

  const copy = await browserFetch(page, `/documents/${documentId}/export`);
  expect(copy.status).toBe(200);
  expect((await envelopeManifestOf(copy.body.toString('base64'))).keyAccess.map((keyAccess) => keyAccess.kid)).toEqual([newKey]);

  // The journal records the export a moment after the copy is given. The
  // copy, sealed for the new key, holds the first portion in its envelope,
  // sealed for the key rotated out: the report of either key lists it.
  await expect
    .poll(() => kasKeyReport(newKey), { timeout: 10_000 })
    .toMatchObject({
      kasKeyId: newKey,
      documents: [{ id: documentId, name: expect.any(String), portions: [second?.id] }],
      sealedCopies: [{ documentId, fields: { kasKeyId: newKey } }],
    });
  const replacedKeyReport = kasKeyReport(replacedKey ?? '');
  expect(replacedKeyReport).toMatchObject({
    kasKeyId: replacedKey,
    documents: expect.arrayContaining([{ id: documentId, name: expect.any(String), portions: [first?.id] }]),
  });
  const exported = field(
    arrayField(replacedKeyReport, 'sealedCopies').find((entry) => field(entry, 'documentId') === documentId),
    'fields',
  );
  expect(field(exported, 'kasKeyId')).toBe(newKey);
  expect([...arrayField(exported, 'portionKasKeyIds')].sort()).toEqual([replacedKey, newKey].sort());
});
