import test from "node:test";
import assert from "node:assert/strict";

import {
  HttpStatusError,
  CircuitOpenError,
  ThrottledError,
  createHostGate,
  parseRetryAfter,
  parseRobots
} from "../src/worker/politeness.js";
import { createFullScanJob, executeScanJob } from "../src/worker/index.js";

function fakeClock() {
  let time = 0;
  const sleeps = [];
  return {
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    sleeps
  };
}

function job({ retries = 1 } = {}) {
  const built = createFullScanJob({
    scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
    scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65",
    scanOptions: {
      max_pages: 10,
      max_depth: 2,
      concurrency: 2,
      retries,
      path_allowlist: [],
      path_denylist: [],
      query_param_allowlist: []
    },
    seedUrls: ["https://example.test/"]
  });
  built.base_url = "https://example.test/";
  built.allowed_domains = ["example.test"];
  return built;
}

test("parseRetryAfter reads seconds and HTTP dates", () => {
  assert.equal(parseRetryAfter("30"), 30000);
  assert.equal(parseRetryAfter(new Date(10000).toUTCString(), 4000), 6000);
  assert.equal(parseRetryAfter("soon"), null);
  assert.equal(parseRetryAfter(null), null);
});

test("host gate spaces requests to one host and serves them in order", async () => {
  const clock = fakeClock();
  const gate = createHostGate({ minIntervalMs: 1000, ...clock });
  const times = [];
  await Promise.all([1, 2, 3].map(() => gate.acquire("https://a.test/x").then(() => times.push(clock.now()))));
  assert.deepEqual(times, [0, 1000, 2000]);
});

test("host gate backs off on throttles, honours Retry-After, and opens the circuit", () => {
  const clock = fakeClock();
  const gate = createHostGate({ minIntervalMs: 1000, maxConsecutiveThrottles: 2, random: () => 0, ...clock });
  assert.equal(gate.reportThrottle("https://a.test/"), 2000);
  assert.equal(gate.reportThrottle("https://a.test/", 60000), 60000);
  assert.throws(() => gate.reportThrottle("https://a.test/"), CircuitOpenError);
});

test("a success resets the throttle count", () => {
  const gate = createHostGate({ minIntervalMs: 10, maxConsecutiveThrottles: 1, random: () => 0 });
  gate.reportThrottle("https://a.test/");
  gate.reportSuccess("https://a.test/");
  assert.doesNotThrow(() => gate.reportThrottle("https://a.test/"));
});

test("robots parser picks the matching group, longest rule, and crawl delay", () => {
  const robots = parseRobots([
    "User-agent: *",
    "Disallow: /private",
    "Allow: /private/open",
    "Disallow: /*.pdf$",
    "Crawl-delay: 5"
  ].join("\n"), "wcag-guide-worker/0.1.0");
  assert.equal(robots.isAllowed("https://a.test/private/x"), false);
  assert.equal(robots.isAllowed("https://a.test/private/open/x"), true);
  assert.equal(robots.isAllowed("https://a.test/doc.pdf"), false);
  assert.equal(robots.isAllowed("https://a.test/doc.pdf?x=1"), true);
  assert.equal(robots.isAllowed("https://a.test/"), true);
  assert.equal(robots.crawlDelayMs, 5000);

  const specific = parseRobots("User-agent: wcag-guide-worker\nDisallow: /\n\nUser-agent: *\nDisallow:", "wcag-guide-worker/0.1.0");
  assert.equal(specific.isAllowed("https://a.test/"), false);
});

test("scan retries a throttled page after backing off, without spending a retry", async () => {
  const clock = fakeClock();
  let calls = 0;
  const result = await executeScanJob(job({ retries: 0 }), {
    hostGate: createHostGate({ minIntervalMs: 100, random: () => 0, ...clock }),
    fetchPage: async (url) => {
      calls += 1;
      if (calls === 1) {
        throw new ThrottledError(url, 429, 5000);
      }
      return { status: 200, contentType: "text/html", html: "<html></html>" };
    }
  });
  assert.equal(result.run.summary.pages_scanned, 1);
  assert.ok(clock.sleeps.includes(5000));
  assert.equal(result.stop_reason, null);
});

