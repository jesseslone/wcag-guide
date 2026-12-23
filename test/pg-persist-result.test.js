// Persists scan results into a real Postgres. Needs a migrated, disposable
// database: TEST_DATABASE_URL=postgres://wcag_guide:wcag_guide@127.0.0.1:5432/wcag_guide_test
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { cancelRequested, failInterruptedRuns, loadPriorInstances, markScanRunFailed, persistScanResult } from "../src/worker/persist-result.js";
import { PgRepository } from "../src/app/repositories/pg.js";
import { BackendService } from "../src/app/service.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = databaseUrl ? false : "set TEST_DATABASE_URL to a migrated, disposable database";

function finding(fingerprint, url) {
  return {
    fingerprint,
    rule_id: "image-alt",
    severity: "critical",
    normalized_url: url,
    raw_url: url,
    normalized_selector: "img",
    raw_selector: "img#logo",
    snippet: "<img>",
    snippet_hash: "h",
    fingerprint_version: "fp-v1",
    normalization_version: "norm-v1",
    rule_tags: []
  };
}

function result({ state = "completed", pages = [], findings = [] }) {
  return {
    run: { state, scanner_context: {}, compliance_profile: null },
    pages: pages.map((url) => ({ url, depth: 0, status_code: 200 })),
    findings,
    failures: []
  };
}

