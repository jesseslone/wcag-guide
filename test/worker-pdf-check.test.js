import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { createFullScanJob, createPageRescanJob, executeScanJob } from "../src/worker/index.js";
import { createHostGate } from "../src/worker/politeness.js";
import { createVeraPdfClient, parseVeraPdfReport, PdfCheckerUnavailableError } from "../src/worker/pdf-check.js";
import { wcagFromRuleTags } from "../src/shared/wcag-criteria.js";

const ids = {
  scanTargetId: "550e8400-e29b-41d4-a716-446655440000",
  scanRunId: "8ed13c1e-798c-4322-8d89-d1e7a44a4b65"
};
const scanOptions = { max_pages: 10, max_depth: 2, concurrency: 1, retries: 0, path_allowlist: [], path_denylist: [], query_param_allowlist: [] };

function job(mode = "full") {
  const built = mode === "full"
    ? createFullScanJob({ ...ids, scanOptions, seedUrls: ["https://example.test/"] })
    : createPageRescanJob({ ...ids, scanOptions, pageUrl: "https://example.test/" });
  built.base_url = "https://example.test/";
  built.allowed_domains = ["example.test"];
  return built;
}

const site = {
  "https://example.test/": '<a href="/forms/untagged.pdf">A</a><a href="/forms/tagged.pdf">B</a><a href="/plan.docx">Plan</a>'
};

function fetchPage(url) {
  if (!(url in site)) throw new Error(`fetched ${url}`);
  return { status: 200, contentType: "text/html", html: site[url] };
}

// Untagged: no structure tree (once), no language (300 text items).
const untaggedRules = [
  { specification: "ISO 14289-1:2014", clause: "7.1", test_number: 11, description: "No structure tree", tags: ["structure"], failed_checks: 1 },
  { specification: "ISO 14289-1:2014", clause: "7.2", test_number: 34, description: "No language", tags: ["text", "lang"], failed_checks: 300 }
];

function fakeChecker({ unavailable = false } = {}) {
  const calls = [];
  return {
    calls,
    async check({ url, bytes }) {
      calls.push({ url, bytes: bytes.toString() });
      if (unavailable) throw new PdfCheckerUnavailableError("veraPDF is not reachable");
      return url.endsWith("untagged.pdf") ? { compliant: false, rules: untaggedRules } : { compliant: true, rules: [] };
    }
  };
}

function fakeFetchDocument(fetched) {
  return async (url, { maxBytes }) => {
    fetched.push({ url, maxBytes });
    return { status: 200, contentType: "application/pdf", bytes: Buffer.from(`%PDF ${url}`) };
  };
}