test("scan stops early with partial results when the host keeps throttling", async () => {
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, maxConsecutiveThrottles: 2, sleep: async () => {} }),
    fetchPage: async (url) => {
      throw new ThrottledError(url, 503, null);
    }
  });
  assert.match(result.stop_reason, /consecutive throttle/);
  assert.equal(result.run.summary.pages_scanned, 0);
});

test("scan honours robots.txt and its crawl delay", async () => {
  const gate = createHostGate({ minIntervalMs: 0, sleep: async () => {} });
  const fetched = [];
  const pages = {
    "https://example.test/robots.txt": "User-agent: *\nDisallow: /secret\nCrawl-delay: 2",
    "https://example.test/": '<a href="/secret/a">s</a><a href="/open">o</a>',
    "https://example.test/open": "<html></html>"
  };
  const result = await executeScanJob(job(), {
    hostGate: gate,
    respectRobots: true,
    fetchPage: async (url) => {
      fetched.push(url);
      return { status: 200, contentType: "text/html", html: pages[url] ?? "" };
    }
  });
  assert.ok(!fetched.some((url) => url.includes("/secret")));
  assert.deepEqual(result.skipped_by_robots, ["https://example.test/secret/a"]);
  assert.equal(gate.intervalFor("https://example.test/"), 2000);
});

test("client errors are not retried, and a 403 backs off the host", async () => {
  const { HttpStatusError } = await import("../src/worker/politeness.js");
  const clock = fakeClock();
  const gate = createHostGate({ minIntervalMs: 100, random: () => 0, ...clock });
  const calls = [];
  const result = await executeScanJob(job({ retries: 3 }), {
    hostGate: gate,
    fetchPage: async (url) => {
      calls.push(url);
      throw new HttpStatusError(url, 403);
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(result.run.state, "failed");
  assert.ok(clock.sleeps.length === 0 || clock.sleeps.every((ms) => ms <= 200));
});

test("repeated 403s open the circuit and stop the crawl", async () => {
  const { HttpStatusError } = await import("../src/worker/politeness.js");
  const pages = {
    "https://example.test/": '<a href="/a">a</a><a href="/b">b</a><a href="/c">c</a>'
  };
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, maxConsecutiveThrottles: 1, sleep: async () => {} }),
    fetchPage: async (url) => {
      if (pages[url]) {
        return { status: 200, contentType: "text/html", html: pages[url] };
      }
      throw new HttpStatusError(url, 403);
    }
  });
  assert.match(result.stop_reason ?? "", /consecutive throttle/);
});

test("a scanner sharing the browser session scans each page right after it loads, one page at a time", async () => {
  const pages = {
    "https://example.test/": '<a href="/a">a</a><a href="/b">b</a><a href="/c">c</a>',
    "https://example.test/a": "",
    "https://example.test/b": "",
    "https://example.test/c": ""
  };
  let loaded = null;
  let inFlight = 0;
  let maxInFlight = 0;
  const mismatches = [];
  await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0 }),
    fetchPage: async (url) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      loaded = url;
      inFlight -= 1;
      return { status: 200, contentType: "text/html", html: pages[url] ?? "" };
    },
    scanner: {
      sharesFetchSession: true,
      scanPage: async ({ url }) => {
        if (url !== loaded) mismatches.push({ url, loaded });
        return [];
      }
    }
  });
  assert.equal(maxInFlight, 1);
  assert.deepEqual(mismatches, []);
});

test("a pause nobody attends stops the scan instead of pausing on every page", async () => {
  const { StopScanError } = await import("../src/worker/politeness.js");
  let fetches = 0;
  const result = await executeScanJob(job({ retries: 3 }), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => {
      fetches += 1;
      throw new StopScanError(`Nobody cleared the block at ${url} within 10 minutes, so the scan stopped.`);
    }
  });
  assert.equal(fetches, 1);
  assert.match(result.stop_reason ?? "", /Nobody cleared the block/);
});

