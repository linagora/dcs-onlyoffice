import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { boundLabelCertificate, newBoundLabelKey, withPolicySettings, withUnreadableDirectory } from './support/deployment.ts';
import { openDocument, openNewDocument } from './support/documents.ts';
import { labelOfXml } from './support/docx.ts';
import {
  envelopeManifest,
  envelopeManifestOf,
  envelopeWithLabelBoundByAuthority,
  envelopeWithLabelBoundByOwnKey,
  envelopeWithoutLabelAssertion,
  labelBindingOf,
} from './support/envelopes.ts';
import { expect, test } from './support/fixtures.ts';
import { chooseLabel, newPortionForm } from './support/labels.ts';
import { canaryText, markedText, PORTION_MARKER } from './support/marker.ts';
import { PLATFORM, platformBaseKey } from './support/opentdf.ts';
import {
  insertEnvelope,
  insertUnencryptedPortion,
  labelAuthoritySignature,
  labelXmlOf,
  pluginFrame,
  pluginPanel,
  relabelPortionTag,
} from './support/plugin.ts';
import {
  documentWithPortion,
  fillPortionForm,
  forceSavedDocx,
  insertPortion,
  leaveAndWaitForSave,
  placeholderLinks,
  portionPagePath,
  savedPortion,
  shownPortions,
} from './support/portions.ts';
import { demoRevocationList, staleDemoRevocationList } from './support/signature.ts';

const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MISLABELLED = "Not shown: this portion's label does not match the access rules of its envelope.";
const REFUSED_LABEL = 'Refused label';
const UNSIGNED = "The label authority did not sign the label bound to this portion's envelope.";

test('an inserted portion is stored as an envelope and read back in the panel', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional protected paragraph');

  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });

  const panel = pluginPanel(page);
  await expect(panel.getByTestId('portion-marking')).toHaveText([SPECIAL_FRANCE]);
  await expect(panel.getByTestId('portion-text')).toHaveText([secret]);

  const docx = await forceSavedDocx(page, documentId, (saved) => saved.portionParts.length === 1);
  const tag: unknown = JSON.parse(docx.contentControls[0]?.tag ?? 'null');
  expect(tag).toEqual({ v: 1, id: expect.stringMatching(UUID), label: 'DEMO-FR:2/1.1' });
  const portionId = (tag as { id: string }).id; // SAFETY: shape asserted just above
  // The whole placeholder links to the portion's page.
  const placeholder = `${SPECIAL_FRANCE} – protected portion`;
  expect(docx.contentControls).toEqual([
    {
      alias: 'Protected portion',
      tag: expect.any(String),
      lock: 'sdtContentLocked',
      text: placeholder,
      links: placeholderLinks({ documentId, portionId }, placeholder),
    },
  ]);
  expect(docx.portionParts).toEqual([
    { id: portionId, version: '1', label: 'DEMO-FR:2/1.1', labelXml: expect.any(String), encoding: 'ztdf', content: expect.any(String) },
  ]);
  const part = docx.portionParts[0];
  if (part === undefined) {
    throw new Error('The saved DOCX holds no portion part');
  }
  const portionLabel = labelOfXml(part.labelXml);
  expect(portionLabel).toEqual({
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [{ type: 'RESTRICTIVE', tagName: 'Special Handling', values: ['SPECIAL FRANCE'] }],
  });

  // The envelope names the stack's KAS and wraps its key for the KAS's base
  // key, which combines ECDH P-384 with ML-KEM-1024. It carries the same label,
  // and the label's attribute values, which the KAS decides access with. The
  // policy service, as label authority, signed the label's binding to the
  // envelope with the key that signs document label bindings.
  const baseKey = await platformBaseKey(page);
  expect(baseKey).toEqual({ kasUri: `${PLATFORM}/kas`, kid: expect.any(String), algorithm: 'hpqt:secp384r1-mlkem1024' });
  const manifest = await envelopeManifest(part);
  expect(manifest.keyAccess).toEqual([{ type: 'hybrid-wrapped', url: `${PLATFORM}/kas`, kid: baseKey.kid }]);
  expect(manifest.dataAttributes).toEqual([
    'https://demo-fr.dcs.linagora.com/attr/classification/value/diffusion-restreinte',
    'https://demo-fr.dcs.linagora.com/attr/special-handling/value/special-france',
  ]);
  // The label statement's format is one the OpenTDF manifest schema lists.
  expect(manifest.assertions.map(({ type, statementFormat }) => ({ type, statementFormat }))).toEqual([{ type: 'handling', statementFormat: 'xml-structured' }]);
  expect(labelOfXml(manifest.assertions[0]?.statementValue ?? '')).toEqual(portionLabel);
  expect(await labelBindingOf(part.content, boundLabelCertificate())).toEqual({
    header: { alg: 'ES256' },
    signedWith: true,
    coversAssertion: true,
  });

  expect(docx.allText).not.toContain(secret);
  expect(docx.allText).not.toContain(Buffer.from(secret).toString('base64'));
});

