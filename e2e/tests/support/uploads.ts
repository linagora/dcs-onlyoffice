import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { placeSection } from './documents.ts';
import { BINDING_NAMESPACE, DOCX_TYPE, LABEL_NAMESPACE } from './docx.ts';
import { chooseLabel } from './labels.ts';

export interface UploadedFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

// The base label an upload asks for: the label the file carries, or one built
// step by step in the form, by its marking, from the label the file carries
// when it carries one.
export type RequestedLabel = 'carried' | { marking: string };

// The paths of the portal that an upload's form sends the file to: the
// form's own, and the one that reads the label of the file chosen.
export const UPLOAD_PATH = '/documents/upload';
export const UPLOAD_LABEL_PATH = '/documents/upload/label';

// The upload form of the portal's home page: the one of the documents outside
// any mission, or the one of the space of the mission given.
export function uploadForm(page: Page, mission: string | null = null): Locator {
  return placeSection(page, mission).locator('form.upload');
}

// The button of an upload form that uploads the file chosen.
export function uploadButton(form: Locator): Locator {
  return form.getByRole('button', { name: 'Upload', exact: true });
}

// Chooses a file in an upload form of the portal's home page, as `chooseFile`
// does, and gives the form.
export async function chooseUploadedFile(page: Page, file: UploadedFile, mission: string | null = null): Promise<Locator> {
  await page.goto('/');
  const form = uploadForm(page, mission);
  await chooseFile(form, file);
  return form;
}

// Chooses a file in an upload form, and waits for what the page's script
// then tells of it: the label that the portal read in the file, that it
// carries none, or why it cannot be uploaded there. A sealed copy opens in
// the browser first; one whose label the label authority did not sign waits
// for the person to go on.
export async function chooseFile(form: Locator, file: UploadedFile): Promise<void> {
  await form.getByLabel('DOCX or XLSX file, up to 20 MB').setInputFiles(file);
  const status = (state: string): Locator => form.locator(`[data-testid="upload-status"][data-state="${state}"]`);
  await expect(form.getByTestId('carried-label').or(form.getByTestId('no-carried-label')).or(status('refused')).or(status('warning'))).toBeVisible();
}

// Why an upload form does not upload a file, as it says as soon as the file
// is chosen; its button stays disabled.
export async function refusalOnChoice(page: Page, file: UploadedFile, mission: string | null = null): Promise<string> {
  const form = await chooseUploadedFile(page, file, mission);
  const status = form.getByTestId('upload-status');
  await expect(status).toHaveAttribute('data-state', 'refused');
  await expect(uploadButton(form)).toBeDisabled();
  return (await status.textContent()) ?? '';
}

// Fills an upload form of the portal's home page with a file to upload and
// its base label, ready to submit. Gives the form.
export async function fillUploadForm(page: Page, file: UploadedFile, label: RequestedLabel, mission: string | null = null): Promise<Locator> {
  const form = await chooseUploadedFile(page, file, mission);
  const carried = form.getByTestId('carried-label');
  if (label === 'carried') {
    await expect(carried).toBeVisible();
  } else {
    if (await carried.isVisible()) {
      await form.getByRole('button', { name: 'Change the base label' }).click();
    }
    await chooseLabel(form, label.marking);
  }
  await expect(uploadButton(form)).toBeEnabled();
  return form;
}

// Uploads a file through an upload form of the portal's home page, and gives
// the status of the portal's answer.
export async function upload(page: Page, file: UploadedFile, label: RequestedLabel, mission: string | null = null): Promise<number> {
  const form = await fillUploadForm(page, file, label, mission);
  const response = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === UPLOAD_PATH);
  await uploadButton(form).click();
  return (await response).status();
}

