// Checks linked PDFs against PDF/UA-1 with veraPDF, and turns its failures
// into findings on the document. veraPDF reports each failing object; one
// finding per failed rule keeps a long PDF from producing thousands.
//
// veraPDF cannot judge reading order or whether alt text is any good, so a
// person still reviews every PDF. A PDF that passes is marked machine-checked,
// not done.

import { HttpStatusError, StopScanError, THROTTLE_STATUSES, ThrottledError, parseRetryAfter } from "./politeness.js";

export const PDF_UA_PROFILE = "PDF/UA-1";
const RULE_HELP_URL = "https://docs.verapdf.org/validation/pdf-ua-part1/";

// The PDF checker could not be reached. The scan goes on; the PDFs it did not
// check stay on the manual list.
export class PdfCheckerUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "PdfCheckerUnavailableError";
  }
}

export class DocumentTooLargeError extends Error {
  constructor(url, maxBytes) {
    super(`${url} is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    this.name = "DocumentTooLargeError";
  }
}

// WCAG criteria for PDF/UA-1 rules, where one fits. The first match wins.
// Rules with no WCAG match (such as the PDF/UA metadata marker) stay
// PDF/UA findings with no criterion.
function mapRule({ clause, test_number: testNumber, tags }) {
  const id = `${clause}-${testNumber}`;
  const has = (tag) => tags.includes(tag);
  if (id === "7.1-9" || id === "7.1-10") {
    return { criterion: "2.4.2", tag: "wcag242", severity: "serious", help: "The PDF needs a title that readers show" };
  }
  if (id === "7.18.1-3") {
    return { criterion: "4.1.2", tag: "wcag412", severity: "serious", help: "Form fields in the PDF need names" };
  }
  if (has("lang")) {
    return { criterion: "3.1.1", tag: "wcag311", severity: "serious", help: "The PDF needs its language set" };
  }
  if (has("alt-text") || has("figure")) {
    return { criterion: "1.1.1", tag: "wcag111", severity: "critical", help: "Figures and other non-text content in the PDF need alt text" };
  }
  if (id === "6.2-1" || id === "7.1-11") {
    return { criterion: "1.3.1", tag: "wcag131", severity: "serious", help: "The PDF is not tagged" };
  }
  if (has("structure") || has("artifact") || has("table") || has("list") || has("heading") || has("toc")) {
    return { criterion: "1.3.1", tag: "wcag131", severity: "serious", help: "The PDF's tags do not describe its structure correctly" };
  }
  if (has("metadata")) {
    return { criterion: null, tag: null, severity: "moderate", help: "The PDF is missing the metadata that marks it as accessible (PDF/UA)" };
  }
  if (has("font")) {
    return { criterion: null, tag: null, severity: "moderate", help: "A font in the PDF cannot be read reliably by assistive technology" };
  }
  return { criterion: null, tag: null, severity: "moderate", help: `The PDF fails PDF/UA-1 rule ${id}` };
}

// veraPDF's report for one file, as the rules it failed.
export function parseVeraPdfReport(report) {
  const job = report?.report?.jobs?.[0];
  if (!job) {
    throw new Error("veraPDF returned no result");
  }
  if (job.taskException) {
    throw new Error(`veraPDF could not read the file: ${job.taskException.exceptionMessage ?? job.taskException.exception ?? "unknown error"}`);
  }
  const result = Array.isArray(job.validationResult) ? job.validationResult[0] : job.validationResult;
  if (!result) {
    throw new Error("veraPDF returned no validation result");
  }
  const rules = (result.details?.ruleSummaries ?? [])
    .filter((rule) => (rule.ruleStatus ?? rule.status ?? "").toUpperCase() === "FAILED")
    .map((rule) => ({
      specification: rule.specification ?? "",
      clause: String(rule.clause),
      test_number: Number(rule.testNumber),
      description: rule.description ?? "",
      tags: Array.isArray(rule.tags) ? rule.tags : String(rule.tags ?? "").split(",").filter(Boolean),
      failed_checks: Number(rule.failedChecks ?? 1)
    }));
  return { compliant: result.compliant === true && rules.length === 0, rules };
}

// A client for the veraPDF REST service (the verapdf/rest image).
export function createVeraPdfClient({ baseUrl, timeoutMs = 120000, fetchImpl = fetch } = {}) {
  const endpoint = new URL("/api/validate/ua1", baseUrl).toString();
  return {
    profile: PDF_UA_PROFILE,
    async check({ url, bytes }) {
      const form = new FormData();
      const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "document.pdf");
      form.append("file", new Blob([bytes], { type: "application/pdf" }), name);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { accept: "application/json" },
          body: form,
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        if (error?.name === "TimeoutError") {
          throw new Error(`veraPDF took longer than ${Math.round(timeoutMs / 1000)} seconds`);
        }
        throw new PdfCheckerUnavailableError(`veraPDF is not reachable at ${baseUrl}: ${error?.cause?.code ?? error?.message ?? error}`);
      }
      if ([502, 503, 504].includes(response.status)) {
        throw new PdfCheckerUnavailableError(`veraPDF answered HTTP ${response.status}`);
      }
      const text = await response.text();
      let report;
      try {
        report = JSON.parse(text);
      } catch {
        throw new Error(`veraPDF answered HTTP ${response.status} with no report`);
      }
      return parseVeraPdfReport(report);
    }
  };
}

// Downloads a document with a size cap. Throttle and HTTP errors are the
// politeness module's, so the host gate treats them like page fetches.
export function createHttpFetchDocument(userAgent = "wcag-guide-worker/0.1.0") {
  return async function fetchDocument(url, { signal, maxBytes }) {
    const response = await fetch(url, { signal, headers: { "user-agent": userAgent } });
    if (THROTTLE_STATUSES.has(response.status)) {
      throw new ThrottledError(url, response.status, parseRetryAfter(response.headers.get("retry-after")));
    }
    if (!response.ok) {
      throw new HttpStatusError(url, response.status);
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel();
      throw new DocumentTooLargeError(url, maxBytes);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > maxBytes) {
        throw new DocumentTooLargeError(url, maxBytes);
      }
      chunks.push(chunk);
    }
    return { status: response.status, contentType: response.headers.get("content-type"), bytes: Buffer.concat(chunks) };
  };
}

// PDF checking settings from the environment, as executeScanJob dependencies.
// VERAPDF_URL unset means no PDF checking.
export function pdfCheckFromEnv(env = process.env, { userAgent } = {}) {
  const int = (name, fallback) => {
    const value = Number.parseInt(env[name] ?? "", 10);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  if (!env.VERAPDF_URL) {
    return {};
  }
  return {
    pdfChecker: createVeraPdfClient({ baseUrl: env.VERAPDF_URL, timeoutMs: int("VERAPDF_TIMEOUT_MS", 120000) }),
    fetchDocument: createHttpFetchDocument(userAgent),
    pdfLimits: {
      maxFiles: int("PDF_CHECK_MAX_FILES", 50),
      maxBytes: int("PDF_CHECK_MAX_MB", 25) * 1024 * 1024
    }
  };
}

const manualNote = "A person still needs to check reading order and whether alt text describes each image. veraPDF cannot judge either.";

// One finding per failed rule, on the document.
export function findingsForPdf(documentUrl, rules) {
  return rules.map((rule) => {
    const mapped = mapRule(rule);
    const id = `${rule.clause}-${rule.test_number}`;
    const times = rule.failed_checks === 1 ? "once" : `${rule.failed_checks} times`;
    return {
      ruleId: `pdfua1-${id}`,
      severity: mapped.severity,
      selector: "",
      // The document URL, so the same rule on two PDFs is two findings.
      snippet: documentUrl,
      failure_summary: `${mapped.help}. veraPDF found this ${times}. ${rule.description}`.trim(),
      rule_help: mapped.help,
      rule_description: `${rule.specification ? `${rule.specification} ` : ""}clause ${rule.clause}, test ${rule.test_number}: ${rule.description}`,
      rule_help_url: RULE_HELP_URL,
      rule_tags: ["pdfua1", ...(mapped.tag ? [mapped.tag, "wcag2a"] : [])]
    };
  });
}

// Runs the checks for a run's PDFs. Returns what each document's check found,
// keyed by URL, and the raw findings to map. Fetches go through `request`,
// which is the scan's polite request path.
export async function checkPdfs(documents, { pdfChecker, fetchDocument, limits, request, allowed = () => true, timeoutMs }) {
  const checks = new Map();
  const rawFindings = [];
  const maxFiles = limits?.maxFiles ?? 50;
  const maxBytes = limits?.maxBytes ?? 25 * 1024 * 1024;
  let checked = 0;
  let unavailable = null;
  for (const document of documents) {
    if (document.type !== "pdf") continue;
    const base = { tool: "veraPDF", profile: PDF_UA_PROFILE };
    if (unavailable) {
      checks.set(document.url, { ...base, state: "not_checked", failed_rules: null, note: `Not machine-checked: ${unavailable}. A person needs to check it.` });
      continue;
    }
    if (checked >= maxFiles) {
      checks.set(document.url, { ...base, state: "not_checked", failed_rules: null, note: `Not machine-checked: this scan checks at most ${maxFiles} PDFs. A person needs to check it.` });
      continue;
    }
    if (!allowed(document.url)) {
      checks.set(document.url, { ...base, state: "not_checked", failed_rules: null, note: "Not machine-checked: robots.txt does not allow fetching it. A person needs to check it." });
      continue;
    }
    checked += 1;
    try {
      const fetched = await request(document.url, async () => {
        const signal = AbortSignal.timeout(timeoutMs);
        return fetchDocument(document.url, { signal, maxBytes });
      });
      const outcome = await pdfChecker.check({ url: document.url, bytes: fetched.bytes });
      if (outcome.rules.length === 0) {
        checks.set(document.url, { ...base, state: "passed", failed_rules: 0, note: `veraPDF found no PDF/UA-1 failures. ${manualNote}` });
      } else {
        checks.set(document.url, {
          ...base,
          state: "failed",
          failed_rules: outcome.rules.length,
          note: `veraPDF found ${outcome.rules.length} PDF/UA-1 ${outcome.rules.length === 1 ? "rule" : "rules"} failing. ${manualNote}`
        });
        rawFindings.push(...findingsForPdf(document.url, outcome.rules).map((finding) => ({ ...finding, documentUrl: document.url })));
      }
    } catch (error) {
      if (error instanceof StopScanError) {
        throw error;
      }
      if (error instanceof PdfCheckerUnavailableError) {
        unavailable = "veraPDF was not reachable";
        checked -= 1;
        checks.set(document.url, { ...base, state: "not_checked", failed_rules: null, note: `Not machine-checked: ${unavailable}. A person needs to check it.` });
        continue;
      }
      checks.set(document.url, { ...base, state: "not_checked", failed_rules: null, note: `Not machine-checked: ${error?.message ?? error}. A person needs to check it.` });
    }
  }
  return { checks, rawFindings };
}