// Undocumented behaviour 4: content-control tags and Custom XML parts survive
// the Document Server's DOCX save and a later reopening. The test also runs on
// Firefox, since the hybrid key wrapping relies on each browser's WebCrypto.
test('portions survive saving to DOCX and reopening', { tag: '@cross-browser' }, async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional reopened paragraph');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });

  await leaveAndWaitForSave([page], documentId, 1);

  await openDocument(page, documentId);
  await expect(pluginPanel(page).getByTestId('portion-text')).toHaveText([secret]);
  await expect(pluginPanel(page).getByTestId('portion-marking')).toHaveText([SPECIAL_FRANCE]);
});

// One editor command inserts both the block and its part; the panel's regular
// rereading of the document must not add undo steps of its own.
test('a single undo removes an inserted portion and its part', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional undone paragraph') });
  // Let the panel reread the document a few times.
  await page.waitForTimeout(7_000);

  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 } });
  await page.keyboard.press('ControlOrMeta+z');

  await expect(pluginPanel(page).getByTestId('portion-item')).toHaveCount(0);
  const docx = await forceSavedDocx(page, documentId, (saved) => saved.contentControls.length === 0);
  expect(docx.portionParts).toEqual([]);
});

test('a portion inserted in the middle of a paragraph goes after it and leaves it whole', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const paragraph = `Fictional paragraph ${Date.now()} ends here`;
  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 } });
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(paragraph);
  for (const _character of ' ends here') {
    await page.keyboard.press('ArrowLeft');
  }

  const panel = pluginPanel(page);
  await chooseLabel(newPortionForm(page), SPECIAL_FRANCE);
  await panel.getByRole('textbox', { name: 'Portion text' }).fill(markedText('Fictional protected text'));
  await panel.getByRole('button', { name: 'Insert protected portion' }).click();
  await expect(panel.getByTestId('portion-item')).toHaveCount(1);

  const docx = await forceSavedDocx(page, documentId, (saved) => saved.contentControls.length === 1 && saved.bodyText.includes('Fictional paragraph'));
  const lines = docx.bodyText.split('\n');
  const index = lines.indexOf(paragraph);
  expect(index, 'the paragraph stays whole').toBeGreaterThanOrEqual(0);
  expect(lines[index + 1]).toBe(`${SPECIAL_FRANCE} – protected portion`);
});

test('a portion from before encryption is shown with a warning that it is not encrypted', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const frame = await pluginFrame(page);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2/1.1');
  // Written as before encryption, its text goes through the Document Server
  // by design: it carries the canary, which the searches of ONLYOFFICE must find.
  const text = canaryText('Fictional unencrypted paragraph');

  await insertUnencryptedPortion(frame, { labelCode: 'DEMO-FR:2/1.1', labelXml, placeholder: `${SPECIAL_FRANCE} – protected portion`, text });

  const panel = pluginPanel(page);
  await expect(panel.getByTestId('portion-notice')).toHaveText(['Not encrypted: this portion dates from before encryption.']);
  await expect(panel.getByTestId('portion-text')).toHaveText([text]);
});

