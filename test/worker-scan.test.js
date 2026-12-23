import test from "node:test";
import assert from "node:assert/strict";

import {
  createFullScanJob,
  createPageRescanJob,
  createStaticScannerAdapter,
  executeScanJob,
  getDefaultComplianceProfile
} from "../src/worker/index.js";

const scanOptions = {
  max_pages: 4,
  max_depth: 2,
  concurrency: 2,
  retries: 1,
  path_allowlist: ["/docs"],
  path_denylist: ["/docs/private"],
  query_param_allowlist: ["lang"]
};

test("crawler dedupes normalized URLs and respects caps", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions,
    seedUrls: ["https://docs.example.com/docs"]
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  const pages = {
    "https://docs.example.com/docs": {
      status: 200,
      html: `
        <a href="/docs/guide?utm_source=x&lang=en">Guide</a>
        <a href="/docs/guide/?lang=en">Guide Duplicate</a>
        <a href="/docs/private/secret">Blocked</a>
      `
    },
    "https://docs.example.com/docs/guide?lang=en": {
      status: 200,
      html: `<a href="/docs/checklist">Checklist</a>`
    },
    "https://docs.example.com/docs/checklist": {
      status: 200,
      html: ""
    }
  };

  const result = await executeScanJob(job, {
    fetchPage: async (url) => pages[url],
    scanner: createStaticScannerAdapter()
  });

  assert.equal(result.pages.length, 3);
  assert.deepEqual(result.run.compliance_profile, getDefaultComplianceProfile());
  assert.deepEqual(
    result.pages.map((page) => page.url),
    [
      "https://docs.example.com/docs",
      "https://docs.example.com/docs/guide?lang=en",
      "https://docs.example.com/docs/checklist"
    ]
  );
});

test("worker retries transient fetch failures", async () => {
  const job = createPageRescanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: {
      max_pages: 1,
      max_depth: 0,
      concurrency: 1,
      retries: 1
    },
    pageUrl: "https://docs.example.com/docs/page"
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  let attempts = 0;
  const result = await executeScanJob(job, {
    retryDelayMs: 0,
    fetchPage: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("temporary");
      }
      return { status: 200, html: "" };
    }
  });

  assert.equal(attempts, 2);
  assert.equal(result.failures.length, 0);
  assert.equal(result.pages.length, 1);
});

test("worker emits incremental progress snapshots while pages are processed", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions,
    seedUrls: ["https://docs.example.com/docs"]
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  const pages = {
    "https://docs.example.com/docs": {
      status: 200,
      html: `<a href="/docs/guide">Guide</a>`
    },
    "https://docs.example.com/docs/guide": {
      status: 200,
      html: ""
    }
  };

  const progressSnapshots = [];
  await executeScanJob(job, {
    fetchPage: async (url) => pages[url],
    scanner: createStaticScannerAdapter({
      "https://docs.example.com/docs": [
        {
          ruleId: "color-contrast",
          severity: "serious",
          selector: "main a",
          snippet: "<a>Read more</a>"
        }
      ]
    }),
    onProgress: async (summary) => {
      progressSnapshots.push(summary);
    }
  });

  assert.deepEqual(progressSnapshots, [
    {
      pages_scanned: 1,
      findings_total: 1,
      new_count: 0,
      resolved_count: 0,
      persistent_count: 0,
      last_page_url: "https://docs.example.com/docs"
    },
    {
      pages_scanned: 2,
      findings_total: 1,
      new_count: 0,
      resolved_count: 0,
      persistent_count: 0,
      last_page_url: "https://docs.example.com/docs/guide"
    }
  ]);
});

