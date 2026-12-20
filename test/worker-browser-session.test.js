import test from "node:test";
import assert from "node:assert/strict";

import { createBrowserSession } from "../src/worker/browser-session.js";
import { createFakeBrowser } from "./helpers/fake-browser.js";

const quiet = () => {};

test("a blocked page pauses, flags attention, and resumes when the person's reload succeeds", async () => {
  const fake = createFakeBrowser({
    routes: { "https://site.test/": [{ status: 403, html: "denied" }] },
    personLoads: [{ status: 200, html: "<html>home</html>" }]
  });
  const attention = [];
  const session = createBrowserSession({
    headed: true,
    loadModules: fake.loadModules,
    log: quiet,
    onAttention: async (message) => attention.push(message)
  });

  const page = await session.fetchPage("https://site.test/");

  assert.equal(page.status, 200);
  assert.equal(page.html, "<html>home</html>");
  assert.equal(attention.length, 2);
  assert.match(attention[0], /Paused at https:\/\/site\.test\/ \(HTTP 403\)/);
  assert.equal(attention[1], null);
});

test("a challenge page served with 200 also pauses, and stays paused until the challenge is gone", async () => {
  const fake = createFakeBrowser({
    routes: { "https://site.test/": [{ status: 200, title: "Just a moment..." }] },
    personLoads: [
      { status: 200, title: "Just a moment..." },
      { status: 200, title: "Home", html: "<html>home</html>" }
    ]
  });
  const attention = [];
  const session = createBrowserSession({
    headed: true,
    loadModules: fake.loadModules,
    log: quiet,
    onAttention: async (message) => attention.push(message)
  });

  const page = await session.fetchPage("https://site.test/");

  assert.equal(page.html, "<html>home</html>");
  assert.match(attention[0], /challenge page/);
  assert.equal(attention.at(-1), null);
});

test("when nobody clears the block in time, attention is cleared and the scan is told to stop", async () => {
  const fake = createFakeBrowser({ routes: { "https://site.test/": [{ status: 403 }] } });
  const attention = [];
  const session = createBrowserSession({
    headed: true,
    attendTimeoutMs: 50,
    loadModules: fake.loadModules,
    log: quiet,
    onAttention: async (message) => attention.push(message)
  });

  const { StopScanError } = await import("../src/worker/politeness.js");
  await assert.rejects(session.fetchPage("https://site.test/"), (error) =>
    error instanceof StopScanError && /Nobody cleared the block/.test(error.message));
  assert.equal(attention.at(-1), null);
});

test("headless sessions hand blocks to backoff instead of pausing", async () => {
  const { HttpStatusError, ThrottledError } = await import("../src/worker/politeness.js");
  const fake = createFakeBrowser({
    routes: {
      "https://site.test/busy": [{ status: 429, headers: { "retry-after": "30" } }],
      "https://site.test/denied": [{ status: 403 }]
    }
  });
  const session = createBrowserSession({ headed: false, loadModules: fake.loadModules, log: quiet });

  await assert.rejects(session.fetchPage("https://site.test/busy"), (error) => {
    assert.ok(error instanceof ThrottledError);
    assert.equal(error.retryAfterMs, 30000);
    return true;
  });
  await assert.rejects(session.fetchPage("https://site.test/denied"), (error) => {
    assert.ok(error instanceof HttpStatusError);
    assert.equal(error.status, 403);
    return true;
  });
});

test("an attended session opens a full window without crash prompts and says when no scan is running", async () => {
  const fake = createFakeBrowser();
  const session = createBrowserSession({ headed: true, loadModules: fake.loadModules, log: quiet });
  await session.fetchPage("https://site.test/");
  assert.ok(fake.launches[0].args.includes("--hide-crash-restore-bubble"));
  assert.ok(fake.launches[0].args.includes("--window-position=0,0"));

  await session.idle();
  assert.match(await fake.page.content(), /No scan is running/);
});

test("if a person navigates the window between load and scan, the page is reloaded before it is scanned", async () => {
  const fake = createFakeBrowser();
  const scannedUrls = [];
  fake.loadModules = (async (original) => {
    const modules = await original();
    return {
      ...modules,
      AxeBuilder: class {
        constructor({ page }) { this.page = page; }
        withTags() { return this; }
        async analyze() { scannedUrls.push(this.page.url()); return { violations: [] }; }
      }
    };
  }).bind(null, fake.loadModules);
  const session = createBrowserSession({ headed: true, loadModules: fake.loadModules, log: quiet });
  await session.fetchPage("https://site.test/a");
  await fake.page.goto("https://site.test/somewhere-else");
  await session.scanner.scanPage({ url: "https://site.test/a", job: { compliance_profile: { axe_tags: ["wcag2a"] }, scan_options: { dark_mode: false } } });
  assert.deepEqual(scannedUrls, ["https://site.test/a"]);
});

test("the session reports the browser it really ran, for the run's record", async () => {
  const fake = createFakeBrowser();
  const session = createBrowserSession({ headed: true, loadModules: fake.loadModules, log: quiet });
  await session.fetchPage("https://site.test/");
  assert.deepEqual(await session.describe(), {
    browser: "chromium",
    browser_version: "141.0.7390.37",
    user_agent: "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.37 Safari/537.36"
  });
});

test("a page whose stylesheets did not load says which, since contrast results on it are wrong", async () => {
  const fake = createFakeBrowser({
    routes: {
      "https://site.test/": [{ status: 200, missingStyles: ["http://localhost:1313/css/style.css"] }],
      "https://site.test/ok": [{ status: 200 }]
    }
  });
  const session = createBrowserSession({ headed: false, loadModules: fake.loadModules, log: quiet });

  assert.deepEqual((await session.fetchPage("https://site.test/")).missingStyles, ["http://localhost:1313/css/style.css"]);
  assert.equal((await session.fetchPage("https://site.test/ok")).missingStyles, undefined);
});