// A co-author able to edit the file could move an envelope under a lower
// label: whoever opens the envelope sees the label bound to it instead, with a
// warning.
test('an envelope moved under a lower label shows the label bound to it, with a warning', async ({ page }) => {
  const source = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional moved paragraph');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  const [part] = (await forceSavedDocx(page, source, (saved) => saved.portionParts.length === 1)).portionParts;
  if (part === undefined) {
    throw new Error('The saved DOCX holds no portion part');
  }

  await openNewDocument(page, 'exercise-northwind.docx');
  const frame = await pluginFrame(page);
  const placeholder = `${DIFFUSION_RESTREINTE} – protected portion`;
  await insertEnvelope(frame, { labelCode: 'DEMO-FR:2', labelXml: await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2'), placeholder, envelope: part.content });

  await expect
    .poll(() => shownPortions(page))
    .toEqual([
      {
        marking: SPECIAL_FRANCE,
        text: secret,
        notice: "The label in clear does not match the label bound to this portion's envelope, shown above.",
      },
    ]);
});

// Anyone able to edit a document can bind a portion's label again with a key
// of their own: an envelope whose binding names that key does not open, since
// the SDK would check the binding with it.
test('an envelope whose label was bound again with a key it names does not open', async ({ page }) => {
  const source = await openNewDocument(page, 'exercise-northwind.docx');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional relabelled paragraph') });
  const [part] = (await forceSavedDocx(page, source, (saved) => saved.portionParts.length === 1)).portionParts;
  if (part === undefined) {
    throw new Error('The saved DOCX holds no portion part');
  }
  await openNewDocument(page, 'exercise-northwind.docx');
  const frame = await pluginFrame(page);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2');
  const envelope = await envelopeWithLabelBoundByOwnKey(part.content, labelXml, 'naming the key');
  // Only the key is wrong: the binding covers the relabelled assertion.
  expect(await labelBindingOf(envelope, boundLabelCertificate())).toEqual({
    header: { alg: 'ES256', jwk: expect.any(Object) },
    signedWith: false,
    coversAssertion: true,
  });

  await insertEnvelope(frame, { labelCode: 'DEMO-FR:2', labelXml, placeholder: `${DIFFUSION_RESTREINTE} – protected portion`, envelope });

  const panel = pluginPanel(page);
  await expect(panel.getByTestId('portion-notice')).toHaveText(['Could not decrypt (the stored envelope is damaged).']);
  await expect(panel.getByTestId('portion-text')).toHaveCount(0);
});

// Under a header that names no key, as the label authority's does, the
// binding is one that no key the label authority publishes verifies: the
// portion opens with the warning, its label giving the envelope attributes.
test('an envelope whose label was bound again with a key the label authority does not publish opens with a warning', async ({ page }) => {
  const secret = markedText('Fictional paragraph bound with an unknown key');
  const sealed = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  await openNewDocument(page, 'exercise-northwind.docx');
  const frame = await pluginFrame(page);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2/1.1');
  const envelope = await envelopeWithLabelBoundByOwnKey(sealed.envelope, labelXml, 'naming no key');
  expect(await labelBindingOf(envelope, boundLabelCertificate())).toEqual({
    header: { alg: 'ES256' },
    signedWith: false,
    coversAssertion: true,
  });

  await insertEnvelope(frame, { labelCode: 'DEMO-FR:2/1.1', labelXml, placeholder: `${SPECIAL_FRANCE} – protected portion`, envelope });

  await expect.poll(() => shownPortions(page)).toEqual([{ marking: SPECIAL_FRANCE, text: secret, notice: UNSIGNED }]);
  // Its labels agree: its author can still change it, which seals it again
  // under the label authority's signature.
  await expect(pluginPanel(page).getByTestId('portion-item').getByRole('button', { name: 'Change', exact: true })).toBeVisible();
});

// A change of the key that signs bound labels made as the hosting guide says
// keeps the replaced certificate among the previous certificates: the label
// authority still publishes its key, which verifies the bindings it signed,
// as long as that setting holds it and no configured list revokes it.
test('after a change of the key that signs bound labels, a portion sealed before opens without a warning while its certificate is kept, and with one once it is not', async ({
  page,
}) => {
  const secret = markedText('Fictional paragraph sealed before a change of key');
  const sealed = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  const previous = boundLabelCertificate();
  const kept = await newBoundLabelKey();
  const left = { ...kept, BINDING_PREVIOUS_CERTIFICATES: '' };
  const revoked = { ...kept, BINDING_REVOCATION_LISTS: await demoRevocationList(previous) };

  for (const [settings, notice] of [
    [kept, null],
    [left, UNSIGNED],
    [revoked, UNSIGNED],
  ] as const) {
    await withPolicySettings(settings, async () => {
      await openDocument(page, sealed.documentId);

      await expect.poll(() => shownPortions(page)).toEqual([{ marking: SPECIAL_FRANCE, text: secret, notice }]);
    });
  }
});

// The label authority publishes no key whose certificate status no fresh
// revocation list gives: the reader sees the warning of a binding it did not
// sign, and the check against the envelope attributes still decides.
test('a portion opens with a warning while no fresh revocation list gives the status of the certificate that signs bound labels', async ({ page }) => {
  const secret = markedText('Fictional paragraph read while the list is past its next update');
  const sealed = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: secret });

  await withPolicySettings({ BINDING_REVOCATION_LISTS: await staleDemoRevocationList() }, async () => {
    await openDocument(page, sealed.documentId);

    await expect.poll(() => shownPortions(page)).toEqual([{ marking: SPECIAL_FRANCE, text: secret, notice: UNSIGNED }]);
  });
});