// Uploads a file with a base label, by its code, empty to keep the label the
// file carries, as someone altering the page could send it: from a form of
// their own, which the page's script does not check. Gives the status of the
// portal's answer, which the page then shows.
export async function forgedUpload(page: Page, file: UploadedFile, base: string, mission: string | null = null): Promise<number> {
  await page.goto('/');
  const response = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === UPLOAD_PATH);
  await page.evaluate(
    ({ name, mimeType, content, base, mission }) => {
      const form = document.createElement('form');
      form.method = 'post';
      form.action = '/documents/upload';
      form.enctype = 'multipart/form-data';
      const fields: Record<string, string> = mission === null ? { base } : { base, mission };
      for (const [field, value] of Object.entries(fields)) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = field;
        input.value = value;
        form.append(input);
      }
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'file';
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(content), (character) => character.charCodeAt(0))], name, { type: mimeType }));
      input.files = transfer.files;
      form.append(input);
      document.body.append(form);
      form.submit();
    },
    { name: file.name, mimeType: file.mimeType, content: file.buffer.toString('base64'), base, mission },
  );
  return (await response).status();
}

// A sealed copy as the export names it for download: after its document's
// file name, with the extension .tdf.
export function sealedCopyFile(copy: Buffer, documentFileName: string): UploadedFile {
  return { name: `${documentFileName}.tdf`, mimeType: 'application/octet-stream', buffer: copy };
}

// Chooses a sealed copy in the form of the documents outside any mission, and
// uploads the file inside, under the label it carries. The page's script opens
// the copy in the browser, and has the portal read the label of the file
// inside, which the form sends in the place of the copy.
export async function uploadSealedCopy(page: Page, copy: UploadedFile): Promise<void> {
  const form = await fillUploadForm(page, copy, 'carried');
  await uploadButton(form).click();
}

// Uploads a file with a base label, by its code, as the upload form of the
// documents outside any mission sends it, but without opening the editor
// that the portal's answer leads to: no editing session saves the document
// afterwards. Gives the id of the document stored.
export async function uploadedDocumentId(page: Page, file: UploadedFile, base: string): Promise<string> {
  await page.goto('/');
  const url = await page.evaluate(
    async ({ name, mimeType, content, base }) => {
      const form = new FormData();
      form.append('base', base);
      form.append('file', new Blob([Uint8Array.from(atob(content), (character) => character.charCodeAt(0))], { type: mimeType }), name);
      const response = await fetch('/documents/upload', { method: 'POST', body: form, credentials: 'same-origin' });
      return response.url;
    },
    { name: file.name, mimeType: file.mimeType, content: file.buffer.toString('base64'), base },
  );
  const documentId = /\/documents\/([a-z0-9-]+)\/edit$/.exec(new URL(url).pathname)?.[1];
  if (documentId === undefined) {
    throw new Error(`The upload led to ${url} rather than to the editor`);
  }
  return documentId;
}

const DEMO_TEMPLATE = new URL('../../../deploy/demo/documents/exercise-northwind.docx', import.meta.url);
const ALLIANCE_OID = '2.25.262009453715340211736487108547298361412';

// A report that a labelling tool of the alliance labelled ALLIANCE RESTRICTED
// released to the alliance: an ADatP-4778 binding of its document label,
// unsigned, and no base label part of the platform's.
export async function allianceReport(): Promise<UploadedFile> {
  const label =
    `<slab:originatorConfidentialityLabel xmlns:slab="${LABEL_NAMESPACE}"><slab:ConfidentialityInformation>` +
    `<slab:PolicyIdentifier URI="urn:oid:${ALLIANCE_OID}">DEMO-ALLIANCE</slab:PolicyIdentifier><slab:Classification>ALLIANCE RESTRICTED</slab:Classification>` +
    `<slab:Category Type="PERMISSIVE" TagName="Releasable To" URI="urn:oid:${ALLIANCE_OID}.2"><slab:GenericValue>ALLIANCE</slab:GenericValue></slab:Category>` +
    '</slab:ConfidentialityInformation></slab:originatorConfidentialityLabel>';
  const binding =
    `<mb:BindingInformation xmlns:mb="${BINDING_NAMESPACE}"><mb:MetadataBindingContainer><mb:MetadataBinding Id="mb-document">` +
    `<mb:Metadata>${label}</mb:Metadata><mb:DataReference URI="pack:///word/document.xml"/>` +
    '</mb:MetadataBinding></mb:MetadataBindingContainer></mb:BindingInformation>';
  return { name: 'Fictional alliance report.docx', mimeType: DOCX_TYPE, buffer: await withCustomXmlPart(await readFile(DEMO_TEMPLATE), binding, BINDING_NAMESPACE) };
}

