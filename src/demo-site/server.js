import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { demoSitePort } from "../config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(__dirname, "../../fixtures/demo-site");

const routeMap = new Map([
  ["/", "index.html"],
  ["/intake", "intake.html"],
  ["/policies/123", "policy-123.html"],
  ["/policies/124", "policy-124.html"],
  ["/about", "about.html"]
]);

// Plain-text routes: robots.txt names the sitemap, and the sitemap lists
// /about, which no page links to.
const textRoutes = new Map([
  ["/robots.txt", ["text/plain", "User-agent: *\nAllow: /\nSitemap: http://demo-site:8081/sitemap.xml\n"]],
  ["/sitemap.xml", ["application/xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://demo-site:8081/</loc></url><url><loc>http://demo-site:8081/about</loc></url></urlset>\n']]
]);

// PDFs for the veraPDF check: the annual report is untagged and fails
// PDF/UA-1; the public notice is tagged and passes.
const pdfRoutes = new Map([
  ["/forms/annual-report.pdf", "untagged.pdf"],
  ["/forms/public-notice.pdf", "tagged.pdf"]
]);
const pdfRoot = path.resolve(__dirname, "../../fixtures/pdf");

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const pdf = pdfRoutes.get(url.pathname);
  if (pdf) {
    const bytes = await fs.readFile(path.join(pdfRoot, pdf));
    response.writeHead(200, { "content-type": "application/pdf", "content-length": bytes.length });
    response.end(bytes);
    return;
  }
  const filename = routeMap.get(url.pathname);
  const text = textRoutes.get(url.pathname);
  if (text) {
    response.writeHead(200, { "content-type": text[0] });
    response.end(text[1]);
    return;
  }

  if (!filename) {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
    return;
  }

  const body = await fs.readFile(path.join(fixtureRoot, filename), "utf8");
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
});

server.listen(demoSitePort, () => {
  console.log(`Demo site listening on http://0.0.0.0:${demoSitePort}`);
});