// A panel holds the keys the label authority published when it opened: none
// of them verifies a binding signed after a change of the key that signs
// bound labels that keeps the previous certificate, and the panel asks for
// them again before taking the binding as unverified.
test('a portion sealed after a change of the key that signs bound labels opens without a warning in a panel opened before it', async ({ page }) => {
  const before = markedText('Fictional paragraph sealed before a change of key');
  const after = markedText('Fictional paragraph sealed after a change of key');
  await openNewDocument(page, 'exercise-northwind.docx');
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text: before });
  await expect.poll(() => shownPortions(page)).toEqual([{ marking: DIFFUSION_RESTREINTE, text: before, notice: null }]);

  await withPolicySettings(await newBoundLabelKey(), async () => {
    await insertPortion(page, { marking: SPECIAL_FRANCE, text: after });

    await expect.poll(() => shownPortions(page)).toEqual([
      { marking: DIFFUSION_RESTREINTE, text: before, notice: null },
      { marking: SPECIAL_FRANCE, text: after, notice: null },
    ]);
  });
});

// Panels wrote the label statement in the xml format before xml-structured.
// Readers find the label by its id and schema: such an envelope opens with its
// label signed, as before.
test('an envelope whose label statement is in the xml format opens with its label signed', async ({ page }) => {
  const text = markedText('Fictional paragraph whose label statement says xml');
  const sealed = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text });
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const frame = await pluginFrame(page);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2/1.1');
  const envelope = await envelopeWithLabelBoundByAuthority(
    sealed.envelope,
    labelXml,
    async (assertion, signingInput) => labelAuthoritySignature(frame, assertion, signingInput),
    { format: 'xml' },
  );
  await insertEnvelope(frame, { labelCode: 'DEMO-FR:2/1.1', labelXml, placeholder: `${SPECIAL_FRANCE} – protected portion`, envelope });
  const saved = await savedPortion(page, documentId);
  expect((await envelopeManifestOf(saved.envelope)).assertions.map(({ statementFormat }) => statementFormat)).toEqual(['xml']);

  await openDocument(page, documentId);

  await expect.poll(() => shownPortions(page)).toEqual([{ marking: SPECIAL_FRANCE, text, notice: null }]);
});

// The label authority signs a bound label without seeing the envelope: a
// person whose clearance allows a lower label, which names them as
// originator, can have it bound to an envelope they cannot open, and lower
// the label in clear to match. The envelope attributes give it away: no
// reader is shown that label, nor the text.
test('a lower label that the label authority bound to an envelope refuses the portion, in the panel and on its page', async ({ page, browser }) => {
  const sealed = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional paragraph under a forged label') });
  // bob's clearance allows DIFFUSION RESTREINTE, not SPÉCIAL FRANCE.
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  const documentId = await openNewDocument(bob, 'exercise-northwind.docx');
  const frame = await pluginFrame(bob);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2');
  const envelope = await envelopeWithLabelBoundByAuthority(sealed.envelope, labelXml, async (assertion, signingInput) =>
    labelAuthoritySignature(frame, assertion, signingInput),
  );
  expect(await labelBindingOf(envelope, boundLabelCertificate())).toEqual({
    header: { alg: 'ES256' },
    signedWith: true,
    coversAssertion: true,
  });
  await insertEnvelope(frame, { labelCode: 'DEMO-FR:2', labelXml, placeholder: `${DIFFUSION_RESTREINTE} – protected portion`, envelope });
  const forged = await savedPortion(bob, documentId);
  await bob.context().close();

  await openDocument(page, documentId);

  await expect.poll(() => shownPortions(page)).toEqual([{ marking: REFUSED_LABEL, text: null, notice: MISLABELLED }]);
  await page.goto(portionPagePath(forged));
  await expect(page.getByTestId('portion-notice')).toHaveText(MISLABELLED);
  await expect(page.getByTestId('portion-marking')).toHaveText(REFUSED_LABEL);
  await expect(page.getByTestId('portion-text')).toHaveCount(0);
});