test("a scan asked to stop between pages ends with what it has checked", async () => {
  const pages = {
    "https://example.test/": '<a href="/a">a</a><a href="/b">b</a>',
    "https://example.test/a": "",
    "https://example.test/b": ""
  };
  let checks = 0;
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => ({ status: 200, contentType: "text/html", html: pages[url] ?? "" }),
    stopRequested: async () => {
      checks += 1;
      return checks > 1 ? "Cancelled by a person." : null;
    }
  });
  assert.equal(result.stop_reason, "Cancelled by a person.");
  assert.equal(result.run.summary.pages_scanned, 1);
});

test("a page that redirects is recorded at the address it landed on, and a redirect off the site is not scanned", async () => {
  const pages = {
    "https://example.test/": { html: '<a href="/old">old</a><a href="/private">private</a>' },
    "https://example.test/old": { html: "", finalUrl: "https://example.test/new" },
    "https://example.test/private": { html: "", finalUrl: "https://login.other.test/sso" }
  };
  const scanned = [];
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => ({ status: 200, contentType: "text/html", html: pages[url]?.html ?? "", finalUrl: pages[url]?.finalUrl ?? url }),
    scanner: {
      sharesFetchSession: true,
      scanPage: async ({ url }) => {
        scanned.push(url);
        return [];
      }
    }
  });
  assert.deepEqual(scanned.sort(), ["https://example.test/", "https://example.test/new"]);
  assert.deepEqual(result.pages.map((page) => page.url).sort(), ["https://example.test/", "https://example.test/new"]);
  assert.match(result.failures.find((failure) => failure.url === "https://example.test/private")?.error ?? "", /login\.other\.test/);
});

test("review items come back apart from findings, with the page they were on", async () => {
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async () => ({ status: 200, contentType: "text/html", html: "" }),
    scanner: {
      sharesFetchSession: true,
      scanPage: async () => [
        { rule_id: "image-alt", severity: "critical", selector: "img", snippet: "<img>" },
        { rule_id: "color-contrast", severity: "serious", selector: "p", snippet: "<p>", failure_summary: "gradient", result_type: "needs_review", rule_help: "Text needs contrast", rule_tags: ["wcag143"] }
      ]
    }
  });
  assert.deepEqual(result.findings.map((finding) => finding.rule_id), ["image-alt"]);
  assert.equal(result.review_items.length, 1);
  assert.deepEqual(
    { ...result.review_items[0], rule_tags: undefined },
    { kind: "undecided", page_url: "https://example.test/", rule_id: "color-contrast", impact: "serious", selector: "p", snippet: "<p>", message: "gradient", rule_help: "Text needs contrast", rule_tags: undefined }
  );
});

test("documents the crawler cannot check are listed once each, with the pages that link to them", async () => {
  const pages = {
    "https://example.test/": '<a href="/forms/a.pdf">A</a><a href="/b">B</a><a href="/plan.docx">Plan</a><a href="/photo.jpg">p</a>',
    "https://example.test/b": '<a href="/forms/a.pdf">A again</a>'
  };
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => {
      if (!(url in pages)) throw new Error(`fetched ${url}`);
      return { status: 200, contentType: "text/html", html: pages[url] };
    }
  });
  assert.deepEqual(result.documents, [
    { url: "https://example.test/forms/a.pdf", type: "pdf", linked_from: ["https://example.test/", "https://example.test/b"] },
    { url: "https://example.test/plan.docx", type: "docx", linked_from: ["https://example.test/"] }
  ]);
});

test("a full scan seeds its queue from the sitemaps robots.txt names, so unlinked pages are checked", async () => {
  const fetched = [];
  const pages = {
    "https://example.test/robots.txt": "User-agent: *\nDisallow: /secret\nSitemap: https://example.test/sitemap-index.xml",
    "https://example.test/sitemap-index.xml": "<sitemapindex><sitemap><loc>https://example.test/pages.xml</loc></sitemap></sitemapindex>",
    "https://example.test/pages.xml": "<urlset><url><loc>https://example.test/orphan</loc></url><url><loc>https://example.test/secret/x</loc></url><url><loc>https://elsewhere.test/a</loc></url></urlset>",
    "https://example.test/": "<html></html>",
    "https://example.test/orphan": "<html></html>"
  };
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    respectRobots: true,
    fetchPage: async (url) => {
      fetched.push(url);
      return { status: 200, contentType: "text/html", html: pages[url] ?? "" };
    }
  });
  assert.deepEqual(result.pages.map((page) => page.url).sort(), ["https://example.test/", "https://example.test/orphan"]);
  assert.equal(result.sitemap_urls, 1);
  assert.ok(!fetched.includes("https://elsewhere.test/a"));
});