test("a full scan checks linked PDFs with veraPDF: one finding per failed rule, mapped to WCAG, and passing PDFs marked machine-checked", async () => {
  const checker = fakeChecker();
  const fetched = [];
  const gated = [];
  const gate = createHostGate({ minIntervalMs: 0, sleep: async () => {} });
  const acquire = gate.acquire.bind(gate);
  gate.acquire = async (url) => { gated.push(url); return acquire(url); };
  const result = await executeScanJob(job(), {
    hostGate: gate,
    fetchPage: async (url) => fetchPage(url),
    pdfChecker: checker,
    fetchDocument: fakeFetchDocument(fetched),
    pdfLimits: { maxFiles: 50, maxBytes: 1000 }
  });

  // Each PDF download went through the host gate, with the size cap.
  assert.deepEqual(fetched.map((item) => item.url).sort(), ["https://example.test/forms/tagged.pdf", "https://example.test/forms/untagged.pdf"]);
  assert.ok(fetched.every((item) => item.maxBytes === 1000));
  assert.ok(gated.includes("https://example.test/forms/tagged.pdf"));
  assert.ok(gated.includes("https://example.test/forms/untagged.pdf"));

  const pdfFindings = result.findings.filter((finding) => finding.normalized_url.endsWith(".pdf"));
  assert.deepEqual(pdfFindings.map((finding) => finding.rule_id).sort(), ["pdfua1-7.1-11", "pdfua1-7.2-34"]);
  const lang = pdfFindings.find((finding) => finding.rule_id === "pdfua1-7.2-34");
  assert.equal(lang.normalized_url, "https://example.test/forms/untagged.pdf");
  assert.match(lang.failure_summary, /300 times/);
  assert.deepEqual(wcagFromRuleTags(lang.rule_tags).criteria.map((criterion) => criterion.id), ["3.1.1"]);
  assert.equal(wcagFromRuleTags(lang.rule_tags).title_ii_required, true);
  const tags = pdfFindings.find((finding) => finding.rule_id === "pdfua1-7.1-11");
  assert.deepEqual(wcagFromRuleTags(tags.rule_tags).criteria.map((criterion) => criterion.id), ["1.3.1"]);
  assert.ok(tags.fingerprint);

  const byUrl = Object.fromEntries(result.documents.map((document) => [document.url, document]));
  assert.equal(byUrl["https://example.test/forms/untagged.pdf"].machine_check.state, "failed");
  assert.equal(byUrl["https://example.test/forms/untagged.pdf"].machine_check.failed_rules, 2);
  assert.equal(byUrl["https://example.test/forms/tagged.pdf"].machine_check.state, "passed");
  assert.match(byUrl["https://example.test/forms/tagged.pdf"].machine_check.note, /reading order/);
  // Office files stay for a person.
  assert.equal(byUrl["https://example.test/plan.docx"].machine_check, undefined);
  // The PDFs count as checked documents, not as pages.
  assert.equal(result.run.summary.pages_scanned, 1);
  assert.deepEqual(result.checked_documents.sort(), ["https://example.test/forms/tagged.pdf", "https://example.test/forms/untagged.pdf"]);
});

test("with veraPDF unreachable the scan still succeeds and the PDFs stay on the manual list with a note", async () => {
  const checker = fakeChecker({ unavailable: true });
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => fetchPage(url),
    pdfChecker: checker,
    fetchDocument: fakeFetchDocument([]),
    pdfLimits: { maxFiles: 50, maxBytes: 1000 }
  });
  assert.equal(result.run.state, "completed");
  // It stops asking after the first failure.
  assert.equal(checker.calls.length, 1);
  for (const document of result.documents.filter((item) => item.type === "pdf")) {
    assert.equal(document.machine_check.state, "not_checked");
    assert.match(document.machine_check.note, /veraPDF was not reachable/);
  }
  assert.equal(result.findings.length, 0);
  assert.deepEqual(result.checked_documents, []);
});

test("PDF checks are capped per run, and a page rescan checks none", async () => {
  const checker = fakeChecker();
  const capped = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => fetchPage(url),
    pdfChecker: checker,
    fetchDocument: fakeFetchDocument([]),
    pdfLimits: { maxFiles: 1, maxBytes: 1000 }
  });
  assert.equal(checker.calls.length, 1);
  const states = capped.documents.filter((item) => item.type === "pdf").map((item) => item.machine_check.state).sort();
  assert.deepEqual(states, ["failed", "not_checked"]);
  assert.match(capped.documents.find((item) => item.machine_check?.state === "not_checked").machine_check.note, /at most 1 PDF/);

  const rescanChecker = fakeChecker();
  await executeScanJob(job("page"), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => fetchPage(url),
    pdfChecker: rescanChecker,
    fetchDocument: fakeFetchDocument([])
  });
  assert.equal(rescanChecker.calls.length, 0);
});

test("a PDF that fails to download is noted and the rest are still checked", async () => {
  const checker = fakeChecker();
  const result = await executeScanJob(job(), {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => fetchPage(url),
    pdfChecker: checker,
    fetchDocument: async (url) => {
      if (url.endsWith("tagged.pdf") && !url.endsWith("untagged.pdf")) throw new Error("too big");
      return { bytes: Buffer.from("%PDF") };
    },
    pdfLimits: { maxFiles: 50, maxBytes: 1000 }
  });
  const tagged = result.documents.find((item) => item.url.endsWith("/tagged.pdf"));
  assert.equal(tagged.machine_check.state, "not_checked");
  assert.match(tagged.machine_check.note, /too big/);
  assert.equal(result.documents.find((item) => item.url.endsWith("/untagged.pdf")).machine_check.state, "failed");
});

