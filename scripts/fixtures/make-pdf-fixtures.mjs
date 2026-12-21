// Makes the PDF fixtures in fixtures/pdf:
// - untagged.pdf: no tags, title or language. Fails PDF/UA-1.
// - tagged.pdf: tagged, with a title, language and PDF/UA metadata. Passes
//   veraPDF's PDF/UA-1 checks.
// Run with: node scripts/fixtures/make-pdf-fixtures.mjs
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const out = new URL("../../fixtures/pdf/", import.meta.url).pathname;

const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/"><pdfuaid:part>1</pdfuaid:part></rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Example tagged notice</rdf:li></rdf:Alt></dc:title></rdf:Description>
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

// Chromium writes no XMP metadata, which PDF/UA-1 needs. Add it with an
// incremental update: a metadata stream and a catalog that points at it.
function addXmpMetadata(pdf) {
  const text = pdf.toString("latin1");
  const size = Number(/\/Size (\d+)/.exec(text.slice(text.lastIndexOf("trailer")))[1]);
  const rootId = Number(/\/Root (\d+) 0 R/.exec(text)[1]);
  const catalogStart = text.indexOf(`${rootId} 0 obj`);
  const catalogBody = text.slice(catalogStart, text.indexOf("endobj", catalogStart));
  const dict = catalogBody.slice(catalogBody.indexOf("<<"), catalogBody.lastIndexOf(">>"));
  const info = /\/Info (\d+) 0 R/.exec(text);
  const prevXref = Number(/startxref\s+(\d+)/.exec(text.slice(text.lastIndexOf("startxref")))[1]);
  const metaId = size;
  let body = "\n";
  const offsets = {};
  offsets[metaId] = pdf.length + Buffer.byteLength(body, "latin1");
  body += `${metaId} 0 obj\n<</Type /Metadata /Subtype /XML /Length ${Buffer.byteLength(xmp, "utf8")}>>\nstream\n${xmp}\nendstream\nendobj\n`;
  offsets[rootId] = pdf.length + Buffer.byteLength(body, "utf8");
  body += `${rootId} 0 obj\n${dict}\n/Metadata ${metaId} 0 R>>\nendobj\n`;
  const xrefOffset = pdf.length + Buffer.byteLength(body, "utf8");
  const entry = (id) => `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  body += `xref\n${rootId} 1\n${entry(rootId)}${metaId} 1\n${entry(metaId)}`;
  body += `trailer\n<</Size ${metaId + 1} /Root ${rootId} 0 R${info ? ` /Info ${info[1]} 0 R` : ""} /Prev ${prevXref}>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(body, "utf8")]);
}

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<!doctype html><html lang="en"><head><title>Example tagged notice</title></head><body><h1>Public notice</h1><p>This is a test document for example.gov.</p></body></html>`);
await page.pdf({ path: `${out}tagged.pdf`, tagged: true, outline: true });
await writeFile(`${out}tagged.pdf`, addXmpMetadata(await readFile(`${out}tagged.pdf`)));
await page.setContent(`<!doctype html><html><head></head><body><h1>Public notice</h1><p>Untagged test document.</p></body></html>`);
await page.pdf({ path: `${out}untagged.pdf`, tagged: false });
await browser.close();
