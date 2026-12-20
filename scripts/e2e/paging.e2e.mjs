// Dashboard e2e: long lists say how much they hold and page through it.
// Runs the real app server in-process on the in-memory repository.
//   node --test scripts/e2e/paging.e2e.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

import { createServer } from "../../src/app/create-server.js";
import { InMemoryRepository } from "../../src/app/repositories/in-memory.js";
import { BackendService } from "../../src/app/service.js";

const targetId = "11111111-1111-4111-8111-111111111111";
const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0";

function seed(findingCount) {
  const findings = [];
  const findingInstances = [];
  for (let n = 0; n < findingCount; n += 1) {
    const id = randomUUID();
    const url = `https://site.test/page-${String(n).padStart(3, "0")}`;
    findings.push({
      id, scanTargetId: targetId, fingerprint: `fp-${n}`, ruleId: "image-alt",
      severity: n === findingCount - 1 ? "critical" : "serious", status: "open", ignoreExpiresAt: null
    });
    findingInstances.push({
      id: randomUUID(), findingId: id, scanRunId: runId, pageId: `page-${n}`, rawUrl: url, normalizedUrl: url,
      normalizedSelector: "img", rawSelector: `img#photo-${n}`, snippet: "<img>", detectedAt: "2026-12-17T10:00:00.000Z"
    });
  }
  return new InMemoryRepository({
    scanTargets: [{ id: targetId, siteKey: "doc", environment: "prod", branch: "main", baseUrl: "https://site.test" }],
    scanRuns: [{
      id: runId, scanTargetId: targetId, mode: "full", state: "completed", reason: "e2e",
      scanOptions: {}, scannerContext: {}, pagesScanned: findingCount, findingsTotal: findingCount,
      newCount: findingCount, resolvedCount: 0, persistentCount: 0,
      startedAt: "2026-12-17T10:00:00.000Z", completedAt: "2026-12-17T10:05:00.000Z"
    }],
    findings,
    findingInstances
  });
}

async function startApp(repository) {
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
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("a run's findings list shows its size, puts critical first and pages through the rest", async () => {
  const app = await startApp(seed(120));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runId}`);

    await page.getByText("Showing 1–50 of 120 findings").waitFor();
    const firstRow = page.locator("table tbody tr").first();
    assert.match(await firstRow.innerText(), /critical/i);

    await page.getByRole("button", { name: "Next page of findings" }).click();
    await page.getByText("Showing 51–100 of 120 findings").waitFor();
    await page.getByRole("button", { name: "Next page of findings" }).click();
    await page.getByText("Showing 101–120 of 120 findings").waitFor();
    assert.equal(await page.getByRole("button", { name: "Next page of findings" }).isDisabled(), true);

    await page.getByRole("button", { name: "Previous page of findings" }).click();
    await page.getByText("Showing 51–100 of 120 findings").waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});