test("scanner findings are mapped to stable fingerprint fields", async () => {
  const job = createPageRescanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: {
      max_pages: 1,
      max_depth: 0,
      concurrency: 1,
      retries: 0,
      query_param_allowlist: ["lang"]
    },
    pageUrl: "https://docs.example.com/docs/page?lang=en&utm_source=x"
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  const result = await executeScanJob(job, {
    fetchPage: async () => ({ status: 200, html: "" }),
    scanner: createStaticScannerAdapter({
      "https://docs.example.com/docs/page?lang=en": [
        {
          ruleId: "color-contrast",
          severity: "serious",
          selector: "main .css-abc12345 #component_1234567890 .btn",
          snippet: "<button>Apply</button>"
        }
      ]
    })
  });

  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].rule_id, "color-contrast");
  assert.equal(result.findings[0].severity, "serious");
  assert.equal(result.findings[0].fingerprint_version, "fp-v1");
  assert.equal(result.findings[0].normalization_version, "norm-v1");
  assert.equal(result.findings[0].normalized_url, "https://docs.example.com/docs/page?lang=en");
  assert.equal(result.findings[0].rule_help, "");
  assert.equal(result.findings[0].failure_summary, "");
  assert.deepEqual(result.findings[0].rule_tags, []);
});

test("run is marked failed when every fetch attempt fails", async () => {
  const job = createPageRescanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: {
      max_pages: 1,
      max_depth: 0,
      concurrency: 1,
      retries: 1
    },
    pageUrl: "https://docs.example.com/docs/page"
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  const result = await executeScanJob(job, {
    retryDelayMs: 0,
    fetchPage: async () => {
      throw new Error("still failing");
    }
  });

  assert.equal(result.run.state, "failed");
  assert.equal(result.pages.length, 0);
  assert.equal(result.failures.length, 1);
});

test("crawler skips obvious download links by extension", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions,
    seedUrls: ["https://docs.example.com/docs"]
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  let scanCalls = 0;
  const result = await executeScanJob(job, {
    fetchPage: async (url) => {
      if (url === "https://docs.example.com/docs") {
        return {
          status: 200,
          contentType: "text/html; charset=utf-8",
          html: '<a href="/docs/guide.zip">Download</a><a href="/docs/page">Page</a>'
        };
      }

      if (url === "https://docs.example.com/docs/page") {
        return {
          status: 200,
          contentType: "text/html; charset=utf-8",
          html: ""
        };
      }

      throw new Error(`unexpected fetch ${url}`);
    },
    scanner: {
      async scanPage() {
        scanCalls += 1;
        return [];
      }
    }
  });

  assert.equal(scanCalls, 2);
  assert.deepEqual(
    result.pages.map((page) => page.url),
    [
      "https://docs.example.com/docs",
      "https://docs.example.com/docs/page"
    ]
  );
  assert.deepEqual(result.discovered_links, ["https://docs.example.com/docs/page"]);
});

test("worker skips non-html responses before scanning", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: {
      max_pages: 2,
      max_depth: 1,
      concurrency: 1,
      retries: 0,
      path_allowlist: ["/docs"],
      path_denylist: [],
      query_param_allowlist: []
    },
    seedUrls: ["https://docs.example.com/docs"]
  });

  job.base_url = "https://docs.example.com/docs";
  job.allowed_domains = ["docs.example.com"];

  let scanCalls = 0;
  const result = await executeScanJob(job, {
    fetchPage: async (url) => {
      if (url === "https://docs.example.com/docs") {
        return {
          status: 200,
          contentType: "text/html; charset=utf-8",
          html: '<a href="/docs/download?id=1">Generated export</a>'
        };
      }

      if (url === "https://docs.example.com/docs/download") {
        return {
          status: 200,
          contentType: "application/zip",
          html: "not-html-binary-body"
        };
      }

      throw new Error(`unexpected fetch ${url}`);
    },
    scanner: {
      async scanPage() {
        scanCalls += 1;
        return [];
      }
    }
  });

  assert.equal(scanCalls, 1);
  assert.deepEqual(
    result.pages.map((page) => page.url),
    ["https://docs.example.com/docs"]
  );
  assert.equal(result.run.state, "completed");
  assert.equal(result.failures.length, 0);
});

