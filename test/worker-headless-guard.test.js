import test from "node:test";
import assert from "node:assert/strict";

import { createBrowserSession, headlessMayScan } from "../src/worker/browser-session.js";
import { StopScanError } from "../src/worker/politeness.js";

test("a headless browser scans only local and dev hosts", () => {
  for (const url of ["http://localhost:1313/", "http://127.0.0.1:8080/x", "http://demo-site/", "http://host.docker.internal:1313/", "http://192.168.1.20/", "http://10.0.0.5/", "http://site.localhost/"]) {
    assert.equal(headlessMayScan(url), true, url);
  }
  for (const url of ["https://example.org/", "https://www.example.com/", "http://8.8.8.8/"]) {
    assert.equal(headlessMayScan(url), false, url);
  }
});

test("a headless session stops the scan before loading a public site", async () => {
  const session = createBrowserSession({ headed: false, profileDir: "/nonexistent", log: () => {} });
  await assert.rejects(session.fetchPage("https://example.org/"), (error) => error instanceof StopScanError && /headed/.test(error.message));
  await session.close();
});