test("veraPDF's JSON report parses into the rules it failed", async () => {
  const report = {
    report: {
      jobs: [{
        validationResult: [{
          compliant: false,
          details: {
            ruleSummaries: [
              { ruleStatus: "FAILED", specification: "ISO 14289-1:2014", clause: "7.3", testNumber: 1, failedChecks: 4, tags: ["alt-text", "structure", "figure"], description: "Figure tags shall include alt" }
            ]
          }
        }]
      }]
    }
  };
  assert.deepEqual(parseVeraPdfReport(report), {
    compliant: false,
    rules: [{ specification: "ISO 14289-1:2014", clause: "7.3", test_number: 1, description: "Figure tags shall include alt", tags: ["alt-text", "structure", "figure"], failed_checks: 4 }]
  });
  assert.throws(() => parseVeraPdfReport({ report: { jobs: [{ taskException: { exceptionMessage: "Couldn't parse stream" } }] } }), /could not read the file/);
});

test("the veraPDF client says it is unavailable when nothing answers", async () => {
  const client = createVeraPdfClient({ baseUrl: "http://127.0.0.1:9", timeoutMs: 2000 });
  await assert.rejects(client.check({ url: "https://example.test/a.pdf", bytes: Buffer.from("%PDF") }), PdfCheckerUnavailableError);
});

// Against a real veraPDF service. Start one with:
//   docker run -d --name verapdf-test -p 18085:8080 verapdf/rest:latest
// and set VERAPDF_TEST_URL=http://127.0.0.1:18085
const veraPdfUrl = process.env.VERAPDF_TEST_URL ?? "http://127.0.0.1:18085";
const reachable = await fetch(new URL("/api/info", veraPdfUrl), { signal: AbortSignal.timeout(1500) }).then((r) => r.ok).catch(() => false);

test("real veraPDF: the untagged fixture fails PDF/UA-1 and the tagged one passes", { skip: reachable ? false : `no veraPDF service at ${veraPdfUrl}` }, async () => {
  const client = createVeraPdfClient({ baseUrl: veraPdfUrl });
  const untagged = await client.check({ url: "https://example.test/untagged.pdf", bytes: await readFile(new URL("../fixtures/pdf/untagged.pdf", import.meta.url)) });
  assert.equal(untagged.compliant, false);
  const ids = untagged.rules.map((rule) => `${rule.clause}-${rule.test_number}`);
  assert.ok(ids.includes("7.1-11"), ids.join(","));
  assert.ok(untagged.rules.some((rule) => rule.tags.includes("lang")));
  const tagged = await client.check({ url: "https://example.test/tagged.pdf", bytes: await readFile(new URL("../fixtures/pdf/tagged.pdf", import.meta.url)) });
  assert.deepEqual(tagged, { compliant: true, rules: [] });
  await assert.rejects(client.check({ url: "https://example.test/bad.pdf", bytes: Buffer.from("not a pdf") }), /could not read the file/);
});

test("a full scan with check_pdfs off downloads no PDFs and lists them as not checked", async () => {
  const checker = fakeChecker();
  const fetched = [];
  const off = job();
  off.scan_options = { ...off.scan_options, check_pdfs: false };
  const result = await executeScanJob(off, {
    hostGate: createHostGate({ minIntervalMs: 0, sleep: async () => {} }),
    fetchPage: async (url) => fetchPage(url),
    pdfChecker: checker,
    fetchDocument: fakeFetchDocument(fetched)
  });
  assert.equal(checker.calls.length, 0);
  assert.equal(fetched.length, 0);
  const pdfs = result.documents.filter((item) => item.type === "pdf");
  assert.equal(pdfs.length, 2);
  for (const pdf of pdfs) {
    assert.equal(pdf.machine_check?.state, "not_checked");
    assert.match(pdf.machine_check.note, /turned off for this scan/);
  }
});