test("a scan lists the pages that loaded without some of their stylesheets", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: { ...scanOptions, path_allowlist: [], path_denylist: [] },
    seedUrls: ["https://docs.example.com/"]
  });
  job.base_url = "https://docs.example.com/";
  job.allowed_domains = ["docs.example.com"];
  const pages = {
    "https://docs.example.com/": { status: 200, html: `<a href="/b">B</a>`, missingStyles: ["http://localhost:1313/css/style.css"] },
    "https://docs.example.com/b": { status: 200, html: "" }
  };

  const result = await executeScanJob(job, { fetchPage: async (url) => pages[url], scanner: createStaticScannerAdapter() });

  assert.equal(result.pages.length, 2);
  assert.deepEqual(result.pages_missing_styles, [
    { url: "https://docs.example.com/", stylesheets: ["http://localhost:1313/css/style.css"] }
  ]);
});

test("a scan photographs each finding once, and photographs where a fixed finding used to be", async () => {
  const makeJob = () => {
    const job = createFullScanJob({
      scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
      scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
      scanOptions: { ...scanOptions, path_allowlist: [], path_denylist: [] },
      seedUrls: ["https://docs.example.com/"]
    });
    job.base_url = "https://docs.example.com/";
    job.allowed_domains = ["docs.example.com"];
    return job;
  };
  const site = {
    "https://docs.example.com/": { status: 200, html: `<a href="/b">B</a>` },
    "https://docs.example.com/b": { status: 200, html: "" }
  };
  // The same header problem on both pages (one finding), and a contrast
  // problem only on /b.
  const header = { rule_id: "aria-prohibited-attr", selector: "header span", snippet: "<span aria-label=\"search\">" };
  const contrast = { rule_id: "color-contrast", selector: "p.faint", snippet: "<p class=\"faint\">Dues</p>" };
  const makeScanner = (violations) => {
    let current = null;
    const shots = [];
    return {
      shots,
      sharesFetchSession: true,
      fetchPage: async (url) => { current = url; return site[url]; },
      async scanPage({ url }) { return violations[url] ?? []; },
      async capture({ selector }) {
        shots.push({ url: current, selector });
        return selector === "p.faint" && violations === fixedViolations
          ? { found: false }
          : { found: true, image: Buffer.from(`jpeg ${selector}`), width: 100, height: 40 };
      },
      async visibleText() { return `text of ${current}`; }
    };
  };
  const brokenViolations = {
    "https://docs.example.com/": [header],
    "https://docs.example.com/b": [header, contrast]
  };
  const fixedViolations = { "https://docs.example.com/": [header], "https://docs.example.com/b": [header] };

  const before = makeScanner(brokenViolations);
  const first = await executeScanJob(makeJob(), { fetchPage: before.fetchPage, scanner: before });

  assert.equal(first.findings.length, 3);
  assert.equal(first.evidence.length, 2, "one picture per cause, not per page it appears on");
  assert.deepEqual(first.evidence.map((e) => [e.rule_id, e.state]).sort(), [
    ["aria-prohibited-attr", "present"],
    ["color-contrast", "present"]
  ]);
  assert.ok(first.evidence.every((e) => Buffer.isBuffer(e.image) && e.page_url && e.selector && e.cause_key));
  assert.deepEqual(first.pages.map((p) => p.visible_text), ["text of https://docs.example.com/", "text of https://docs.example.com/b"]);

  const after = makeScanner(fixedViolations);
  const job = makeJob();
  job.prior_instances = first.findings.map((f) => ({
    rule_id: f.rule_id, page_url: f.normalized_url, selector: f.raw_selector,
    normalized_selector: f.normalized_selector, snippet_hash: f.snippet_hash
  }));
  const second = await executeScanJob(job, { fetchPage: after.fetchPage, scanner: after });

  const fixed = second.evidence.filter((e) => e.rule_id === "color-contrast");
  assert.equal(fixed.length, 1);
  assert.equal(fixed[0].state, "absent");
  assert.equal(fixed[0].page_url, "https://docs.example.com/b");
  assert.equal(fixed[0].image, undefined, "the element is gone, so there is nothing to show");
  assert.deepEqual(second.evidence.filter((e) => e.rule_id === "aria-prohibited-attr").map((e) => e.state), ["present"]);
});