test("with no sitemap named in robots.txt, a full scan tries /sitemap.xml", async () => {
  const pages = {
    "https://example.test/robots.txt": "User-agent: *\nDisallow:",
    "https://example.test/sitemap.xml": "<urlset><url><loc>https://example.test/orphan</loc></url></urlset>",
    "https://example.test/": "<html></html>",
    "https://example.test/orphan": "<html></html>"
  };
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    respectRobots: true,
    fetchPage: async (url) => ({ status: 200, contentType: "text/html", html: pages[url] ?? "" })
  });
  assert.deepEqual(result.pages.map((page) => page.url).sort(), ["https://example.test/", "https://example.test/orphan"]);
  assert.equal(result.sitemap_urls, 1);
});

test("a scan that reaches its page limit says so, and how many found pages it left unchecked", async () => {
  const links = Array.from({ length: 15 }, (_, n) => `<a href="/p${n}">${n}</a>`).join("");
  const built = job();
  built.scan_options.max_pages = 5;
  const result = await executeScanJob(built, {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => ({ status: 200, contentType: "text/html", html: url === "https://example.test/" ? links : "" })
  });
  assert.equal(result.pages.length, 5);
  assert.equal(result.stop_reason, "Stopped at the 5-page limit. 11 more pages were found and not checked. Raise the page limit and rescan to cover them.");
});

test("a scan that checks every page it found does not report a limit", async () => {
  const built = job();
  built.scan_options.max_pages = 2;
  const result = await executeScanJob(built, {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => ({ status: 200, contentType: "text/html", html: url === "https://example.test/" ? '<a href="/a">a</a>' : "" })
  });
  assert.equal(result.pages.length, 2);
  assert.equal(result.stop_reason ?? null, null);
});

test("a page rescan checks exactly the pages it names and follows no links", async () => {
  const built = job();
  built.mode = "page";
  built.seed_urls = ["https://example.test/a", "https://example.test/b"];
  const result = await executeScanJob(built, {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async () => ({ status: 200, contentType: "text/html", html: '<a href="/c">c</a><a href="/d">d</a>' })
  });
  assert.deepEqual(result.pages.map((page) => page.url).sort(), ["https://example.test/a", "https://example.test/b"]);
  assert.equal(result.stop_reason ?? null, null);
});

test("progress reports the last page checked, so a person can see where the scan is", async () => {
  const reports = [];
  const built = job();
  built.scan_options.concurrency = 1;
  await executeScanJob(built, {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => ({ status: 200, contentType: "text/html", html: url === "https://example.test/" ? '<a href="/about">a</a>' : "" }),
    onProgress: async (summary) => reports.push(summary)
  });
  assert.deepEqual(reports.map((report) => [report.pages_scanned, report.last_page_url]), [
    [1, "https://example.test/"],
    [2, "https://example.test/about"]
  ]);
});

test("a link to a page that answers 404 or 410 is a broken link, named with the pages that link to it", async () => {
  const pages = {
    "https://example.test/": '<a href="/gone">old</a><a href="/moved">m</a><a href="/b">b</a>',
    "https://example.test/b": '<a href="/gone">again</a>'
  };
  const missing = { "https://example.test/gone": 404, "https://example.test/moved": 410 };
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => {
      if (missing[url]) throw new HttpStatusError(url, missing[url]);
      return { status: 200, contentType: "text/html", html: pages[url] ?? "<html></html>" };
    }
  });
  assert.deepEqual(result.broken_links, [
    { url: "https://example.test/gone", status: 404, linked_from: ["https://example.test/", "https://example.test/b"] },
    { url: "https://example.test/moved", status: 410, linked_from: ["https://example.test/"] }
  ]);
});
