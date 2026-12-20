import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createBrowserSession } from "../src/worker/browser-session.js";

// Fine in light; in dark, grey text on a near-black background.
const PAGE = `<!doctype html><html lang="en"><head><title>t</title><style>
  body { background: #fff; color: #111; }
  @media (prefers-color-scheme: dark) { body { background: #111; } .note { color: #333; } }
</style></head><body><main><h1>Dues</h1><p class="note">Dues are due Friday.</p></main></body></html>`;

async function withSite(fn) {
  const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const profileDir = mkdtempSync(path.join(tmpdir(), "wg-dark-"));
  const session = createBrowserSession({ headed: false, profileDir, log: () => {} });
  try {
    await fn(session, `http://127.0.0.1:${server.address().port}/`);
  } finally {
    await session.close();
    server.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
}

const profile = { axe_tags: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] };

test("a site with a dark mode is checked in dark mode by default, and what only fails there is marked", async () => {
  await withSite(async (session, url) => {
    await session.fetchPage(url);
    const light = await session.scanner.scanPage({ job: { compliance_profile: profile, scan_options: { dark_mode: false } } });
    assert.equal(light.filter((item) => item.rule_id === "color-contrast" && !item.result_type).length, 0, "dark_mode: false turns it off");

    const both = await session.scanner.scanPage({ job: { compliance_profile: profile, scan_options: {} } });
    const dark = both.filter((item) => item.rule_id === "color-contrast" && !item.result_type);
    assert.equal(dark.length, 1);
    assert.match(dark[0].snippet, /class="note"/);
    assert.match(dark[0].summary, /^In dark mode:/);
    assert.equal(await session.scanner.colorScheme(), "light", "the page is back in light for what follows");
  });
});

test("a problem found only in dark mode can be photographed in dark mode, and the page goes back to light", async () => {
  await withSite(async (session, url) => {
    await session.fetchPage(url);
    const light = await session.scanner.capture({ selector: "p.note" });
    const dark = await session.scanner.capture({ selector: "p.note", colorScheme: "dark" });
    assert.equal(dark.found, true);
    assert.notDeepEqual(dark.image, light.image);
    assert.equal(await session.scanner.colorScheme(), "light");
  });
});