test("advisory rules and the keyboard check become review items with their kind, not findings", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: { ...scanOptions, path_allowlist: [], path_denylist: [] },
    seedUrls: ["https://docs.example.com/"]
  });
  job.base_url = "https://docs.example.com/";
  job.allowed_domains = ["docs.example.com"];
  const scanner = {
    sharesFetchSession: true,
    async scanPage() {
      return [
        { rule_id: "heading-order", selector: "h3", snippet: "<h3>", result_type: "advisory", rule_tags: ["best-practice"] },
        { rule_id: "color-contrast", selector: "p", snippet: "<p>", result_type: "needs_review", rule_tags: ["wcag2aa"] }
      ];
    },
    async keyboardCheck() {
      return [{ rule_id: "keyboard-unreachable", selector: "div.toggle", snippet: "<div>", result_type: "keyboard", rule_tags: ["wcag2a", "wcag211"] }];
    }
  };

  const result = await executeScanJob(job, { fetchPage: async () => ({ status: 200, html: "" }), scanner });

  assert.equal(result.findings.length, 0);
  assert.deepEqual(result.review_items.map((item) => [item.rule_id, item.kind]).sort(), [
    ["color-contrast", "undecided"],
    ["heading-order", "advisory"],
    ["keyboard-unreachable", "keyboard"]
  ]);
});

test("a finding only seen in dark mode is photographed in dark mode", async () => {
  const job = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: { ...scanOptions, path_allowlist: [], path_denylist: [] },
    seedUrls: ["https://docs.example.com/"]
  });
  job.base_url = "https://docs.example.com/";
  job.allowed_domains = ["docs.example.com"];
  const calls = [];
  const scanner = {
    sharesFetchSession: true,
    async scanPage() {
      return [
        { rule_id: "color-contrast", selector: "a.dark-only", snippet: "<a>", failure_summary: "In dark mode: low contrast" },
        { rule_id: "image-alt", selector: "img", snippet: "<img>", failure_summary: "No alt" }
      ];
    },
    async capture(options) { calls.push(options); return { found: true, image: Buffer.from("x"), width: 1, height: 1 }; }
  };
  await executeScanJob(job, { fetchPage: async () => ({ status: 200, html: "" }), scanner });
  assert.deepEqual(calls.map((call) => [call.selector, call.colorScheme ?? "light"]).sort(), [["a.dark-only", "dark"], ["img", "light"]]);
});


test("pictures for the manual checks: only when asked, one page per part of the site, last, and a failure never loses the scan", async () => {
  const run = async (options, reviewPackets) => {
    const job = createFullScanJob({
      scanTargetId: "550e8400-e29b-41d4-a716-446655440000", scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
      scanOptions: { ...scanOptions, path_allowlist: [], path_denylist: [], ...options }, seedUrls: ["https://docs.example.com/"]
    });
    job.base_url = "https://docs.example.com/";
    job.allowed_domains = ["docs.example.com"];
    const order = [];
    const scanner = {
      sharesFetchSession: true,
      async scanPage() { order.push("axe"); return []; },
      async keyboardCheck() { order.push("keyboard"); return []; },
      async reviewPackets() { order.push("packets"); return reviewPackets(); }
    };
    const html = '<a href="/news/a">a</a><a href="/news/b">b</a>';
    return { order, result: await executeScanJob(job, { fetchPage: async () => ({ status: 200, html }), scanner }) };
  };
  const packet = async () => [{ check_id: "focus", facts: {}, images: [Buffer.from("x")], not_captured: null }];
  assert.ok(!(await run({}, packet)).order.includes("packets"), "off unless asked for");
  const on = await run({ review_packets: true }, packet);
  assert.deepEqual(on.result.review_packets.map((item) => new URL(item.page_url).pathname), ["/", "/news/a"]);
  assert.deepEqual(on.order.slice(0, 3), ["axe", "keyboard", "packets"]);
  const broken = await run({ review_packets: true }, async () => { throw new Error("Target crashed"); });
  assert.equal(broken.result.run.state, "completed");
  assert.equal(broken.result.pages.length, 3);
  assert.match(broken.result.review_packets[0].not_captured, /Target crashed/);
});