test("findings resolve only from pages a successful run checked, reopen when they return, and every change is recorded", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const service = new BackendService({
    repository: new PgRepository({ pool }),
    scanOptionsDefaults: { max_pages: 25, max_depth: 3, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
    scannerContext: { engine: "axe-core", engine_version: "4.14.1", browser: "chromium", browser_version: "1.66.0", viewport: "1440x900", user_agent: "t", fingerprint_version: "fp-v1", normalization_version: "norm-v1" }
  });
  const siteKey = `persist-${Date.now()}`;
  let target;
  try {
    target = (await client.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const newRun = async (mode) => (await client.query(
      "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, $2, 'running') RETURNING id", [target, mode]
    )).rows[0].id;
    const persist = async (mode, outcome) => {
      const scanRunId = await newRun(mode);
      await persistScanResult(client, { scanRunId, scanTargetId: target, mode }, outcome);
      return scanRunId;
    };
    const statuses = async () => Object.fromEntries((await client.query(
      "SELECT fingerprint, status FROM findings WHERE scan_target_id = $1", [target]
    )).rows.map((row) => [row.fingerprint, row.status]));
    const runCounts = async (id) => (await client.query(
      "SELECT new_count, persistent_count, resolved_count FROM scan_runs WHERE id = $1", [id]
    )).rows[0];

    await persist("full", result({
      pages: ["https://site.test/one", "https://site.test/two"],
      findings: [finding("A", "https://site.test/one"), finding("B", "https://site.test/two")]
    }));

    // A failed run that reached nothing resolves nothing.
    const failed = await persist("page", result({ state: "failed" }));
    assert.deepEqual(await statuses(), { A: "open", B: "open" });
    assert.equal((await runCounts(failed)).resolved_count, 0);

    // A page rescan of /one that no longer finds A resolves A only.
    const rescan = await persist("page", result({ pages: ["https://site.test/one"] }));
    assert.deepEqual(await statuses(), { A: "resolved", B: "open" });
    assert.deepEqual(await runCounts(rescan), { new_count: 0, persistent_count: 0, resolved_count: 1 });

    // A full scan that finds A again reopens it, and B is persistent.
    const again = await persist("full", result({
      pages: ["https://site.test/one", "https://site.test/two"],
      findings: [finding("A", "https://site.test/one"), finding("B", "https://site.test/two")]
    }));
    assert.deepEqual(await statuses(), { A: "open", B: "open" });
    assert.deepEqual(await runCounts(again), { new_count: 1, persistent_count: 1, resolved_count: 0 });

    const history = (await client.query(
      `SELECT se.previous_status, se.new_status, se.changed_by, se.note
       FROM status_events se JOIN findings f ON f.id = se.finding_id
       WHERE f.scan_target_id = $1 AND f.fingerprint = 'A' ORDER BY se.changed_at, se.new_status DESC`, [target]
    )).rows;
    assert.deepEqual(history.map((e) => [e.previous_status, e.new_status, e.changed_by]), [
      ["open", "resolved", "scanner"],
      ["resolved", "open", "scanner"]
    ]);
    assert.match(history[0].note, new RegExp(rescan));
    assert.match(history[1].note, new RegExp(again));

    // The run view reports what each run actually did.
    const fingerprintOf = async (runId) => (await service.listAllRunFindings(runId)).map((item) => item.diff_status).sort();
    assert.deepEqual(await fingerprintOf(failed), []);
    assert.deepEqual(await fingerprintOf(rescan), ["resolved"]);
    assert.deepEqual(await fingerprintOf(again), ["new", "persistent"]);
  } finally {
    if (target) {
      await client.query("DELETE FROM scan_runs WHERE scan_target_id = $1", [target]);
      await client.query("DELETE FROM findings WHERE scan_target_id = $1", [target]);
      await client.query("DELETE FROM pages WHERE scan_target_id = $1", [target]);
      await client.query("DELETE FROM scan_targets WHERE id = $1", [target]);
    }
    client.release();
    await pool.end();
  }
});

test("a run records why it stopped and which pages it could not check, and a failed run says why", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `outcome-${Date.now()}`;
  try {
    const target = (await pool.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const newRun = async () => (await pool.query(
      "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
    )).rows[0].id;

    const stopped = await newRun();
    const client = await pool.connect();
    try {
      await persistScanResult(client, { scanRunId: stopped, scanTargetId: target }, {
        run: { state: "completed", scanner_context: {}, compliance_profile: null },
        pages: [{ url: "https://site.test/", depth: 0 }],
        findings: [],
        failures: [{ url: "https://site.test/blocked", depth: 1, error: "HTTP 403" }],
        skipped_by_robots: ["https://site.test/private"],
        pages_missing_styles: [{ url: "https://site.test/", stylesheets: ["http://localhost:1313/css/style.css"] }],
        broken_links: [{ url: "https://site.test/gone", status: 404, linked_from: ["https://site.test/"] }],
        stop_reason: "Stopped after 3 throttled responses in a row from site.test."
      });
    } finally {
      client.release();
    }
    const { run } = await service.getScanRun(stopped);
    assert.deepEqual(run.outcome, {
      failure_reason: null,
      stop_reason: "Stopped after 3 throttled responses in a row from site.test.",
      pages_failed: [{ url: "https://site.test/blocked", error: "HTTP 403" }],
      pages_skipped_by_robots: ["https://site.test/private"],
      pages_missing_styles: [{ url: "https://site.test/", stylesheets: ["http://localhost:1313/css/style.css"] }],
      pages_lost_text: [],
      broken_links: [{ url: "https://site.test/gone", status: 404, linked_from: ["https://site.test/"] }],
      sitemap_urls: 0,
      page_limit_reached: false
    });

    const failed = await newRun();
    await markScanRunFailed(pool, failed, "Failed to fetch https://site.test/: 403");
    const failedRun = (await service.getScanRun(failed)).run;
    assert.equal(failedRun.state, "failed");
    assert.equal(failedRun.outcome.failure_reason, "Failed to fetch https://site.test/: 403");
  } finally {
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("the worker sees a cancel request, ends the run as cancelled, and fails runs a restart interrupted", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `cancel-${Date.now()}`;
  try {
    const target = (await pool.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const newRunningRun = async () => {
      const id = (await pool.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
      )).rows[0].id;
      await pool.query(
        "INSERT INTO worker_jobs (scan_run_id, scan_target_id, state, payload, idempotency_key) VALUES ($1::uuid, $2, 'running', '{}', $1::text)",
        [id, target]
      );
      return id;
    };

    const running = await newRunningRun();
    assert.equal(await cancelRequested(pool, running), null);
    await service.cancelScanRun(running);
    assert.equal(await cancelRequested(pool, running), "Cancelled by a person.");

    const client = await pool.connect();
    try {
      await persistScanResult(client, { scanRunId: running, scanTargetId: target }, {
        run: { state: "cancelled", scanner_context: {}, compliance_profile: null },
        pages: [{ url: "https://site.test/", depth: 0 }],
        findings: [],
        failures: [],
        stop_reason: "Cancelled by a person."
      });
    } finally {
      client.release();
    }
    const cancelled = (await service.getScanRun(running)).run;
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.outcome.failure_reason, null);
    assert.equal(cancelled.summary.pages_scanned, 1);

    const interrupted = await newRunningRun();
    await failInterruptedRuns(pool);
    const failed = (await service.getScanRun(interrupted)).run;
    assert.equal(failed.state, "failed");
    assert.match(failed.outcome.failure_reason, /worker restarted/);
    const job = (await pool.query("SELECT state FROM worker_jobs WHERE scan_run_id = $1", [interrupted])).rows[0];
    assert.equal(job.state, "failed");
  } finally {
    await pool.query("DELETE FROM worker_jobs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("a run keeps what axe could not decide, grouped by rule for a person to review", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `review-${Date.now()}`;
  try {
    const target = (await pool.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const runId = (await pool.query(
      "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
    )).rows[0].id;
    const item = (page, n) => ({
      page_url: `https://site.test/${page}`, rule_id: "color-contrast", impact: "serious", selector: `#p${n}`,
      snippet: `<p id="p${n}">`, message: "Background is a gradient", rule_help: "Text needs contrast", rule_tags: ["wcag2aa", "wcag143"]
    });
    const client = await pool.connect();
    try {
      await persistScanResult(client, { scanRunId: runId, scanTargetId: target }, {
        run: { state: "completed", scanner_context: {}, compliance_profile: null },
        pages: [{ url: "https://site.test/a" }, { url: "https://site.test/b" }],
        findings: [],
        failures: [],
        review_items: [item("a", 1), item("a", 2), item("b", 3)]
      });
    } finally {
      client.release();
    }
    const groups = (await service.listRunReviewItems(runId)).items;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].rule_id, "color-contrast");
    assert.equal(groups[0].count, 3);
    assert.equal(groups[0].page_count, 2);
    assert.equal(groups[0].rule_help, "Text needs contrast");
    assert.deepEqual(groups[0].wcag.criteria.map((criterion) => criterion.id), ["1.4.3"]);
    assert.equal(groups[0].examples.length, 3);
    assert.equal(groups[0].examples[0].message, "Background is a gradient");
    // The run keeps which pages it checked, for the report's list.
    assert.deepEqual(await service.listRunPages(runId), { listed: true, urls: ["https://site.test/a", "https://site.test/b"] });
  } finally {
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("a run keeps the documents it found, and the compliance report lists them", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `docs-${Date.now()}`;
  try {
    const target = (await pool.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const runId = (await pool.query(
      "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
    )).rows[0].id;
    const client = await pool.connect();
    try {
      await persistScanResult(client, { scanRunId: runId, scanTargetId: target }, {
        run: { state: "completed", scanner_context: {}, compliance_profile: null },
        pages: [{ url: "https://site.test/" }],
        findings: [],
        failures: [],
        documents: [{ url: "https://site.test/a.pdf", type: "pdf", linked_from: ["https://site.test/"] }],
        sitemap_urls: 3
      });
    } finally {
      client.release();
    }
    assert.equal((await service.listRunDocuments(runId)).collected, true);
    assert.equal((await service.listRunReviewItems(runId)).collected, true);
    assert.deepEqual((await service.listRunDocuments(runId)).items, [
      { url: "https://site.test/a.pdf", type: "pdf", linked_from: ["https://site.test/"], machine_check: null }
    ]);
    assert.equal((await service.getScanRun(runId)).run.outcome.sitemap_urls, 3);
    const report = await service.complianceReport({ site_key: siteKey, environment: "e", branch: "b" });
    assert.deepEqual(report.documents.map((document) => document.url), ["https://site.test/a.pdf"]);
  } finally {
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("a fix a person claimed, found again by a scan, reopens as still there, not as new", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `reopen-${Date.now()}`;
  try {
    const target = (await client.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const persist = async (outcome) => {
      const scanRunId = (await client.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'page', 'running') RETURNING id", [target]
      )).rows[0].id;
      await persistScanResult(client, { scanRunId, scanTargetId: target }, outcome);
      return scanRunId;
    };
    await persist(result({ pages: ["https://site.test/one"], findings: [finding("A", "https://site.test/one")] }));
    const findingId = (await client.query("SELECT id FROM findings WHERE scan_target_id = $1", [target])).rows[0].id;
    await service.updateFindingStatus(findingId, { status: "resolved" }, { changedBy: "Dana Lee" });

    const again = await persist(result({ pages: ["https://site.test/one"], findings: [finding("A", "https://site.test/one")] }));
    assert.equal((await service.getFinding(findingId)).finding.status, "open");
    const run = (await service.getScanRun(again)).run;
    assert.equal(run.summary.new_count, 0);
    assert.equal(run.summary.persistent_count, 1);
    const listed = await service.listRunFindings(again, {});
    assert.equal(listed.items[0].diff_status, "persistent");
  } finally {
    await client.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await client.query("DELETE FROM findings WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await client.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    client.release();
    await pool.end();
  }
});

test("a scan that rechecks a page confirms a fix a person marked resolved, and says which run confirmed it", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `confirm-${Date.now()}`;
  try {
    const target = (await client.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const persist = async (outcome) => {
      const scanRunId = (await client.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'page', 'running') RETURNING id", [target]
      )).rows[0].id;
      await persistScanResult(client, { scanRunId, scanTargetId: target }, outcome);
      return scanRunId;
    };
    await persist(result({ pages: ["https://site.test/one"], findings: [finding("A", "https://site.test/one")] }));
    const findingId = (await client.query("SELECT id FROM findings WHERE scan_target_id = $1", [target])).rows[0].id;

    await service.updateFindingStatus(findingId, { status: "resolved" }, { changedBy: "Dana Lee" });
    let detail = await service.getFinding(findingId);
    assert.deepEqual(detail.finding.verification, { state: "claimed", confirmed_by_run_id: null, confirmed_at: null });

    // A run that checked another page proves nothing about A.
    await persist(result({ pages: ["https://site.test/two"] }));
    assert.equal((await service.getFinding(findingId)).finding.verification.state, "claimed");

    const confirming = await persist(result({ pages: ["https://site.test/one"] }));
    detail = await service.getFinding(findingId);
    assert.equal(detail.finding.status, "resolved");
    assert.equal(detail.finding.verification.state, "confirmed");
    assert.equal(detail.finding.verification.confirmed_by_run_id, confirming);
  } finally {
    await client.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await client.query("DELETE FROM findings WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await client.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    client.release();
    await pool.end();
  }
});

test("deleting a bad run relabels the run after it as if the bad run never happened", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `delete-${Date.now()}`;
  try {
    const target = (await client.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const persist = async (outcome) => {
      const scanRunId = (await client.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
      )).rows[0].id;
      await persistScanResult(client, { scanRunId, scanTargetId: target, mode: "full" }, outcome);
      return scanRunId;
    };
    const page = "https://site.test/";
    await persist(result({ pages: [page], findings: [finding("fp-real", page)] }));
    // The bad run: the page rendered without CSS, so it saw a different problem and missed the real one.
    const bad = await persist(result({ pages: [page], findings: [finding("fp-artifact", page)] }));
    const next = await persist(result({ pages: [page], findings: [finding("fp-real", page)] }));
    await persist(result({ pages: [page], findings: [finding("fp-real", page)] })); // the latest full scan

    await service.deleteScanRun(bad, "Dana Lee");

    const counts = (await client.query("SELECT new_count, persistent_count, resolved_count FROM scan_runs WHERE id = $1", [next])).rows[0];
    assert.deepEqual(counts, { new_count: 0, persistent_count: 1, resolved_count: 0 });
    const labels = (await client.query(
      "SELECT f.fingerprint, fi.diff_status FROM finding_instances fi JOIN findings f ON f.id = fi.finding_id WHERE fi.scan_run_id = $1", [next]
    )).rows;
    assert.deepEqual(labels, [{ fingerprint: "fp-real", diff_status: "persistent" }]);
    const fingerprints = (await client.query("SELECT fingerprint FROM findings WHERE scan_target_id = $1", [target])).rows.map((row) => row.fingerprint);
    assert.deepEqual(fingerprints, ["fp-real"], "what only the bad run saw is gone");
  } finally {
    client.release();
    await pool.query("DELETE FROM findings WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("a run keeps its pictures, a finding shows them before and after, and text that vanished from a page is reported", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `evidence-${Date.now()}`;
  try {
    const target = (await client.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const persist = async (outcome) => {
      const scanRunId = (await client.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
      )).rows[0].id;
      await persistScanResult(client, { scanRunId, scanTargetId: target, mode: "full" }, outcome);
      return scanRunId;
    };
    const page = "https://site.test/";
    const cause = "image-alt|img|h";
    const jpeg = Buffer.from("ffd8ffe000", "hex");

    const first = result({ pages: [page], findings: [finding("fp-logo", page)] });
    first.pages[0].visible_text = "Members\nDues are due Friday.\nContact us";
    first.evidence = [{ cause_key: cause, rule_id: "image-alt", page_url: page, selector: "img#logo", state: "present", image: jpeg, width: 80, height: 40 }];
    const firstRun = await persist(first);

    assert.deepEqual(await loadPriorInstances(client, target), [
      { rule_id: "image-alt", page_url: page, selector: "img#logo", normalized_selector: "img", snippet_hash: "h" }
    ]);

    const second = result({ pages: [page], findings: [] });
    second.pages[0].visible_text = "Members\nContact us";
    second.evidence = [{ cause_key: cause, rule_id: "image-alt", page_url: page, selector: "img#logo", state: "absent" }];
    const secondRun = await persist(second);

    const findingId = (await client.query("SELECT id FROM findings WHERE scan_target_id = $1", [target])).rows[0].id;
    const shots = await service.getFindingEvidence(findingId);
    assert.deepEqual(shots.map((s) => [s.scan_run_id, s.state, s.has_image]), [[firstRun, "present", true], [secondRun, "absent", false]]);
    const image = await service.getEvidenceImage(shots[0].id);
    assert.deepEqual(image, jpeg);

    const pairs = await service.listRunEvidencePairs(secondRun);
    assert.deepEqual(pairs.map((p) => [p.finding_id, p.before?.state, p.after.state, p.before?.image_url != null]), [[findingId, "present", "absent", true]]);

    const run = await service.getScanRun(secondRun);
    assert.deepEqual(run.run.outcome.pages_lost_text, [{ url: page, lines: ["Dues are due Friday."] }]);
    const earlier = await service.getScanRun(firstRun);
    assert.deepEqual(earlier.run.outcome.pages_lost_text, []);
  } finally {
    client.release();
    await pool.query("DELETE FROM findings WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("veraPDF findings on a PDF are tracked like page findings, and resolve when a later full scan finds the PDF passing", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const service = new BackendService({ repository: new PgRepository({ pool }), scanOptionsDefaults: {}, scannerContext: {} });
  const siteKey = `pdf-${Date.now()}`;
  const pdf = "https://site.test/forms/a.pdf";
  const documentFinding = {
    ...finding("PDF-TAGS", pdf),
    rule_id: "pdfua1-7.1-11",
    severity: "serious",
    normalized_selector: "",
    raw_selector: "",
    snippet: pdf,
    failure_summary: "The PDF is not tagged. veraPDF found this once.",
    rule_help: "The PDF is not tagged",
    rule_tags: ["pdfua1", "wcag131", "wcag2a"]
  };
  const client = await pool.connect();
  try {
    const target = (await client.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    const persist = async (outcome) => {
      const scanRunId = (await client.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target]
      )).rows[0].id;
      await persistScanResult(client, { scanRunId, scanTargetId: target }, outcome);
      return scanRunId;
    };
    const failing = { tool: "veraPDF", profile: "PDF/UA-1", state: "failed", failed_rules: 1, note: "veraPDF found 1 PDF/UA-1 rule failing." };
    const first = await persist({
      ...result({ pages: ["https://site.test/"], findings: [documentFinding] }),
      documents: [{ url: pdf, type: "pdf", linked_from: ["https://site.test/"], machine_check: failing }],
      checked_documents: [pdf]
    });
    const run = await service.getScanRun(first);
    assert.equal(run.run.summary.pages_scanned, 1);
    assert.equal(run.run.summary.findings_total, 1);
    const [item] = (await service.listRunDocuments(first)).items;
    assert.deepEqual(item.machine_check, failing);
    const findings = (await service.listRunFindings(first, {})).items;
    assert.equal(findings.length, 1);
    assert.equal(findings[0].latest_instance.page_url, pdf);
    assert.deepEqual(findings[0].rule_metadata.wcag.criteria.map((criterion) => criterion.id), ["1.3.1"]);

    // A run that could not check the PDF leaves its finding open.
    await persist({
      ...result({ pages: ["https://site.test/"] }),
      documents: [{ url: pdf, type: "pdf", linked_from: ["https://site.test/"], machine_check: { state: "not_checked", note: "veraPDF was not reachable" } }],
      checked_documents: []
    });
    assert.equal((await client.query("SELECT status FROM findings WHERE scan_target_id = $1", [target])).rows[0].status, "open");

    // Fixed and checked again: resolved by the scanner.
    await persist({
      ...result({ pages: ["https://site.test/"] }),
      documents: [{ url: pdf, type: "pdf", linked_from: ["https://site.test/"], machine_check: { state: "passed", failed_rules: 0 } }],
      checked_documents: [pdf]
    });
    assert.equal((await client.query("SELECT status FROM findings WHERE scan_target_id = $1", [target])).rows[0].status, "resolved");
  } finally {
    client.release();
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});

test("in the database, an agent cannot replace or clear a person's review", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    const repository = new PgRepository({ pool });
    const target = await repository.upsertScanTarget({ site_key: `guard-${process.pid}-${Date.now()}`, environment: "test", branch: "main", base_url: "https://guard.test/" });
    const review = (over) => ({ subject: "check:focus", result: "passes", note: null, recordedAt: new Date().toISOString(), recordedBy: "Sam Ortiz", checkedBy: "agent", model: "m1", covers: null, ...over });
    assert.equal(await repository.deleteManualReview(target.id, "check:focus", { checkedBy: "agent" }), true, "nothing to clear is fine");
    assert.equal(await repository.setManualReview(target.id, review()), true);
    assert.equal(await repository.setManualReview(target.id, review({ result: "fails", checkedBy: "person", model: null })), true);
    assert.equal(await repository.setManualReview(target.id, review()), false);
    assert.equal(await repository.deleteManualReview(target.id, "check:focus", { checkedBy: "agent" }), false);
    assert.equal((await repository.listManualReviews(target.id))[0].result, "fails");
    assert.equal(await repository.deleteManualReview(target.id, "check:focus"), true);
    await pool.query("DELETE FROM scan_targets WHERE id = $1", [target.id]);
  } finally {
    await pool.end();
  }
});


test("in the database, packets are stored with their pictures, handed out in order, and closed after two tries", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const repository = new PgRepository({ pool });
  const target = await repository.upsertScanTarget({ site_key: `packets-${process.pid}-${Date.now()}`, environment: "test", branch: "main", base_url: "https://packets.test/" });
  try {
    const { rows: [{ id: runId }] } = await pool.query("INSERT INTO scan_runs (scan_target_id, mode, state) VALUES ($1, 'full', 'running') RETURNING id", [target.id]);
    const packets = ["focus", "reflow"].map((check_id) => ({ check_id, page_url: "https://packets.test/", facts: { a: 1 }, images: [Buffer.from("one"), Buffer.from("two")], not_captured: null }));
    packets.push({ check_id: "alt-text", page_url: "https://packets.test/", facts: {}, images: [], not_captured: "No images." });
    const client = await pool.connect();
    try {
      const save = async (review_packets) => {
        await client.query("BEGIN");
        await persistScanResult(client, { scanRunId: runId, scanTargetId: target.id }, { ...result({ pages: ["https://packets.test/"] }), review_packets });
        await client.query("COMMIT");
      };
      // Pictures that cannot be stored do not take the scan down with them.
      await save([{ ...packets[0], facts: { name: "cut \ud83d" } }]);
      assert.equal((await repository.getScanRun(runId)).run.state, "completed");
      assert.equal((await repository.listReviewPackets(runId)).length, 0);
      await save(packets);
    } finally { client.release(); }
    const listed = await repository.listReviewPackets(runId);
    assert.deepEqual(listed.map((row) => [row.check_id, row.image_ids.length]), [["focus", 2], ["reflow", 2], ["alt-text", 0]]);
    assert.equal((await repository.getPacketImage(listed[0].image_ids[1])).toString(), "two");
    const take = () => repository.takeReviewPacket(runId, { maxGiven: 2, givenUp: "gave up" });
    assert.equal(await take(), listed[0].id);
    assert.equal(await repository.judgeReviewPacket(listed[0].id, { verdict: "problem", reason: "r", model: null, recordedBy: null, judgedAt: new Date().toISOString() }), runId);
    assert.deepEqual([await take(), await take(), await take()], [listed[1].id, listed[1].id, null]);
    assert.equal((await repository.listReviewPackets(runId))[1].verdict, "unclear");
    await repository.retryUnclearPackets(runId);
    assert.equal(await take(), listed[1].id);
  } finally {
    await pool.query("DELETE FROM pages WHERE scan_target_id = $1", [target.id]);
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id = $1", [target.id]);
    await pool.query("DELETE FROM scan_targets WHERE id = $1", [target.id]);
    await pool.end();
  }
});
