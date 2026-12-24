// Dashboard e2e: what a person types or opens stays with the run they were
// on, and nothing they did not submit takes effect.
//   node --test scripts/e2e/state.e2e.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

import { createServer } from "../../src/app/create-server.js";
import { InMemoryRepository } from "../../src/app/repositories/in-memory.js";
import { BackendService } from "../../src/app/service.js";

const targets = [
  { id: "11111111-1111-4111-8111-111111111111", siteKey: "agency", environment: "production", branch: "main", baseUrl: "https://agency.test" },
  { id: "22222222-2222-4222-8222-222222222222", siteKey: "demo", environment: "local", branch: "main", baseUrl: "https://demo.test" }
];
const runIds = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2"];

function repository() {
  const findings = [];
  const findingInstances = [];
  targets.forEach((target, index) => {
    for (const [n, severity] of ["critical", "serious"].entries()) {
      const id = randomUUID();
      const url = `${target.baseUrl}/page-${n}`;
      findings.push({ id, scanTargetId: target.id, fingerprint: `${target.siteKey}-${n}`, ruleId: "image-alt", severity, status: "open", ignoreExpiresAt: null });
      findingInstances.push({
        id: randomUUID(), findingId: id, scanRunId: runIds[index], pageId: `${target.siteKey}-${n}`, rawUrl: url, normalizedUrl: url,
        normalizedSelector: "img", rawSelector: "img", snippet: "<img>", detectedAt: "2026-12-17T10:00:00.000Z", diffStatus: "new"
      });
    }
  });
  return new InMemoryRepository({
    scanTargets: targets,
    scanRuns: targets.map((target, index) => ({
      id: runIds[index], scanTargetId: target.id, mode: "full", state: "completed", reason: "e2e",
      scanOptions: { max_pages: 25, max_depth: 2, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
      scannerContext: {}, pagesScanned: 2, findingsTotal: 2, newCount: 2, resolvedCount: 0, persistentCount: 0,
      startedAt: `2026-12-1${index + 5}T10:00:00.000Z`, completedAt: `2026-12-1${index + 5}T10:05:00.000Z`,
      detailsCollected: index === 0
    })),
    findings,
    findingInstances,
    documents: [{ scanRunId: runIds[0], url: "https://agency.test/forms/permit.pdf", type: "pdf", linkedFrom: ["https://agency.test/"] }],
    reviewItems: [1, 2, 3].map((n) => ({
      scanRunId: runIds[0], pageUrl: `https://agency.test/page-${n % 2}`, ruleId: "color-contrast", impact: "serious",
      selector: `#p${n}`, snippet: `<p id="p${n}">`, message: "Background is a gradient", ruleHelp: "Text needs contrast",
      ruleTags: ["wcag2aa", "wcag143"]
    })),
    ruleMetadata: [{
      ruleId: "image-alt", ruleHelp: "Images must have alternative text", ruleDescription: "", ruleHelpUrl: "",
      ruleTags: ["wcag2a", "wcag111"]
    }, {
      ruleId: "target-size", ruleHelp: "Touch targets must have sufficient size and space", ruleDescription: "", ruleHelpUrl: "",
      ruleTags: ["wcag22aa", "wcag258"]
    }]
  });
}

async function startApp() {
  const repo = repository();
  const service = new BackendService({
    timeZone: "UTC",
    repository: repo,
    scanOptionsDefaults: { max_pages: 25, max_depth: 3, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
    scannerContext: {
      engine: "axe-core", engine_version: "4.14.1", browser: "chromium", browser_version: "1.66.0",
      viewport: "1440x900", user_agent: "e2e", fingerprint_version: "fp-v1", normalization_version: "norm-v1"
    }
  });
  const server = createServer({ service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, repository: repo, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("the new-site dialog starts empty after viewing a run", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    await page.getByRole("button", { name: "Back to runs" }).click();
    await page.getByText("Showing 1–2 of 2 runs").waitFor();
    await page.getByRole("button", { name: "Add site + start scan" }).click();
    const dialog = page.getByRole("dialog");
    assert.equal(await dialog.getByLabel("Name").inputValue(), "");
    assert.equal(await dialog.getByLabel("Website address").inputValue(), "");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("deleting a run asks who, says it is recorded, and is not offered on the latest full scan", async () => {
  const app = await startApp();
  const older = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
  const latest = app.repository.scanRuns.get(runIds[0]);
  app.repository.scanRuns.set(older, { ...latest, id: older, startedAt: "2026-12-01T10:00:00.000Z", completedAt: "2026-12-01T10:05:00.000Z" });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    await page.getByText("Scan settings", { exact: true }).click();
    await page.getByText("The compliance report rests on this scan, so it cannot be deleted.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Delete run" }).count(), 0);

    await page.goto(`${app.baseUrl}/dashboard#/runs/${older}`);
    await page.getByText("Scan settings", { exact: true }).click();
    await page.getByRole("button", { name: "Delete run" }).click();
    // The name comes first, then the dialog says the deletion is recorded.
    await page.getByLabel("Your name").fill("Dana Lee");
    await page.getByRole("button", { name: "Continue" }).click();
    const dialog = page.getByRole("dialog", { name: "Remove this scan run?" });
    await dialog.getByText("The compliance report will list this deletion, by Dana Lee.").waitFor();
    await dialog.getByRole("button", { name: "Delete run" }).click();
    await page.waitForFunction(() => location.hash === "#/runs");
    assert.equal(app.repository.scanRuns.has(older), false);
    assert.equal(app.repository.deletedRuns[0].deletedBy, "Dana Lee");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the theme buttons take the current theme's colours, not their own", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard`);
    await page.locator(".theme-btn").first().waitFor();
    const colors = await page.evaluate(() => ({
      muted: getComputedStyle(document.body).getPropertyValue("--muted").trim(),
      inactive: [...document.querySelectorAll(".theme-btn:not(.theme-btn--active)")].map((node) => getComputedStyle(node).color)
    }));
    // Light theme's muted text, #6d5a47, about 6:1 on the header.
    assert.equal(colors.muted, "#6d5a47");
    assert.deepEqual(colors.inactive, ["rgb(109, 90, 71)", "rgb(109, 90, 71)"]);
    await page.getByRole("button", { name: "Dark" }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("closing the name dialog returns focus to the button that opened it", async () => {
  const app = await startApp();
  app.repository.manualReviews = [{ scanTargetId: targets[0].id, subject: "check:keyboard", result: "passes", recordedAt: "2026-12-17T10:00:00.000Z", recordedBy: "Sam Ortiz" }];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    await page.locator(".row-link").first().click();
    const form = page.locator("#status-update-form");
    await form.getByLabel("Status").selectOption("in_progress");
    await form.getByRole("button", { name: "Update status" }).click();
    await page.getByLabel("Your name").waitFor();
    // Names already recorded here are offered, so one person is spelled one way.
    await page.waitForFunction(() => [...document.querySelectorAll("#known-people option")].some((option) => option.value === "Sam Ortiz"));
    assert.equal(await page.getByLabel("Your name").getAttribute("list"), "known-people");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === "Update status");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("on a phone the name has its own row, clear of the theme buttons", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Patricia Kimberly-Washington"));
    await page.goto(`${app.baseUrl}/dashboard`);
    const name = page.getByRole("button", { name: "Patricia Kimberly-Washington" });
    await name.waitFor();
    // Nothing is running, so there is no Active Runs card taking the space.
    assert.equal(await page.getByText("Active Runs").count(), 0);
    const [nameBox, themeBox] = [await name.boundingBox(), await page.locator(".theme-switcher").boundingBox()];
    const overlaps = !(nameBox.x + nameBox.width <= themeBox.x || themeBox.x + themeBox.width <= nameBox.x
      || nameBox.y + nameBox.height <= themeBox.y || themeBox.y + themeBox.height <= nameBox.y);
    assert.equal(overlaps, false, "the name does not run over the theme buttons");
    assert.ok(nameBox.height < 60, "the name fits on a line or two");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the run view has jumps to its sections, and re-opening the open finding keeps focus on it", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    const jumps = page.getByRole("navigation", { name: "On this page" });
    await jumps.getByRole("link", { name: "Needs review" }).click();
    await page.waitForFunction(() => document.activeElement?.id === "review-section");
    assert.equal(page.url().includes(`#/runs/${runIds[0]}`) && !page.url().includes("review-section"), true, "a jump does not change the route");
    await jumps.getByRole("link", { name: "Findings" }).click();
    await page.waitForFunction(() => document.activeElement?.id === "findings-section");

    const first = page.locator(".row-link").first();
    await first.click();
    await page.waitForFunction(() => document.activeElement?.id === "finding-heading");
    await first.click();
    await page.waitForFunction(() => document.activeElement?.id === "finding-heading");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a filter takes effect only when applied, and stays with its run", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();

    const filters = page.locator("#run-findings-filter-form");
    await filters.getByLabel("Rule").fill("contrast");
    await page.getByRole("button", { name: "Refresh" }).first().click();
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    assert.equal(await filters.getByLabel("Rule").inputValue(), "contrast", "the draft survives a refresh");

    await filters.getByLabel("Severity").selectOption("critical");
    await filters.getByRole("button", { name: "Apply filters" }).click();
    await page.getByText("No findings matched").waitFor();
    await filters.getByLabel("Rule").fill("");
    await filters.getByRole("button", { name: "Apply filters" }).click();
    await page.getByText("Showing 1–1 of 1 findings").waitFor();

    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[1]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    assert.equal(await page.locator("#run-findings-filter-form").getByLabel("Severity").inputValue(), "");
    // The field fills in once the run's first finding loads.
    await page.waitForFunction(() => document.querySelector("#page-rescan-form input[name=page_url]")?.value === "https://demo.test/page-0",
      null, { timeout: 5000 });
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a page rescan reports what it found when it finishes", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    const before = new Set(app.repository.scanRuns.keys());
    await page.locator("#page-rescan-form").getByRole("button", { name: /rescan/i }).click();

    let rescanId;
    for (let n = 0; n < 50 && !rescanId; n += 1) {
      rescanId = [...app.repository.scanRuns.keys()].find((id) => !before.has(id));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(rescanId, "the rescan was created");
    Object.assign(app.repository.scanRuns.get(rescanId), {
      state: "completed", pagesScanned: 1, findingsTotal: 1, newCount: 0, persistentCount: 1, resolvedCount: 1,
      completedAt: "2026-12-17T11:00:00.000Z"
    });

    const result = page.locator(".rescan-result");
    await result.getByText("1 still failing, 1 fixed, 0 new on 1 page.").waitFor({ timeout: 15000 });
    await result.getByRole("button", { name: "Open run" }).waitFor();
    await result.getByRole("button", { name: "Dismiss" }).click();
    await result.waitFor({ state: "detached" });
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the status form asks only for what a status needs, and offers to verify a fix", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    const form = page.locator("#status-update-form");
    await form.waitFor();

    assert.equal(await form.getByLabel("Accepted until").count(), 0);
    await form.getByLabel("Status").selectOption("ignored");
    // Accepted for now is the default, with a date 90 days out.
    await form.getByLabel("Accepted until").waitFor();
    assert.equal(await form.getByLabel("Accepted until").getAttribute("type"), "date");
    assert.equal(await form.getByLabel("Accepted until").getAttribute("required"), "");
    const ninety = new Date(Date.now() + 90 * 86400000);
    const expected = `${ninety.getFullYear()}-${String(ninety.getMonth() + 1).padStart(2, "0")}-${String(ninety.getDate()).padStart(2, "0")}`;
    assert.equal(await form.getByLabel("Accepted until").inputValue(), expected);
    assert.equal(await form.getByLabel("Note").getAttribute("required"), "");
    // Weak exceptions are flagged before they are saved.
    await form.getByLabel("Accepted until").fill("2030-12-31");
    await form.getByLabel("Note").fill("n");
    await form.getByText("That date is after the Title II deadline of April 26, 2027.").waitFor();
    await form.getByText("A reason needs at least 15 characters: the report prints it as the reason for the decision.").waitFor();

    // A false positive needs a reason and no date.
    await form.getByLabel("Why ignore it").selectOption({ label: "Not an issue (false positive)" });
    await form.getByLabel("Accepted until").waitFor({ state: "detached" });
    await form.getByLabel("Note").fill("axe misreads the icon font");
    // A decision records who made it: the first one asks, then carries on.
    await form.getByRole("button", { name: "Update status" }).click();
    const who = page.getByRole("dialog", { name: "Who is making this change?" });
    await who.waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "who-name");
    await who.getByLabel("Your name").fill("x");
    await who.getByRole("button", { name: "Continue" }).click();
    await who.getByText("Enter a first and last name, or an email.").waitFor();
    await who.getByLabel("Your name").fill("Dana Lee");
    await who.getByRole("button", { name: "Continue" }).click();
    await who.waitFor({ state: "detached" });
    await form.getByText("Recording as Dana Lee").waitFor();
    await page.locator(".timeline-item").first().getByText("axe misreads the icon font").waitFor();
    await page.locator(".timeline-item").first().getByText("Dana Lee").waitFor();
    const ignored = [...app.repository.findings.values()].find((finding) => finding.status === "ignored");
    assert.equal(ignored?.ignoreExpiresAt, null);

    await form.getByLabel("Status").selectOption("resolved");
    await form.getByRole("button", { name: "Update status" }).click();
    await page.locator(".timeline-item").first().getByText(/^ignored to resolved/).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "Update status", "focus stays on the button");
    await page.locator(".timeline-item").first().getByText("Dana Lee").waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Dana Lee", exact: true }).waitFor();

    const before = new Set(app.repository.scanRuns.keys());
    await page.getByRole("button", { name: "Rescan this page now" }).click();
    let rescan;
    for (let n = 0; n < 50 && !rescan; n += 1) {
      rescan = [...app.repository.scanRuns.values()].find((run) => !before.has(run.id));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(rescan?.mode, "page");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("findings lead with their WCAG criterion and mark what goes beyond Title II", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const someFinding = [...app.repository.findings.values()].find((item) => item.scanTargetId === targets[0].id && item.severity === "serious");
    someFinding.ruleId = "target-size";
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    const rows = page.locator(".findings-table tbody tr");
    await rows.nth(0).getByRole("link", { name: "1.1.1 Non-text Content" }).waitFor();
    assert.equal(await rows.nth(0).getByText("Beyond Title II").count(), 0);
    await rows.nth(1).getByRole("link", { name: "2.5.8 Target Size (Minimum)" }).waitFor();
    await rows.nth(1).getByText("Beyond Title II").waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the home page lists each site with what Title II still requires and the days left", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    const sites = page.getByRole("region", { name: "Sites", exact: true });
    await sites.waitFor();
    const today = new Date();
    const days = Math.round((Date.parse("2027-04-26T00:00:00Z") - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 86400000);
    await sites.getByText(`${days} days until April 26, 2027`).waitFor();

    const agency = sites.getByRole("row").filter({ hasText: "agency" });
    // Both agency findings are image-alt, which WCAG 2.1 A requires.
    await agency.getByRole("cell", { name: "2", exact: true }).first().waitFor();
    const report = agency.getByRole("link", { name: "Report" });
    assert.match(await report.getAttribute("href"), /\/reports\/compliance\?site_key=agency&environment=production&branch=main&format=html/);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the run view lists what axe could not decide and what only a person can check", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const review = page.getByRole("region", { name: "Needs review" });
    await review.waitFor();
    await review.getByText("1.4.3 Contrast (Minimum): 3 elements on 2 pages").click();
    await review.getByText("Text needs contrast").first().waitFor();
    await review.getByText("Keyboard").first().waitFor();

    // A pass dismisses real candidates, so it asks what was checked, and
    // says which elements it covers.
    await page.evaluate(() => localStorage.setItem("wcag-guide-name", "Dana Lee"));
    await page.reload();
    await review.getByText("1.4.3 Contrast (Minimum): 3 elements on 2 pages").click();
    const contrast = review.getByRole("form", { name: "1.4.3 Contrast (Minimum)" });
    await contrast.getByLabel("Result").selectOption("passes");
    await contrast.getByRole("button", { name: "Save" }).click();
    await contrast.getByText("Add a note saying what you checked.").waitFor();
    await contrast.getByLabel("Note").fill("Text sits on the dark end of the gradient");
    await contrast.getByRole("button", { name: "Save" }).click();
    await contrast.getByText("Covers the 3 elements listed when it was recorded.").waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the run view lists linked documents for a person to check", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const review = page.getByRole("region", { name: "Needs review" });
    await review.getByText("1 linked document").click();
    await review.getByRole("link", { name: "/forms/permit.pdf" }).waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a site's rescan schedule is set from the Sites panel and survives a reload", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    const schedule = page.getByRole("combobox", { name: "Rescan agency" });
    await schedule.focus();
    await schedule.selectOption({ label: "Every week" });
    await page.getByText("agency will be rescanned every 7 days.").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Rescan agency", "focus stays on the select");
    await page.reload();
    await page.getByRole("combobox", { name: "Rescan agency" }).waitFor();
    assert.equal(await page.getByRole("combobox", { name: "Rescan agency" }).inputValue(), "7");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a run that did not collect undecided results or documents says so rather than claiming none", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[1]}`);
    const review = page.getByRole("region", { name: "Needs review" });
    await review.getByText("This scan did not record what axe could not decide or which documents the pages link to.").waitFor();
    assert.equal(await review.getByText("Axe decided every element").count(), 0);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the run and finding views use the group pane's words and keep scan settings out of the way", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    // Scan settings sit in a disclosure, not in the run header.
    await page.getByText("Scan settings", { exact: true }).waitFor();
    assert.equal(await page.getByText(/pages=25, depth=2/).isVisible(), false);
    assert.equal(await page.getByText("compact surface").count(), 0);

    // "Where to fix it" says what the label means.
    await page.getByRole("list", { name: "Remediation groups" }).getByRole("button").first().click();
    await page.getByText(/^Likely a shared component/).waitFor();

    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    await page.locator(".row-link").first().click();
    const form = page.locator("#status-update-form");
    const labels = await form.getByLabel("Status").locator("option").allTextContents();
    assert.deepEqual(labels, ["Open", "In progress", "Resolved (fixed)", "Ignored"]);
    const pane = page.locator("#finding-detail-pane");
    assert.equal(await pane.getByText("Ignore expires").count(), 0, "only an ignored finding shows when its exception ends");
    assert.equal(await pane.locator("dt", { hasText: /^Branch$/ }).count(), 0);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("remediation groups default to one element across the whole site, named by its criterion, largest first", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const groups = page.getByRole("list", { name: "Remediation groups" });
    const first = groups.getByRole("button").first();
    // Two image-alt findings on /page-0 and /page-1, same element: one group.
    await first.getByText("1.1.1 Non-text Content").waitFor();
    await first.getByText("Fix once: 2 findings on 2 pages").waitFor();
    assert.equal(await groups.getByRole("button").count(), 1);
    assert.equal(await page.getByLabel("Group findings by").inputValue(), "component_cluster");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a person can set the status of every finding in a group at once", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Dana Lee"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const detail = page.locator(".hvt-detail");
    await detail.getByRole("heading", { name: /^1\.1\.1 Non-text Content/ }).waitFor();
    await detail.getByText("Now: 2 open").waitFor();
    const form = page.getByRole("form", { name: "Set status for this group" });
    assert.equal(await form.getByLabel("Status").inputValue(), "", "no status is chosen for the person");
    await form.getByLabel("Status").selectOption("in_progress");
    await form.getByRole("button", { name: "Apply to 2 findings" }).click();
    await detail.locator(".callout", { hasText: "2 findings marked in progress." }).waitFor();
    const findings = () => [...app.repository.findings.values()].filter((finding) => finding.scanTargetId === targets[0].id);
    assert.deepEqual(findings().map((finding) => finding.status), ["in_progress", "in_progress"]);

    // Marking fixed asks first: those fixes are claims until a scan confirms them.
    await form.getByLabel("Status").selectOption("resolved");
    await form.getByRole("button", { name: "Apply to 2 findings" }).click();
    await detail.getByText("Mark 2 findings fixed?").waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Yes, mark 2 fixed");
    assert.deepEqual(findings().map((finding) => finding.status), ["in_progress", "in_progress"]);
    await detail.getByRole("button", { name: "Yes, mark 2 fixed" }).click();
    await detail.locator(".callout", { hasText: "2 findings marked resolved." }).waitFor();
    assert.deepEqual(findings().map((finding) => finding.status), ["resolved", "resolved"]);

    // Undo puts back what each finding had.
    await detail.getByRole("button", { name: "Undo" }).click();
    await detail.locator(".callout", { hasText: "Undone: 2 findings are back to in progress." }).waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "group-notice");
    assert.deepEqual(findings().map((finding) => finding.status), ["in_progress", "in_progress"]);

    // Proving the fix: one rescan of every page the group is on.
    const before = new Set(app.repository.scanRuns.keys());
    await detail.getByRole("button", { name: "Rescan these 2 pages" }).click();
    await detail.locator(".callout", { hasText: "Rescanning 2 pages." }).waitFor();
    const rescan = [...app.repository.scanRuns.values()].find((run) => !before.has(run.id));
    assert.equal(rescan.mode, "page");
    assert.equal(rescan.jobScope.seedUrls.length, 2);

    // Ignoring a group takes one reason and a name, like ignoring one finding.
    await form.getByLabel("Status").selectOption("ignored");
    await form.getByLabel("Why ignore it").selectOption({ label: "Not an issue (false positive)" });
    await form.getByLabel("Reason").fill("Decorative icons, hidden from assistive tech");
    await form.getByRole("button", { name: "Apply to 2 findings" }).click();
    await detail.locator(".callout", { hasText: "2 findings marked ignored." }).waitFor();
    assert.deepEqual(findings().map((finding) => finding.status), ["ignored", "ignored"]);
    const events = [...app.repository.statusEvents.values()].filter((event) => event.newStatus === "ignored");
    assert.deepEqual(events.map((event) => event.changedBy), ["Dana Lee", "Dana Lee"]);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a site's name in the Sites panel opens its latest full scan", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    await page.getByRole("region", { name: "Sites", exact: true }).getByRole("link", { name: "agency", exact: true }).click();
    await page.waitForURL(new RegExp(`#/runs/${runIds[0]}`));
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a finding can be rescanned in one click, and says whether a scan confirmed its fix", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const [first, second] = [...app.repository.findings.values()].filter((finding) => finding.scanTargetId === targets[0].id);
    // One fix a person claimed; one a scan confirmed.
    first.status = "resolved";
    second.status = "resolved";
    app.repository.statusEvents.set("e1", { id: "e1", findingId: first.id, previousStatus: "open", newStatus: "resolved", note: null, changedBy: "dashboard", changedAt: "2026-12-17T11:00:00.000Z" });
    app.repository.statusEvents.set("e2", { id: "e2", findingId: second.id, previousStatus: "resolved", newStatus: "resolved", note: "Confirmed", changedBy: "scanner", changedAt: "2026-12-17T12:00:00.000Z", scanRunId: runIds[0] });

    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}?finding=${first.id}`);
    const pane = page.locator("#finding-detail-pane");
    await pane.getByText("Marked resolved. No scan has confirmed the fix yet.").waitFor();
    await pane.getByRole("button", { name: "Rescan this page now" }).click();
    await pane.getByText("Rescanning this page").waitFor();
    const pageRuns = [...app.repository.scanRuns.values()].filter((run) => run.mode === "page");
    assert.equal(pageRuns.length, 1);

    // The scan finds it again while someone has it in progress: say what the
    // scan found, not a status the finding does not have.
    first.status = "in_progress";
    const instance = [...app.repository.findingInstances.values()].find((item) => item.findingId === first.id);
    instance.detectedAt = "2026-12-17T13:00:00.000Z";
    Object.assign(pageRuns[0], { state: "completed", completedAt: "2026-12-17T13:00:00.000Z" });
    await pane.getByText(/The rescan found this issue again\. Its status stays in progress\./).waitFor({ timeout: 15000 });
    await page.reload();
    await pane.getByText(/Last found by a scan on/).waitFor();

    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}?finding=${second.id}`);
    await pane.getByText(/Confirmed fixed by a scan on/).waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a person records manual check and document results in Needs review, and they persist", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Sam Ortiz"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const review = page.getByRole("region", { name: "Needs review" });
    const keyboard = review.getByRole("form", { name: "Keyboard" });
    await keyboard.getByLabel("Result").selectOption({ label: "Fails" });
    await keyboard.getByRole("button", { name: "Save" }).click();
    // The message is in the row, and focus goes to what needs filling in.
    await keyboard.getByRole("alert").getByText("Add a note saying what fails.").waitFor();
    await page.waitForFunction(() => document.activeElement?.name === "note" && document.activeElement.getAttribute("aria-invalid") === "true");
    assert.equal(await keyboard.getByLabel("Result").inputValue(), "fails", "a failed save keeps the person's choice");
    await keyboard.getByLabel("Note").fill("The menu traps focus");
    await keyboard.getByRole("button", { name: "Save" }).click();

    await keyboard.getByText("Saved: Keyboard fails.").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.closest("form")?.getAttribute("aria-label")), "Keyboard", "focus stays in the row");

    await review.getByText("1 linked document").click();
    const pdf = review.getByRole("form", { name: "/forms/permit.pdf" });
    await pdf.getByLabel("Result").selectOption({ label: "Passes" });
    await pdf.getByRole("button", { name: "Save" }).click();
    await pdf.getByText("Saved: /forms/permit.pdf passes.").waitFor();
    assert.equal(await pdf.isVisible(), true, "the documents list stays open after a save");

    await page.reload();
    const reloaded = page.getByRole("region", { name: "Needs review" }).getByRole("form", { name: "Keyboard" });
    await reloaded.waitFor();
    assert.equal(await reloaded.getByLabel("Result").inputValue(), "fails");
    assert.equal(await reloaded.getByLabel("Note").inputValue(), "The menu traps focus");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("on a phone, the Sites and run tables scroll sideways instead of cutting columns off", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    for (const name of ["Sites table", "Run list table"]) {
      const scroller = page.getByRole("region", { name });
      await scroller.waitFor();
      assert.equal(await scroller.getAttribute("tabindex"), "0", `${name} can be scrolled by keyboard`);
      const { overflowX, scrolls } = await scroller.evaluate((node) => ({
        overflowX: getComputedStyle(node).overflowX,
        scrolls: node.scrollWidth > node.clientWidth
      }));
      assert.equal(overflowX, "auto", name);
      assert.equal(scrolls, true, `${name} is wider than the phone`);
    }
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the Sites panel reads left to right, shows scan age and change, and confirms a schedule visibly", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    const sites = page.getByRole("region", { name: "Sites", exact: true });
    const headers = await sites.getByRole("columnheader").allTextContents();
    assert.deepEqual(headers.map((text) => text.trim()).slice(0, 7), [
      "Site", "Last full scan", "Not yet fixed", "Required by Title II", "Critical", "Serious", "Since the scan before"
    ]);
    await sites.getByText(/\d+ days? ago|today/).first().waitFor();
    // One full scan each: too few for a pace toward the deadline.
    await sites.getByText("A pace estimate needs two full scans at least a week apart.").first().waitFor({ timeout: 3000 });

    const schedule = sites.getByRole("combobox", { name: "Rescan agency" });
    await schedule.focus();
    await schedule.selectOption({ label: "Every week" });
    await sites.getByText(/Saved\. Next scan/).waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("adding a site needs only its address; the rest has working defaults under Advanced", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    await page.getByRole("button", { name: "Add site + start scan" }).first().click();
    const dialog = page.getByRole("dialog");
    await page.waitForFunction(() => document.activeElement?.name === "base_url");
    await dialog.getByLabel("Website address").fill("https://www.agency.test/");
    await dialog.getByText("agency.test is already in the list as agency.").waitFor();
    await dialog.getByLabel("Website address").fill("https://permits.example.gov/");
    assert.equal(await dialog.getByText("already in the list").count(), 0);
    assert.equal(await dialog.getByLabel("Environment").isVisible(), false, "advanced settings start closed");
    assert.equal(await dialog.getByLabel("Rescan").locator("option:checked").textContent(), "Every week");
    await dialog.getByRole("button", { name: "Add site + start scan" }).click();
    await page.getByLabel("Your name").fill("Dana Lee");
    await page.getByLabel("Your name").press("Enter");
    await page.waitForURL(/#\/runs\/[0-9a-f-]+$/);

    const target = [...app.repository.scanTargets.values()].find((item) => item.baseUrl === "https://permits.example.gov/");
    const run = [...app.repository.scanRuns.values()].find((item) => item.scanTargetId === target.id);
    assert.match(run.reason ?? "", /Started by Dana Lee\./);
    assert.equal(target.siteKey, "permits.example.gov");
    assert.equal(target.environment, "production");
    assert.equal(target.branch, "main");
    assert.equal(target.rescanEveryDays, 7);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("opening a finding moves focus to it, with its status and rescan at the top", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    await page.locator(".row-link").nth(1).click();
    await page.waitForFunction(() => document.activeElement?.id === "finding-heading");
    const inView = await page.evaluate(() => {
      const box = document.activeElement.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    });
    assert.equal(inView, true, "the finding is on screen, even on a phone");
    const order = await page.evaluate(() => {
      const pane = document.querySelector("#finding-detail-pane");
      const rescan = [...pane.querySelectorAll("button")].find((node) => node.textContent.includes("Rescan this page now"));
      const wrong = [...pane.querySelectorAll("h3")].find((node) => node.textContent === "What is wrong") ?? pane.querySelector(".guidance-shell");
      return Boolean(rescan && wrong && (rescan.compareDocumentPosition(wrong) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.equal(order, true, "status and rescan come before the explanation");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("groups Title II requires come before ones it does not, which are marked", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const critical = [...app.repository.findings.values()].find((item) => item.scanTargetId === targets[0].id && item.severity === "critical");
    critical.ruleId = "target-size";
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const groups = page.getByRole("list", { name: "Remediation groups" }).getByRole("button");
    await groups.nth(1).waitFor();
    await groups.nth(0).getByText("1.1.1 Non-text Content").waitFor();
    await groups.nth(1).getByText("2.5.8 Target Size (Minimum)").waitFor();
    await groups.nth(1).getByText("Beyond Title II").waitFor();
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a partial scan links to the site's latest full scan", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const full = app.repository.scanRuns.get(runIds[0]);
    const pageRunId = "99999999-9999-4999-8999-999999999999";
    app.repository.scanRuns.set(pageRunId, { ...structuredClone(full), id: pageRunId, mode: "page", startedAt: "2026-12-17T15:00:00.000Z", completedAt: "2026-12-17T15:01:00.000Z" });
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${pageRunId}`);
    const link = page.getByRole("link", { name: "Open the latest full scan" });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), `#/runs/${runIds[0]}`);
    // It says what it found, without the panels that need a whole-site scan.
    await page.getByText("This page rescan checked 2 pages: 0 still failing, 0 fixed, 2 new.").waitFor();
    assert.equal(await page.getByRole("heading", { name: "Fix once, clear many" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Needs review" }).count(), 0);
    // It lists the pages it checked, and none of the whole-site controls.
    app.repository.runPages.push({ scanRunId: pageRunId, url: "https://agency.test/page-0" }, { scanRunId: pageRunId, url: "https://agency.test/page-1" });
    await page.reload();
    const checked = page.getByRole("list", { name: "Pages checked" });
    await checked.getByText("https://agency.test/page-1").waitFor();
    assert.equal(await page.getByRole("button", { name: "Apply filters" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Rescan Actions" }).count(), 0);

    // A failed page rescan offers to check the same pages again.
    const failedId = "99999999-9999-4999-8999-999999999998";
    app.repository.scanRuns.set(failedId, {
      ...structuredClone(full), id: failedId, mode: "page", state: "failed", pagesScanned: 0,
      failureReason: "Failed to fetch https://agency.test/page-0: 503",
      pagesFailed: [{ url: "https://agency.test/page-0", error: "Failed to fetch https://agency.test/page-0: 503" }]
    });
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Dana Lee"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${failedId}`);
    assert.equal(await page.getByText("checked only part of the site").count(), 0);
    await page.getByRole("button", { name: "Rescan these pages again" }).click();
    await page.waitForFunction((id) => location.hash.startsWith("#/runs/") && !location.hash.includes(id), failedId);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("one-off findings fold under the groups that clear several at once", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    // Seven groups in all: more than one page of the old request.
    for (const [n, ruleId] of ["link-name", "label", "list", "region", "bypass", "html-has-lang"].entries()) {
      const id = randomUUID();
      const url = `https://agency.test/one-off-${n}`;
      app.repository.findings.set(id, { id, scanTargetId: targets[0].id, fingerprint: `one-off-${n}`, ruleId, severity: "moderate", status: "open", ignoreExpiresAt: null });
      const instanceId = randomUUID();
      app.repository.findingInstances.set(instanceId, {
        id: instanceId, findingId: id, scanRunId: runIds[0], pageId: `one-off-${n}`, rawUrl: url, normalizedUrl: url,
        normalizedSelector: `#x${n}`, rawSelector: `#x${n}`, snippet: "<a>", detectedAt: "2026-12-17T10:00:00.000Z", diffStatus: "new"
      });
    }
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const list = page.getByRole("list", { name: "Remediation groups" });
    await list.waitFor();
    assert.equal(await list.getByRole("button").count(), 1, "only the group that clears several findings is listed up front");
    const oneOffs = page.getByText("6 one-off findings, each on one page");
    await oneOffs.click();
    assert.equal(await page.getByRole("list", { name: "One-off findings" }).getByRole("button").count(), 6);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a group Ignore leaves a finding someone marked fixed as it is", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const [fixed, other] = [...app.repository.findings.values()].filter((finding) => finding.scanTargetId === targets[0].id);
    fixed.status = "resolved";
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Dana Lee"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const form = page.getByRole("form", { name: "Set status for this group" });
    await form.getByLabel("Status").selectOption("ignored");
    await form.getByLabel("Reason").fill("Vendor widget, replaced in the March release");
    await form.getByRole("button", { name: "Apply to 1 finding (1 marked fixed left as is)" }).click();
    await page.locator(".hvt-detail .callout", { hasText: "1 finding marked ignored." }).waitFor();
    assert.equal(app.repository.findings.get(fixed.id).status, "resolved");
    assert.equal(app.repository.findings.get(other.id).status, "ignored");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a group change leaves a finding someone ignored as it is", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const [kept, other] = [...app.repository.findings.values()].filter((finding) => finding.scanTargetId === targets[0].id);
    kept.status = "ignored";
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Dana Lee"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const form = page.getByRole("form", { name: "Set status for this group" });
    await form.getByLabel("Status").selectOption("in_progress");
    await form.getByRole("button", { name: "Apply to 1 finding (1 ignored left as is)" }).click();
    await page.locator(".hvt-detail .callout", { hasText: "1 finding marked in progress." }).waitFor();
    assert.equal(kept.status === "ignored" || app.repository.findings.get(kept.id).status === "ignored", true);
    assert.equal(app.repository.findings.get(other.id).status, "in_progress");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("the run list filters by a site picked from a list, and shows when each run started and how long it took", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs`);
    const table = page.getByRole("region", { name: "Run list table" });
    await table.waitFor();
    const headers = (await table.getByRole("columnheader").allTextContents()).map((text) => text.trim());
    assert.deepEqual(headers, ["Target", "Mode", "State", "Reason", "When", "Pages", "Findings"]);
    await table.getByText("Took 5 minutes").first().waitFor({ timeout: 3000 });

    assert.equal(await page.getByRole("textbox", { name: "Site key" }).count(), 0, "no free-text site filter");
    const site = page.getByRole("combobox", { name: "Site", exact: true });
    const options = (await site.locator("option").allTextContents()).map((text) => text.trim());
    assert.deepEqual(options, ["All sites", "agency (production / main)", "demo (local / main)"]);
    await site.selectOption({ label: "agency (production / main)" });
    await page.getByRole("button", { name: "Show runs" }).click();
    await page.waitForFunction(() => document.querySelectorAll("[aria-label='Run list table'] tbody tr").length === 1);
    assert.match(await table.locator("tbody tr").first().textContent(), /agency/);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("an element failing on many pages is one row with a page count, and each row is one Tab stop", async () => {
  const app = await startApp();
  for (const instance of app.repository.findingInstances.values()) {
    instance.rawSelector = "header img";
  }
  for (const finding of app.repository.findings.values()) {
    finding.severity = "serious";
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–1 of 1 findings").waitFor();
    const row = page.locator(".findings-table tbody tr").first();
    await row.getByText("On 2 pages").waitFor();
    const tabStops = await row.evaluate((node) => [...node.querySelectorAll("a, button, input, select, textarea, [tabindex]")]
      .filter((element) => element.tabIndex >= 0).length);
    assert.equal(tabStops, 1, "the finding link is the row's only Tab stop");

    await page.locator(".row-link").first().click();
    const detail = page.locator("#finding-detail-pane");
    await detail.getByText("This element fails the same way on 2 pages.").waitFor();
    await detail.getByRole("button", { name: "Show every page" }).click();
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    assert.equal(await page.getByLabel("Repeated elements").inputValue(), "all");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("on a phone, findings fit the screen and a finding opens on its own with a way back", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByText("Showing 1–2 of 2 findings").waitFor();
    const list = page.locator(".table-shell--findings");
    const fits = await list.evaluate((node) => [...node.querySelectorAll(".table-scroll, table")]
      .every((element) => element.scrollWidth <= element.clientWidth + 1));
    assert.equal(fits, true, "no sideways scrolling in the findings list");

    const back = page.getByRole("button", { name: "Back to findings" });
    const second = page.locator(".row-link").nth(1);
    const findingId = new URL((await second.getAttribute("href")).replace("#", "http://x"), "http://x").searchParams.get("finding");
    await second.click();
    await page.waitForFunction(() => document.activeElement?.id === "finding-heading");
    assert.equal(await list.isVisible(), false, "the list steps aside while a finding is open");
    await back.click();
    await list.waitFor();
    await page.waitForFunction((id) => document.activeElement?.closest("[data-finding-row]")?.dataset.findingRow === id, findingId);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".row-link").first().click();
    await page.locator("#finding-heading").waitFor();
    assert.equal(await back.isVisible(), false, "on a wide screen the list and finding sit side by side");
    assert.equal(await list.isVisible(), true);
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("each element axe could not decide can get its own result", async () => {
  const app = await startApp();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Dana Lee"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const review = page.getByRole("region", { name: "Needs review" });
    await review.getByText("1.4.3 Contrast (Minimum): 3 elements on 2 pages").click();
    await review.getByText("Result for /page-0 #p2").click();
    const element = review.getByRole("form", { name: "1.4.3 Contrast (Minimum): /page-0 #p2" });
    await element.getByLabel("Result").selectOption("fails");
    await element.getByLabel("Note").fill("White text on the light end");
    await element.getByRole("button", { name: "Save" }).click();
    await review.getByText("Result for /page-0 #p2: Fails").waitFor();
    // The rule's own result is still unset: one element does not decide the rest.
    assert.equal(await review.getByRole("form", { name: "1.4.3 Contrast (Minimum)", exact: true }).getByLabel("Result").inputValue(), "");
  } finally {
    await browser.close();
    app.server.close();
  }
});


const picture = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z";

test("a person sees what an agent saw, how to have the rest looked at, and turns a problem into a report", async () => {
  const app = await startApp();
  const packet = (n, over) => ({
    id: `99999999-9999-4999-8999-99999999999${n}`, scan_run_id: runIds[0], check_id: "focus", page_url: `https://agency.test/${"long-".repeat(30)}${n}`, position: n,
    facts: {}, images: [{ id: `88888888-8888-4888-8888-88888888888${n}`, image: picture }], ...over
  });
  app.repository.reviewPackets.push(packet(1), packet(2, { verdict: "problem", reason: "Row 10 looks the same with focus and without.", model: "m1" }));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Sam Ortiz"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    await page.getByRole("link", { name: "Pictures: 1 problem seen" }).waitFor();
    const review = page.getByRole("region", { name: "Needs review" });
    await review.getByRole("button", { name: `Copy command: npx wguide review --manual --run ${runIds[0]}` }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "nothing scrolls sideways on a phone");

    const first = review.locator('[data-open-key^="packet-"]').first();
    assert.match(await first.locator("summary").innerText(), /2\.4\.7.*Problem seen/, "problems come first, with their criterion");
    await first.locator("summary").click();
    await first.getByRole("img", { name: /picture 1 of 1/ }).waitFor();
    await first.getByRole("button", { name: /Report this problem/ }).click();
    assert.equal(await page.getByLabel(/WCAG criterion number/).inputValue(), "2.4.7");
    assert.match(await page.getByLabel("Page address").inputValue(), /long-/);
    assert.equal(await page.evaluate(() => document.activeElement.name), "description");
    assert.equal((app.repository.reportedIssues ?? []).length, 0, "nothing is sent until the person sends it");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a person reads what a screen reader would say, beside the pictures", async () => {
  const app = await startApp();
  app.repository.reviewPackets.push({
    id: "99999999-9999-4999-8999-999999999994", scan_run_id: runIds[0], check_id: "screen-reader", page_url: "https://agency.test/", position: 1,
    facts: { read: ["1 [picture 1] heading, <b>Members</b>, level 1", "2 [picture 1] button"], read_to_the_end: false, shown_but_hidden_from_screen_readers: ["Office closed Friday"], this_check_cannot_read: ["iframe: Map"] },
    images: [{ id: "88888888-8888-4888-8888-888888888884", image: picture }]
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const packet = page.locator('[data-open-key^="packet-"]').first();
    await packet.locator("summary").click();
    assert.match(await packet.locator("summary").innerText(), /Read as a screen reader \(simulated\)/);
    const read = packet.getByRole("region", { name: /What a screen reader would say/ });
    assert.match(await read.innerText(), /1 \[picture 1\] heading, <b>Members<\/b>, level 1\n+2 \[picture 1\] button/);
    assert.match(await packet.innerText(), /only the first part/i);
    assert.match(await packet.innerText(), /Office closed Friday/);
    assert.match(await packet.innerText(), /iframe: Map/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "nothing scrolls sideways on a phone");
  } finally {
    await browser.close();
    app.server.close();
  }
});

test("a person reads all of an agent's note and confirms it under their own name", async () => {
  const app = await startApp();
  const note = `Tabbed through three templates. ${"Every stop was reached in order. ".repeat(12)}The home page fails.`;
  await app.repository.setManualReview(targets[0].id, { subject: "check:keyboard", result: "passes", note, recordedAt: "2026-12-18T10:00:00.000Z", recordedBy: "Pat Kim", checkedBy: "agent", model: "m1", covers: null });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => localStorage.setItem("wcag-guide-name", "Sam Ortiz"));
    await page.goto(`${app.baseUrl}/dashboard#/runs/${runIds[0]}`);
    const keyboard = page.getByRole("region", { name: "Needs review" }).getByRole("form", { name: "Keyboard" });
    const box = keyboard.getByLabel("Note");
    assert.equal(await box.inputValue(), note);
    assert.equal(await box.evaluate((el) => el.scrollHeight <= el.clientHeight + 2), true, "the whole note shows");
    await keyboard.getByRole("button", { name: "Confirm as me" }).click();
    await keyboard.getByRole("button", { name: "Save" }).waitFor();
    const [saved] = await app.repository.listManualReviews(targets[0].id);
    assert.deepEqual([saved.checkedBy, saved.recordedBy, saved.note], ["person", "Sam Ortiz", note]);
  } finally {
    await browser.close();
    app.server.close();
  }
});