// A DOCX with one more Custom XML part of the main document, with its
// properties part, relationships and content type, as another labelling tool
// would write it, under the name Office gives such parts unless another is
// given.
export async function withCustomXmlPart(docx: Buffer, xml: string, namespace: string, name: string | null = null): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  let number = 1;
  while (zip.file(`customXml/item${number}.xml`) !== null) {
    number += 1;
  }
  const part = name ?? `customXml/item${number}.xml`;
  zip.file(part, xml);
  zip.file(
    `customXml/itemProps${number}.xml`,
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ds:datastoreItem ds:itemID="{${randomUUID().toUpperCase()}}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${namespace}"/></ds:schemaRefs></ds:datastoreItem>`,
  );
  zip.file(
    `customXml/_rels/${part.slice('customXml/'.length)}.rels`,
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps${number}.xml"/></Relationships>`,
  );
  const relationships = (await zip.file('word/_rels/document.xml.rels')?.async('string')) ?? '';
  zip.file(
    'word/_rels/document.xml.rels',
    relationships.replace(
      '</Relationships>',
      `<Relationship Id="rIdTool${number}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../${part}"/></Relationships>`,
    ),
  );
  const types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
  zip.file(
    '[Content_Types].xml',
    types.replace('</Types>', `<Override PartName="/customXml/itemProps${number}.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>`),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

const LABEL_LIST_NAMESPACE = 'http://schemas.microsoft.com/office/2020/mipLabelMetadata';

// A tenant's sensitivity label properties, as [MS-OI29500] §3.11.2 shows Word
// writing them.
export function wordLabelProperties(labelId: string, tenant: string, firstPid: number): string {
  const values = [['Enabled', 'true'], ['SetDate', '2018-09-24T21:38:47-0800'], ['Method', 'Standard'], ['Name', 'Fictional label'], ['SiteId', tenant], ['ActionId', randomUUID()], ['ContentBits', '0']];
  return values
    .map(([attribute, value], index) => `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${firstPid + index}" name="MSIP_Label_${labelId}_${attribute}"><vt:lpwstr>${value}</vt:lpwstr></property>`)
    .join('');
}

// A Sensitivity Label Information element, as the examples of
// [MS-OFFCRYPTO] §3.12 write it, ids braced.
export function wordLabelElement(labelId: string, tenant: string): string {
  return `<clbl:label id="{${labelId}}" enabled="1" method="Standard" siteId="{${tenant}}" contentBits="0" removed="0" />`;
}

// A DOCX whose custom properties become the given ones, with a Sensitivity
// Label Information part, its relationship and its content type, as Word
// writes them in a tenant that turned co-authoring on.
export async function withLabelMetadata(docx: Buffer, metadata: { properties: string; labelList: string }): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file(
    'docProps/custom.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${metadata.properties}</Properties>`,
  );
  zip.file('docMetadata/LabelInfo.xml', `<?xml version="1.0" encoding="utf-8" standalone="yes"?><clbl:labelList xmlns:clbl="${LABEL_LIST_NAMESPACE}">${metadata.labelList}</clbl:labelList>`);
  const relationships = (await zip.file('_rels/.rels')?.async('string')) ?? '';
  zip.file(
    '_rels/.rels',
    relationships.replace('</Relationships>', '<Relationship Id="rIdLabels" Type="http://schemas.microsoft.com/office/2020/02/relationships/classificationlabels" Target="docMetadata/LabelInfo.xml"/></Relationships>'),
  );
  const types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
  zip.file('[Content_Types].xml', types.replace('</Types>', '<Override PartName="/docMetadata/LabelInfo.xml" ContentType="application/vnd.ms-office.classificationlabels+xml"/></Types>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}
