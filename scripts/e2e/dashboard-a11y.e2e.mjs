// The dashboard must pass the checks it runs on other sites: axe-core with the
// WCAG 2.1 A and AA rules, on each view and modal, in every theme.
//   node --test scripts/e2e/dashboard-a11y.e2e.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

import { createServer } from "../../src/app/create-server.js";
import { InMemoryRepository } from "../../src/app/repositories/in-memory.js";
import { BackendService } from "../../src/app/service.js";

const targetId = "11111111-1111-4111-8111-111111111111";
const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0";
const olderRunId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

function repository() {
  const findings = [];
  const findingInstances = [];
  const rules = ["image-alt", "label", "color-contrast", "link-name"];
  const severities = ["critical", "serious", "moderate", "minor"];
  for (let n = 0; n < 8; n += 1) {
    const id = randomUUID();
    const url = `https://site.test/section-${n % 2}/page-${n}`;
    findings.push({
      id, scanTargetId: targetId, fingerprint: `fp-${n}`, ruleId: rules[n % 4],
      severity: severities[n % 4], status: "open", ignoreExpiresAt: null
    });
    findingInstances.push({
      id: randomUUID(), findingId: id, scanRunId: runId, pageId: `page-${n}`, rawUrl: url, normalizedUrl: url,
      normalizedSelector: "main a", rawSelector: `#item-${n}`, snippet: `<a id="item-${n}"></a>`,
      detectedAt: "2026-12-17T10:00:00.000Z", diffStatus: "new"
    });
  }
  return new InMemoryRepository({
    scanTargets: [{ id: targetId, siteKey: "doc", environment: "prod", branch: "main", baseUrl: "https://site.test" }],
    scanRuns: [{
      id: runId, scanTargetId: targetId, mode: "full", state: "completed", reason: "a11y",
      scanOptions: { max_pages: 25, max_depth: 2, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
      scannerContext: {}, pagesScanned: 8, findingsTotal: 8, newCount: 8, resolvedCount: 0, persistentCount: 0,
      startedAt: "2026-12-17T10:00:00.000Z", completedAt: "2026-12-17T10:05:00.000Z"
    }, {
      // An older scan, which can be deleted; the latest full scan cannot.
      id: olderRunId, scanTargetId: targetId, mode: "full", state: "completed", reason: "a11y",
      scanOptions: { max_pages: 25, max_depth: 2, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
      scannerContext: {}, pagesScanned: 8, findingsTotal: 0, newCount: 0, resolvedCount: 0, persistentCount: 0,
      startedAt: "2026-12-01T10:00:00.000Z", completedAt: "2026-12-01T10:05:00.000Z"
    }],
    findings,
    findingInstances
  });
}

async function startApp() {
  const service = new BackendService({
    repository: repository(),
    scanOptionsDefaults: { max_pages: 25, max_depth: 3, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
    scannerContext: {
      engine: "axe-core", engine_version: "4.14.1", browser: "chromium", browser_version: "1.66.0",
      viewport: "1440x900", user_agent: "e2e", fingerprint_version: "fp-v1", normalization_version: "norm-v1"
    }
  });
  const server = createServer({ service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

const reportUrl = "/reports/compliance?site_key=doc&environment=prod&branch=main&format=html";

const views = [
  { name: "run list", hash: "#/runs", ready: (page) => page.getByText("Showing 1–2 of 2 runs").waitFor() },
  { name: "run detail", hash: `#/runs/${runId}`, ready: (page) => page.getByText("Showing 1–8 of 8 findings").waitFor() },
  {
    name: "compliance report",
    url: reportUrl,
    ready: (page) => page.getByRole("heading", { level: 1 }).waitFor()
  },
  {
    name: "new scan dialog",
    hash: "#/runs",
    ready: async (page) => {
      await page.getByRole("button", { name: "Add site + start scan" }).first().click();
      await page.getByRole("dialog").waitFor();
    }
  },
  {
    name: "delete dialog",
    hash: `#/runs/${olderRunId}`,
    ready: async (page) => {
      await page.getByText("Scan settings", { exact: true }).click();
      await page.getByRole("button", { name: "Delete run" }).click();
      await page.getByLabel("Your name").fill("Dana Lee");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("dialog", { name: "Remove this scan run?" }).waitFor();
    }
  }
];

test("the dashboard has no WCAG 2.1 A or AA violations in any view or theme", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  const problems = [];
  try {
    for (const theme of ["light", "dark", "code"]) {
      for (const view of views) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        await page.goto(view.url ? `${app.baseUrl}${view.url}` : `${app.baseUrl}/dashboard?theme=${theme}${view.hash}`);
        await view.ready(page);
        const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        for (const violation of result.violations) {
          problems.push(`${theme} / ${view.name}: ${violation.id} (${violation.nodes.length}) ${violation.nodes[0].target.join(" ")}`);
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
    app.server.close();
  }
  assert.deepEqual(problems, []);
});

test("the dashboard works by keyboard and tells screen reader users what changed", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    await page.getByText("Showing 1–2 of 2 runs").waitFor();

    // Landmarks and a way past the header.
    assert.equal(await page.locator("main").count(), 1);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Skip to main content");
    assert.match(await page.title(), /Runs/);

    // A dialog takes focus, keeps it, and gives it back.
    const opener = page.getByRole("button", { name: "Add site + start scan" }).first();
    await opener.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true);
    for (let n = 0; n < 40; n += 1) {
      await page.keyboard.press("Tab");
      assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true, `Tab ${n + 1} left the dialog`);
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await opener.evaluate((node) => node === document.activeElement), true);

    // Opening a run moves focus to its heading and names the page.
    await page.locator(".row-link", { hasText: "doc" }).first().click();
    await page.getByText("Showing 1–8 of 8 findings").waitFor();
    assert.match(await page.title(), /doc/);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "H2");

    // Every id on the page is unique, so every label points at one control.
    const duplicates = await page.evaluate(() => {
      const seen = new Map();
      for (const node of document.querySelectorAll("[id]")) seen.set(node.id, (seen.get(node.id) ?? 0) + 1);
      return [...seen].filter(([, count]) => count > 1).map(([id]) => id);
    });
    assert.deepEqual(duplicates, []);

    // Copying says so to assistive technology.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy selector: #item-0", exact: true }).first().click();
    await page.getByRole("status").filter({ hasText: "Copied" }).waitFor({ state: "attached" });
  } finally {
    await browser.close();
    app.server.close();
  }
});
