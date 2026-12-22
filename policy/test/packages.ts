import JSZip from 'jszip';

const WORD_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// The smallest WordprocessingML package: a main document part, without the
// relationships part, styles, notes or document properties that Word and
// ONLYOFFICE add, whose body holds the given content controls' tags.
export async function minimalDocx(tags: string[] = [], customXml: string[] = []): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  const controls = tags.map((tag) => `<w:sdt><w:sdtPr><w:tag w:val="${tag.replaceAll('"', '&quot;')}"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Fictional placeholder</w:t></w:r></w:p></w:sdtContent></w:sdt>`);
  zip.file('word/document.xml', `<w:document xmlns:w="${WORD_NAMESPACE}"><w:body>${controls.join('')}<w:p><w:r><w:t>Fictional text in clear</w:t></w:r></w:p></w:body></w:document>`);
  customXml.forEach((xml, index) => zip.file(`customXml/item${index + 1}.xml`, xml));
  return zip.generateAsync({ type: 'uint8array' });
}
