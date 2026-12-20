import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createBrowserSession } from "../src/worker/browser-session.js";

// Real Chromium: a picture of an element is only worth testing against a
// browser that draws it.
const PAGE = `<!doctype html><html lang="en"><head><title>t</title><style>body{min-height:1200px}</style></head><body>
<h1>Members</h1><p class="faint" style="color:#ccc">Dues are due Friday.</p>
<button class="go">Go</button><p hidden>Not shown</p><script>document.title="t"</script></body></html>`;

async function withSite(fn) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const profileDir = mkdtempSync(path.join(tmpdir(), "wg-evidence-"));
  const session = createBrowserSession({ headed: false, profileDir, log: () => {} });
  try {
    await fn(session, `http://127.0.0.1:${server.address().port}/`);
  } finally {
    await session.close();
    server.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
}

test("the session photographs a flagged element as a small JPEG, and says when the element is gone", async () => {
  await withSite(async (session, url) => {
    await session.fetchPage(url);

    const shot = await session.scanner.capture({ selector: "p.faint" });
    assert.equal(shot.found, true);
    assert.equal(shot.image.subarray(0, 3).toString("hex"), "ffd8ff");
    assert.ok(shot.image.length < 60000, `image is ${shot.image.length} bytes`);
    assert.ok(shot.width <= 600);

    const gone = await session.scanner.capture({ selector: "p.removed" });
    assert.equal(gone.found, false);
    assert.equal(gone.image, undefined);
  });
});

test("the session reads the text a person sees, without hidden text", async () => {
  await withSite(async (session, url) => {
    await session.fetchPage(url);
    const text = await session.scanner.visibleText();
    assert.match(text, /Members/);
    assert.match(text, /Dues are due Friday\./);
    assert.doesNotMatch(text, /Not shown/);
  });
});

test("the picture marks the element with a box, wide enough to show what is around it, and leaves the page as it was", async () => {
  await withSite(async (session, url) => {
    await session.fetchPage(url);
    const shot = await session.scanner.capture({ selector: "button.go" });
    assert.ok(shot.width >= 480, `width ${shot.width}`);
    assert.ok(shot.height >= 200, `height ${shot.height}`);
    // A second picture of a different element finds no leftover box.
    const again = await session.scanner.capture({ selector: "[data-wg-mark]" });
    assert.equal(again.found, false);
  });
});

