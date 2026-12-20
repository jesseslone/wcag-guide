// Dashboard e2e for scan pictures and lost text: a finding shows its
// pictures before and after, and a run says which pages lost text.
//   node --test scripts/e2e/evidence.e2e.mjs

import test from "node:test";
import { chromium } from "playwright";

import { createServer } from "../../src/app/create-server.js";
import { createService } from "../../test-support/mcp-fixtures.js";

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const findingId = "44444444-4444-4444-8444-444444444441";

async function withDashboard(fn) {
  const { service, repository } = createService();
  const server = createServer({ service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  try {
    await fn({ page: await browser.newPage(), repository, baseUrl: `http://127.0.0.1:${server.address().port}` });
  } finally {
    await browser.close();
    server.close();
  }
}

test("a finding shows its picture as found, and says when the element is gone", async () => {
  await withDashboard(async ({ page, baseUrl }) => {
    await page.goto(`${baseUrl}/dashboard#/runs/${runId}?finding=${findingId}`);
    await page.getByRole("heading", { name: "Before and after" }).waitFor();
    const picture = page.getByRole("img", { name: /As found by the scan/ });
    await picture.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll(".evidence img")].every((img) => img.complete && img.naturalWidth > 0));
    await page.getByText("The element is no longer on the page.").waitFor();
  });
});

test("a run lists text its pages showed last time and no longer show", async () => {
  await withDashboard(async ({ page, repository, baseUrl }) => {
    Object.assign(repository.scanRuns.get(runId), {
      pagesLostText: [{ url: "https://example.gov/home", lines: ["Dues are due Friday."] }]
    });
    await page.goto(`${baseUrl}/dashboard#/runs/${runId}`);
    await page.getByText("1 page no longer shows text it showed at the last scan").waitFor();
    await page.getByText("Dues are due Friday.").waitFor({ state: "attached" });
  });
});