// Without a bound label, the label in clear is checked against the envelope
// attributes instead.
test('an envelope without a bound label opens under a label in clear that gives its attributes, and is refused once that label is lowered', async ({
  page,
}) => {
  const secret = markedText('Fictional paragraph without a bound label');
  const sealed = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  const envelope = await envelopeWithoutLabelAssertion(sealed.envelope);
  await openNewDocument(page, 'exercise-northwind.docx');
  const frame = await pluginFrame(page);
  const labelXml = await labelXmlOf(frame, 'DEMO-FR', 'DEMO-FR:2/1.1');
  const portionId = await insertEnvelope(frame, { labelCode: 'DEMO-FR:2/1.1', labelXml, placeholder: `${SPECIAL_FRANCE} – protected portion`, envelope });
  await expect
    .poll(() => shownPortions(page))
    .toEqual([{ marking: SPECIAL_FRANCE, text: secret, notice: "The label bound to this portion's envelope cannot be read." }]);

  await relabelPortionTag(frame, portionId, 'DEMO-FR:2');

  await expect.poll(() => shownPortions(page)).toEqual([{ marking: REFUSED_LABEL, text: null, notice: MISLABELLED }]);
});

// OpenTDF answers a decision it could not make apart from a refusal: the
// panel shows a technical failure, and reads the portion once it can.
test('a portion whose access cannot be decided shows a technical failure, then reads', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional undecided paragraph');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  await leaveAndWaitForSave([page], documentId, 1);
  const panel = pluginPanel(page);

  await withUnreadableDirectory(async () => {
    await openDocument(page, documentId);
    await expect(panel.getByTestId('portion-notice')).toHaveText(['Could not decrypt (the key service could not decide whether you may read it).']);
  });
  await expect(panel.getByTestId('portion-text')).toHaveText([secret], { timeout: 60_000 });
  await expect(panel.getByTestId('portion-notice')).toHaveCount(0);
});

test('a portion that cannot be decrypted says why, and is read once it can be', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional retried paragraph');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  await leaveAndWaitForSave([page], documentId, 1);

  const relay = '**/api/opentdf/**';
  await page.route(relay, async (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: '{"code":"unavailable","message":"Fictional outage"}' }),
  );
  await openDocument(page, documentId);
  const panel = pluginPanel(page);
  await expect(panel.getByTestId('portion-notice')).toHaveText([/^Could not decrypt \(.+\)\.$/]);

  await page.unroute(relay);
  await expect(panel.getByTestId('portion-text')).toHaveText([secret]);
});

test('a text that cannot be encrypted is not inserted', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const platform = `${PLATFORM}/**`;
  await page.route(platform, async (route) => route.abort());
  const panel = pluginPanel(page);
  await fillPortionForm(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional unsealed paragraph') });

  await panel.getByRole('button', { name: 'Insert protected portion' }).click();

  await expect(panel.getByTestId('insertion-failure')).toContainText('The text could not be encrypted, so nothing was inserted');
  await page.unroute(platform);
  await expect(panel.getByTestId('portion-item')).toHaveCount(0);
  const docx = await forceSavedDocx(page, documentId, () => true);
  expect(docx.contentControls).toEqual([]);
  expect(docx.portionParts).toEqual([]);
});

// An envelope without attribute values would be handed to anyone signed in.
test('a label that gives no attribute value is not used to encrypt', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const attributes = '**/api/policy/policies/*/labels/attributes';
  await page.route(attributes, async (route) => route.fulfill({ json: { attributes: [] } }));
  const panel = pluginPanel(page);
  await fillPortionForm(page, { marking: SPECIAL_FRANCE, text: markedText('Fictional unrestricted paragraph') });

  await panel.getByRole('button', { name: 'Insert protected portion' }).click();

  await expect(panel.getByTestId('insertion-failure')).toContainText('The text could not be encrypted, so nothing was inserted');
  await page.unroute(attributes);
  await expect(panel.getByTestId('portion-item')).toHaveCount(0);
  const docx = await forceSavedDocx(page, documentId, () => true);
  expect(docx.portionParts).toEqual([]);
});

test('the panel refuses a text longer than 20,000 characters', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  const insert = panel.getByRole('button', { name: 'Insert protected portion' });
  await chooseLabel(newPortionForm(page), SPECIAL_FRANCE);
  const textbox = panel.getByRole('textbox', { name: 'Portion text' });

  const text = (length: number): string => `${PORTION_MARKER} ${'x'.repeat(length - PORTION_MARKER.length - 1)}`;
  await textbox.fill(text(20_001));
  await expect(panel.getByTestId('text-too-long')).toHaveText('A portion holds at most 20,000 characters.');
  await expect(insert).toBeDisabled();

  await textbox.fill(text(20_000));
  await expect(panel.getByTestId('text-too-long')).toHaveCount(0);
  await expect(insert).toBeEnabled();
});
