// Dashboard e2e for attended scans: an active run links to the live browser,
// and a paused run shows why. Runs the real app server in-process on the
// in-memory repository, so it needs Chromium but not the Docker stack.
//   node --test scripts/e2e/live-browser.e2e.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

import { createServer } from "../../src/app/create-server.js";
import { InMemoryRepository } from "../../src/app/repositories/in-memory.js";
import { BackendService } from "../../src/app/service.js";

const liveUrl = "/live/vnc.html?autoconnect=1&resize=scale&path=live/websockify";

async function startApp() {
  process.env.LIVE_BROWSER_URL = liveUrl;
  const repository = new InMemoryRepository({
    scanTargets: [{ id: "11111111-1111-4111-8111-111111111111", siteKey: "doc", environment: "prod", branch: "main", baseUrl: "https://site.test" }]
  });
  const service = new BackendService({
    repository,
    scanOptionsDefaults: { max_pages: 25, max_depth: 3, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
    scannerContext: {
      engine: "axe-core", engine_version: "4.14.1", browser: "chromium", browser_version: "1.66.0",
      viewport: "1440x900", user_agent: "e2e", fingerprint_version: "fp-v1", normalization_version: "norm-v1"
    }
  });
  const server = createServer({ service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await (await fetch(`${baseUrl}/scan-runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scan_target: { site_key: "doc", environment: "prod", branch: "main", base_url: "https://site.test" } })
  })).json();
  return { server, repository, baseUrl, runId: created.run.id };
}

test("run detail links an active run to the live browser and shows a pause", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    Object.assign(app.repository.scanRuns.get(app.runId), {
      state: "running",
      attention: "Paused at https://site.test/ (HTTP 403). Open the live browser and clear it; the scan resumes on its own.",
      pagesScanned: 3,
      findingsTotal: 4,
      lastPageUrl: "https://site.test/about",
      completedAt: null
    });
    app.repository.scanRuns.get(app.runId).scanOptions.max_pages = 25;

    await page.goto(`${app.baseUrl}/dashboard#/runs/${app.runId}`);
    const link = page.locator(".run-head").getByRole("link", { name: "Live browser" });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), liveUrl);
    assert.equal(await link.getAttribute("target"), "_blank");
    await page.getByText("Paused at https://site.test/ (HTTP 403)").first().waitFor();
    const embedded = page.locator('iframe[title="Live view of the scanner\'s browser"]');
    assert.equal(await embedded.getAttribute("src"), liveUrl);

    // While it runs, the live view comes right after the run's header: the
    // result panels are empty until the scan finishes.
    await page.getByRole("link", { name: "Jump to the live view" }).first().waitFor();
    // Progress in words, not a row of zeros.
    await page.getByText("Checked 3 of up to 25 pages. 4 findings so far.").waitFor();
    await page.getByText("Last page checked: https://site.test/about").waitFor();
    assert.equal(await page.locator(".summary-card").count(), 0);
    assert.equal(await page.getByText("Not finished").count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Fix once, clear many" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Needs a person" }).count(), 0);
    await page.getByText("Results appear here when the scan finishes.").waitFor();
    await page.getByRole("link", { name: "Jump to the live view" }).first().click();
    await page.waitForTimeout(200);
    assert.match(page.url(), new RegExp(`#/runs/${app.runId}$`), "the run stays open");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "live-embed");

    Object.assign(app.repository.scanRuns.get(app.runId), { state: "completed", attention: null });
    await page.reload();
    await page.locator(".run-head .eyebrow", { hasText: "Full scan" }).waitFor();
    assert.equal(await page.locator(".run-head").getByRole("link", { name: "Live browser" }).count(), 0);
    assert.equal(await page.locator("#live-embed").isVisible(), false);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("run detail says why a run failed and which pages a run could not check", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    Object.assign(app.repository.scanRuns.get(app.runId), {
      state: "completed",
      stopReason: "Stopped after 3 throttled responses in a row from site.test.",
      pagesFailed: [{ url: "https://site.test/blocked", error: "HTTP 403" }],
      pagesSkippedByRobots: ["https://site.test/private"]
    });
    await page.goto(`${app.baseUrl}/dashboard#/runs/${app.runId}`);
    await page.getByText("Stopped after 3 throttled responses in a row from site.test.").waitFor();
    await page.getByText("1 page could not be checked").waitFor();
    await page.getByText("https://site.test/blocked: HTTP 403").waitFor({ state: "attached" });
    await page.getByText("1 page skipped by robots.txt").waitFor();

    Object.assign(app.repository.scanRuns.get(app.runId), {
      state: "failed", stopReason: null, pagesFailed: [], pagesSkippedByRobots: [],
      failureReason: "Failed to fetch https://site.test/: 403"
    });
    await page.reload();
    await page.getByText("Failed to fetch https://site.test/: 403").waitFor();
    await page.getByText("The site refused the scanner (HTTP 403).").waitFor();
    await page.getByText("Nothing was marked new or resolved.").waitFor();
    assert.equal(await page.locator(".summary-card", { hasText: "Resolved" }).count(), 0, "a failed run shows no diff counts");
    // One panel says what happened; the empty result panels are gone.
    assert.equal(await page.getByRole("heading", { name: "Fix once, clear many" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Needs a person" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 1);
    // The run list puts the reason beside the state.
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    const row = page.locator("tr", { has: page.locator(`a[href="#/runs/${app.runId}"]`) });
    await row.getByText("The site refused the scanner (HTTP 403)").waitFor();

    Object.assign(app.repository.scanRuns.get(app.runId), { failureReason: null });
    await page.goto(`${app.baseUrl}/dashboard#/runs/${app.runId}`);
    await page.getByText("No reason was recorded for this failure.").waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a person can cancel a scan from the run view", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${app.runId}`);
    await page.locator(".run-head").getByRole("button", { name: "Cancel scan" }).click();
    await page.locator(".run-head").getByText("cancelled", { exact: true }).waitFor();
    assert.equal(await page.locator(".run-head").getByRole("button", { name: "Cancel scan" }).count(), 0);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("run detail warns when pages scanned without their stylesheets", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    Object.assign(app.repository.scanRuns.get(app.runId), {
      state: "completed",
      pagesMissingStyles: [{ url: "https://site.test/", stylesheets: ["http://localhost:1313/css/style.css"] }]
    });
    await page.goto(`${app.baseUrl}/dashboard#/runs/${app.runId}`);
    await page.getByText("1 page loaded without some of its stylesheets").waitFor();
    await page.getByText("https://site.test/: http://localhost:1313/css/style.css").waitFor({ state: "attached" });
  } finally {
    await browser.close();
    app.server.close();
  }
});
