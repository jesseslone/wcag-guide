import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createBrowserSession } from "../src/worker/browser-session.js";

// Real Chromium: whether focus can reach an element, and whether it shows,
// only a browser can say.
const PAGE = `<!doctype html><html lang="en"><head><title>t</title><style>
  .toggle { cursor: pointer; }
  a.plain:focus { outline: none; }
  label { cursor: pointer; }
</style></head><body>
<div class="toggle" onclick="document.body.classList.toggle('dark')"><span>Theme</span></div>
<a href="#a">Shows focus</a>
<a class="plain" href="#b">Hides focus</a>
<button style="cursor:pointer">Fine</button>
<label for="x">Name</label><input id="x">
</body></html>`;

async function withSite(fn) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const profileDir = mkdtempSync(path.join(tmpdir(), "wg-keyboard-"));
  const session = createBrowserSession({ headed: false, profileDir, log: () => {} });
  try {
    await fn(session, `http://127.0.0.1:${server.address().port}/`);
  } finally {
    await session.close();
    server.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
}

test("the keyboard check flags a clickable element Tab cannot reach, and a link that hides its focus", async () => {
  await withSite(async (session, url) => {
    await session.fetchPage(url);
    const items = await session.scanner.keyboardCheck();
    const byRule = (rule) => items.filter((item) => item.rule_id === rule).map((item) => item.selector);

    assert.deepEqual(byRule("keyboard-unreachable"), ["div.toggle"], "only the outer clickable div; the label and its span are fine");
    assert.deepEqual(byRule("focus-not-visible"), ["a.plain"]);
    assert.ok(items.every((item) => item.result_type === "keyboard" && item.snippet && item.failure_summary && item.rule_tags.length > 0));
  });
});
