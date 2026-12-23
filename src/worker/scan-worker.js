import { buildFindingFingerprint } from "../shared/fingerprint.js";
import { resolveComplianceProfile } from "../shared/compliance-profiles.js";
import { normalizeUrl } from "../shared/url-normalization.js";
import { validateWorkerJobPayload } from "./job-schema.js";
import { extractLinksFromHtml } from "./link-extractor.js";
import { createNoopScannerAdapter } from "./scanner-adapters.js";
import { HttpStatusError, StopScanError, ThrottledError, createHostGate, parseRobots } from "./politeness.js";
import { PDF_UA_PROFILE, checkPdfs } from "./pdf-check.js";
import { packetChecks } from "./review-packets.js";

// Pages photographed for the manual checks in one scan.
const PACKET_PAGES = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const nonHtmlExtensions = new Set([
  ".7z",
  ".avi",
  ".bmp",
  ".csv",
  ".doc",
  ".docx",
  ".epub",
  ".gif",
  ".gz",
  ".jpeg",
  ".jpg",
  ".json",
  ".mov",
  ".mp3",
  ".mp4",
  ".mpeg",
  ".mpg",
  ".odp",
  ".ods",
  ".odt",
  ".pdf",
  ".png",
  ".ppt",
  ".pptx",
  ".rar",
  ".rtf",
  ".svg",
  ".tar",
  ".tgz",
  ".tif",
  ".tiff",
  ".txt",
  ".wav",
  ".webm",
  ".webp",
  ".xls",
  ".xlsx",
  ".xml",
  ".zip"
]);

function getPathExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    const lastDot = pathname.lastIndexOf(".");
    const lastSlash = pathname.lastIndexOf("/");
    if (lastDot <= lastSlash) {
      return "";
    }
    return pathname.slice(lastDot).toLowerCase();
  } catch {
    return "";
  }
}

// Documents a public entity publishes. Title II covers them too, and axe
// cannot check them, so the crawl lists them for a person.
const documentExtensions = new Set([".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".odt", ".odp", ".ods", ".rtf", ".epub"]);

function documentType(url) {
  const extension = getPathExtension(url);
  return documentExtensions.has(extension) ? extension.slice(1) : null;
}

function isLikelyHtmlUrl(url) {
  const extension = getPathExtension(url);
  return extension === "" || !nonHtmlExtensions.has(extension);
}

function isHtmlLikeContentType(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return true;
  }

  const normalized = value.toLowerCase();
  return normalized.includes("text/html")
    || normalized.includes("application/xhtml+xml");
}

function normalizeJobOptions(job) {
  return {
    baseUrl: job.base_url,
    allowedDomains: job.allowed_domains ?? [],
    pathAllowlist: job.scan_options.path_allowlist ?? [],
    pathDenylist: job.scan_options.path_denylist ?? [],
    queryParamAllowlist: job.scan_options.query_param_allowlist ?? []
  };
}

function createRunSummary() {
  return {
    pages_scanned: 0,
    findings_total: 0,
    new_count: 0,
    resolved_count: 0,
    persistent_count: 0
  };
}

// What makes two findings the same problem: the rule and the element, on
// whatever page. A shared header that fails on 40 pages is one cause.
export function causeKey({ rule_id, normalized_selector, snippet_hash }) {
  return [rule_id, normalized_selector, snippet_hash].join("|");
}

function mapRawFinding({ rawFinding, pageUrl, normalizationOptions, scanRunId }) {
  const ruleId = rawFinding.ruleId ?? rawFinding.rule_id;
  const severity = rawFinding.severity ?? "moderate";
  const selector = rawFinding.selector ?? rawFinding.target ?? "";
  const snippet = rawFinding.snippet ?? rawFinding.html ?? "";
  const fingerprintResult = buildFindingFingerprint({
    ruleId,
    pageUrl,
    domSelector: selector,
    htmlSnippet: snippet,
    normalizationOptions
  });

  return {
    rule_id: ruleId,
    severity,
    fingerprint: fingerprintResult.fingerprint,
    fingerprint_version: fingerprintResult.fingerprintVersion,
    normalization_version: fingerprintResult.normalizationVersion,
    raw_selector: selector,
    normalized_selector: fingerprintResult.components.normalizedSelector,
    snippet,
    failure_summary: rawFinding.failure_summary ?? rawFinding.summary ?? "",
    rule_help: rawFinding.rule_help ?? "",
    rule_description: rawFinding.rule_description ?? "",
    rule_help_url: rawFinding.rule_help_url ?? "",
    rule_tags: Array.isArray(rawFinding.rule_tags) ? [...rawFinding.rule_tags] : [],
    snippet_hash: fingerprintResult.components.snippetHash,
    normalized_url: fingerprintResult.components.normalizedUrl,
    scan_run_id: scanRunId
  };
}

// Runs one request against a host through the gate. Throttle responses back off
// without spending a retry; the gate's circuit breaker bounds them instead.
// Other errors retry with exponential backoff.
async function politeRequest(url, request, { gate, retries, retryDelayMs }) {
  let attempt = 0;
  for (;;) {
    await gate.acquire(url);
    try {
      const result = await request();
      gate.reportSuccess(url);
      return result;
    } catch (error) {
      if (error instanceof StopScanError) {
        throw error;
      }
      if (error instanceof ThrottledError) {
        gate.reportThrottle(url, error.retryAfterMs);
        continue;
      }
      if (error instanceof HttpStatusError && !error.retryable) {
        if (error.status === 403) {
          gate.reportThrottle(url);
        }
        throw error;
      }
      if (attempt >= retries) {
        throw error;
      }
      await sleep(retryDelayMs * 2 ** attempt);
      attempt += 1;
    }
  }
}

async function fetchPageWithRetry(url, { fetchPage, timeoutMs, ...options }) {
  return politeRequest(url, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error(`Timeout fetching ${url}`)), timeoutMs);
    try {
      return await fetchPage(url, { signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  }, options);
}

async function loadRobots(baseUrl, { fetchPage, userAgent, ...options }) {
  const robotsUrl = new URL("/robots.txt", baseUrl).toString();
  try {
    const page = await fetchPageWithRetry(robotsUrl, { fetchPage, ...options, retries: 0 });
    return parseRobots(page.html ?? "", userAgent);
  } catch (error) {
    if (error instanceof StopScanError) {
      throw error;
    }
    return parseRobots("", userAgent);
  }
}

// Page URLs from a site's sitemaps, following sitemap indexes. Bounded: at
// most 10 sitemap files, and no more URLs than the scan could visit.
const MAX_SITEMAP_FILES = 10;

function sitemapLocations(xml) {
  return [...String(xml ?? "").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) =>
    match[1].replaceAll("&amp;", "&")
  );
}

async function loadSitemapUrls(sitemapUrls, { fetchPage, limit, ...options }) {
  const pending = [...sitemapUrls];
  const pages = [];
  let files = 0;
  while (pending.length > 0 && files < MAX_SITEMAP_FILES && pages.length < limit) {
    const sitemapUrl = pending.shift();
    files += 1;
    let xml;
    try {
      xml = (await fetchPageWithRetry(sitemapUrl, { fetchPage, ...options, retries: 0 })).html;
    } catch (error) {
      if (error instanceof StopScanError) {
        throw error;
      }
      continue;
    }
    const locations = sitemapLocations(xml);
    if (/<sitemapindex/i.test(xml ?? "")) {
      pending.push(...locations);
    } else {
      pages.push(...locations);
    }
  }
  return pages.slice(0, limit);
}

function shouldVisitNormalizedUrl(normalizedUrl, { seenUrls, enqueuedUrls, overLimit, maxPages }) {
  if (seenUrls.has(normalizedUrl) || enqueuedUrls.has(normalizedUrl)) {
    return false;
  }
  if (seenUrls.size + enqueuedUrls.size < maxPages) {
    return true;
  }
  // Found, but past the page limit: the run must say it did not cover them.
  overLimit?.add(normalizedUrl);
  return false;
}

function buildSeedList(job) {
  if (Array.isArray(job.seed_urls) && job.seed_urls.length > 0) {
    return job.seed_urls;
  }

  if (job.base_url) {
    return [job.base_url];
  }

  return [];
}

function enqueueUrl(queue, normalizedCandidate, depth, state, maxPages) {
  if (!isLikelyHtmlUrl(normalizedCandidate.normalizedUrl)) {
    return false;
  }
  if (!shouldVisitNormalizedUrl(normalizedCandidate.normalizedUrl, { ...state, maxPages })) {
    return false;
  }
  state.enqueuedUrls.add(normalizedCandidate.normalizedUrl);
  queue.push({
    rawUrl: normalizedCandidate.normalizedUrl,
    normalizedUrl: normalizedCandidate.normalizedUrl,
    depth
  });
  return true;
}

function extractChildCandidates(html, pageUrl, normalizationOptions) {
  const rawLinks = extractLinksFromHtml(html);
  const candidates = [];

  for (const link of rawLinks) {
    const normalized = normalizeUrl(link, {
      ...normalizationOptions,
      baseUrl: pageUrl
    });
    if (normalized.ok) {
      candidates.push(normalized);
    }
  }

  return candidates;
}

export async function executeScanJob(job, dependencies = {}) {
  const validation = validateWorkerJobPayload(job);
  if (!validation.valid) {
    throw new Error(`Invalid worker job payload: ${validation.errors.join("; ")}`);
  }

  const fetchPage = dependencies.fetchPage;
  if (typeof fetchPage !== "function") {
    throw new Error("executeScanJob requires dependencies.fetchPage");
  }

  const scanner = dependencies.scanner ?? createNoopScannerAdapter();
  const timeoutMs = dependencies.timeoutMs ?? 5000;
  const retryDelayMs = dependencies.retryDelayMs ?? 10;
  const onProgress = typeof dependencies.onProgress === "function" ? dependencies.onProgress : null;
  // Returns a reason when the scan should end early, such as a person
  // cancelling it. Checked before each batch of pages.
  const stopRequested = typeof dependencies.stopRequested === "function" ? dependencies.stopRequested : async () => null;
  const gate = dependencies.hostGate ?? createHostGate({ minIntervalMs: 0 });
  const politeOptions = { gate, retries: job.scan_options.retries, retryDelayMs };
  const skippedByRobots = [];
  // Pages scanned without some of their CSS, so their contrast results are wrong.
  // Pictures for a person or agent to check fixes by: one of each problem
  // the first time it is seen, and one of where a problem found last time
  // used to be, on the page it was on.
  const evidence = [];
  const photographed = new Set();
  const priorByPage = new Map();
  for (const prior of job.prior_instances ?? []) {
    const list = priorByPage.get(prior.page_url) ?? [];
    list.push(prior);
    priorByPage.set(prior.page_url, list);
  }
  async function photograph(pageUrl, pageCauses) {
    const shoot = async (state, item) => {
      const key = causeKey(item);
      if (photographed.has(`${state}|${key}`)) return;
      photographed.add(`${state}|${key}`);
      // A problem only found in dark mode is photographed in dark mode.
      const dark = /^In dark mode:/.test(item.failure_summary ?? "");
      const shot = await scanner.capture({ selector: item.selector, ...(dark ? { colorScheme: "dark" } : {}) });
      evidence.push({
        cause_key: key,
        rule_id: item.rule_id,
        page_url: pageUrl,
        selector: item.selector,
        state,
        ...(shot?.found ? { image: shot.image, width: shot.width, height: shot.height } : {})
      });
    };
    for (const finding of pageCauses.values()) {
      await shoot("present", { ...finding, selector: finding.raw_selector });
    }
    for (const prior of priorByPage.get(pageUrl) ?? []) {
      if (!pageCauses.has(causeKey(prior))) {
        await shoot("absent", prior);
      }
    }
  }
  // Pictures for the manual checks, from the first page in each part of the
  // site. Pages of one part mostly share a template.
  const reviewPackets = [];
  const packetParts = new Set();
  async function photographForReview(pageUrl) {
    const part = job.mode === "page" ? pageUrl : new URL(pageUrl).pathname.split("/")[1] ?? "";
    if (packetParts.has(part) || packetParts.size >= PACKET_PAGES) return;
    packetParts.add(part);
    try {
      for (const packet of await scanner.reviewPackets()) {
        reviewPackets.push({ ...packet, page_url: pageUrl });
      }
    } catch (error) {
      // Only a window stuck at the wrong size makes later pages wrong.
      if (error instanceof StopScanError) {
        stopReason = error.message;
        return;
      }
      for (const checkId of packetChecks) {
        reviewPackets.push({ check_id: checkId, page_url: pageUrl, facts: {}, images: [], not_captured: `The pictures failed: ${String(error?.message ?? error).split("\n")[0].slice(0, 200)}` });
      }
    }
  }
  const missingStyles = [];
  let stopReason = null;
  const normalizationOptions = normalizeJobOptions(job);
  const complianceProfile = resolveComplianceProfile(job.compliance_profile);
  const queue = [];
  const state = {
    seenUrls: new Set(),
    enqueuedUrls: new Set(),
    overLimit: new Set()
  };
  const visitedPages = [];
  const findings = [];
  const failures = [];
  // Results axe could not decide, for a person to check. Not findings.
  const reviewItems = [];
  // Linked documents, by URL, with the pages that link to them.
  const linkParents = new Map();
  const documents = new Map();
  const summary = createRunSummary();
  const discoveredLinks = new Set();

  let robots = null;
  const seeds = buildSeedList(job);
  if (dependencies.respectRobots && seeds.length > 0) {
    try {
      robots = await loadRobots(seeds[0], {
        fetchPage,
        timeoutMs,
        userAgent: job.scanner_context?.user_agent ?? "",
        ...politeOptions
      });
      if (robots.crawlDelayMs != null) {
        gate.setMinInterval(seeds[0], robots.crawlDelayMs);
      }
    } catch (error) {
      if (!(error instanceof StopScanError)) {
        throw error;
      }
      stopReason = error.message;
    }
  }
  const robotsAllows = (url) => {
    if (robots == null || robots.isAllowed(url)) {
      return true;
    }
    skippedByRobots.push(url);
    return false;
  };

  for (const seedUrl of stopReason ? [] : seeds) {
    const normalized = normalizeUrl(seedUrl, normalizationOptions);
    if (normalized.ok && robotsAllows(normalized.normalizedUrl)) {
      enqueueUrl(queue, normalized, 0, state, job.scan_options.max_pages);
    }
  }

  // A full scan also starts from the sitemaps robots.txt names, or from
  // /sitemap.xml when it names none, so pages nothing links to are still
  // checked. Off-site and disallowed URLs drop.
  let sitemapUrls = 0;
  const sitemaps = robots?.sitemaps?.length > 0
    ? robots.sitemaps
    : robots ? [new URL("/sitemap.xml", seeds[0]).toString()] : [];
  if (stopReason == null && job.mode === "full" && sitemaps.length > 0) {
    try {
      const locations = await loadSitemapUrls(sitemaps, {
        fetchPage,
        timeoutMs,
        limit: job.scan_options.max_pages,
        ...politeOptions
      });
      for (const location of locations) {
        const normalized = normalizeUrl(location, normalizationOptions);
        if (normalized.ok && robotsAllows(normalized.normalizedUrl)
          && enqueueUrl(queue, normalized, 1, state, job.scan_options.max_pages)) {
          sitemapUrls += 1;
        }
      }
    } catch (error) {
      if (!(error instanceof StopScanError)) {
        throw error;
      }
      stopReason = error.message;
    }
  }

  while (stopReason == null && queue.length > 0 && summary.pages_scanned < job.scan_options.max_pages) {
    stopReason = await stopRequested();
    if (stopReason != null) {
      break;
    }
    // A scanner that shares the fetch session scans the page fetchPage just
    // loaded, so pages must go one at a time.
    const batchSize = scanner.sharesFetchSession ? 1 : job.scan_options.concurrency;
    const batch = queue.splice(0, batchSize);
    const results = await Promise.all(
      batch.map(async (queueItem) => {
        state.enqueuedUrls.delete(queueItem.normalizedUrl);
        if (state.seenUrls.has(queueItem.normalizedUrl)) {
          return null;
        }

        state.seenUrls.add(queueItem.normalizedUrl);

        try {
          const page = await fetchPageWithRetry(queueItem.rawUrl, {
            fetchPage,
            timeoutMs,
            ...politeOptions
          });
          return { queueItem, page };
        } catch (error) {
          if (error instanceof StopScanError) {
            stopReason = error.message;
          }
          failures.push({
            url: queueItem.normalizedUrl,
            depth: queueItem.depth,
            error: error instanceof Error ? error.message : String(error),
            ...(error instanceof HttpStatusError ? { status: error.status } : {})
          });
          return null;
        }
      })
    );

    let progressed = false;
    let lastPageUrl = null;
    for (const result of results) {
      if (stopReason != null) {
        break;
      }
      if (result == null) {
        continue;
      }

      const { page } = result;
      let { queueItem } = result;

      // Record the page where the browser landed, not the link it followed.
      // A redirect off the site (often a sign-in page) is not scanned.
      if (page.finalUrl && page.finalUrl !== queueItem.rawUrl) {
        const landed = normalizeUrl(page.finalUrl, normalizationOptions);
        if (!landed.ok) {
          failures.push({
            url: queueItem.normalizedUrl,
            depth: queueItem.depth,
            error: `Redirected to ${URL.parse(page.finalUrl)?.host ?? page.finalUrl}, outside the scan; not scanned.`
          });
          continue;
        }
        if (landed.normalizedUrl !== queueItem.normalizedUrl) {
          if (visitedPages.some((visited) => visited.url === landed.normalizedUrl)) {
            continue;
          }
          state.seenUrls.add(landed.normalizedUrl);
          queueItem = { ...queueItem, normalizedUrl: landed.normalizedUrl };
        }
      }

      if (!isLikelyHtmlUrl(queueItem.normalizedUrl) || !isHtmlLikeContentType(page.contentType)) {
        continue;
      }

      progressed = true;
      summary.pages_scanned += 1;
      lastPageUrl = queueItem.normalizedUrl;
      const html = page.html ?? "";

      const visited = {
        url: queueItem.normalizedUrl,
        depth: queueItem.depth,
        status_code: page.status ?? 200
      };
      if (typeof scanner.visibleText === "function") {
        visited.visible_text = await scanner.visibleText();
      }
      visitedPages.push(visited);
      if (Array.isArray(page.missingStyles) && page.missingStyles.length > 0) {
        missingStyles.push({ url: queueItem.normalizedUrl, stylesheets: page.missingStyles });
      }

      let rawFindings;
      try {
        const scan = () => scanner.scanPage({
          url: queueItem.normalizedUrl,
          html,
          scannerContext: job.scanner_context,
          job: {
            ...job,
            compliance_profile: complianceProfile
          }
        });
        rawFindings = scanner.sharesFetchSession
          ? await scan()
          : await politeRequest(queueItem.normalizedUrl, scan, politeOptions);
      } catch (error) {
        if (!(error instanceof StopScanError)) {
          throw error;
        }
        stopReason = error.message;
        failures.push({ url: queueItem.normalizedUrl, depth: queueItem.depth, error: error.message });
        break;
      }

      const reviewKinds = { needs_review: "undecided", advisory: "advisory", keyboard: "keyboard" };
      const pageCauses = new Map();
      for (const rawFinding of rawFindings) {
        if (reviewKinds[rawFinding.result_type]) {
          reviewItems.push({
            kind: reviewKinds[rawFinding.result_type],
            page_url: queueItem.normalizedUrl,
            rule_id: rawFinding.rule_id,
            impact: rawFinding.severity ?? null,
            selector: rawFinding.selector ?? "",
            snippet: rawFinding.snippet ?? "",
            message: rawFinding.failure_summary ?? "",
            rule_help: rawFinding.rule_help ?? "",
            rule_tags: rawFinding.rule_tags ?? []
          });
          continue;
        }
        const finding = mapRawFinding({
          rawFinding,
          pageUrl: queueItem.normalizedUrl,
          normalizationOptions,
          scanRunId: job.scan_run_id
        });
        findings.push(finding);
        pageCauses.set(causeKey(finding), finding);
      }

      if (typeof scanner.capture === "function") {
        await photograph(queueItem.normalizedUrl, pageCauses);
      }

      // Last, because pressing Tab can open menus and move the page.
      if (typeof scanner.keyboardCheck === "function") {
        for (const item of await scanner.keyboardCheck().catch(() => [])) {
          reviewItems.push({
            kind: "keyboard",
            page_url: queueItem.normalizedUrl,
            rule_id: item.rule_id,
            impact: item.severity ?? null,
            selector: item.selector ?? "",
            snippet: item.snippet ?? "",
            message: item.failure_summary ?? "",
            rule_help: item.rule_help ?? "",
            rule_tags: item.rule_tags ?? []
          });
        }
      }

      // Last of all: it presses Tab and resizes the window.
      if (job.scan_options.review_packets === true && typeof scanner.reviewPackets === "function") {
        await photographForReview(queueItem.normalizedUrl);
      }

      summary.findings_total = findings.length;

      // A page rescan checks the pages it names and nothing they link to.
      if (job.mode === "page" || queueItem.depth >= job.scan_options.max_depth) {
        continue;
      }

      for (const child of extractChildCandidates(html, queueItem.normalizedUrl, normalizationOptions)) {
        const type = documentType(child.normalizedUrl);
        if (type) {
          if (!documents.has(child.normalizedUrl)) {
            documents.set(child.normalizedUrl, { url: child.normalizedUrl, type, linked_from: [] });
          }
          const linkedFrom = documents.get(child.normalizedUrl).linked_from;
          if (!linkedFrom.includes(queueItem.normalizedUrl)) {
            linkedFrom.push(queueItem.normalizedUrl);
          }
          continue;
        }
        // Who links where, so a page that turns out missing can be traced
        // back to the pages carrying the broken link. A few are enough.
        const parents = linkParents.get(child.normalizedUrl) ?? [];
        if (parents.length < 10 && !parents.includes(queueItem.normalizedUrl)) {
          parents.push(queueItem.normalizedUrl);
          linkParents.set(child.normalizedUrl, parents);
        }
        if (job.mode === "path" && !child.normalizedPath.startsWith(job.path_prefix)) {
          continue;
        }
        if (!robotsAllows(child.normalizedUrl)) {
          continue;
        }
        const enqueued = enqueueUrl(queue, child, queueItem.depth + 1, state, job.scan_options.max_pages);
        if (enqueued) {
          discoveredLinks.add(child.normalizedUrl);
        }
      }
    }

    if (progressed && onProgress) {
      await onProgress({
        ...summary,
        last_page_url: lastPageUrl
      });
    }
  }

  // A full scan checks the PDFs it found with veraPDF, when one is set up.
  // Each download goes through the host gate like a page.
  const checkedDocuments = [];
  if (job.mode === "full" && job.scan_options?.check_pdfs === false) {
    for (const document of documents.values()) {
      if (document.type === "pdf") {
        document.machine_check = { tool: "veraPDF", profile: PDF_UA_PROFILE, state: "not_checked", failed_rules: null, note: "Not machine-checked: PDF checks were turned off for this scan. A person needs to check it." };
      }
    }
  } else if (stopReason == null && job.mode === "full" && dependencies.pdfChecker && typeof dependencies.fetchDocument === "function") {
    try {
      const { checks, rawFindings } = await checkPdfs([...documents.values()], {
        pdfChecker: dependencies.pdfChecker,
        fetchDocument: dependencies.fetchDocument,
        limits: dependencies.pdfLimits,
        timeoutMs: dependencies.pdfFetchTimeoutMs ?? Math.max(timeoutMs, 60000),
        allowed: (url) => robots == null || robots.isAllowed(url),
        request: (url, run) => politeRequest(url, run, politeOptions)
      });
      for (const [url, check] of checks) {
        documents.get(url).machine_check = check;
        if (check.state === "passed" || check.state === "failed") {
          checkedDocuments.push(url);
        }
      }
      for (const rawFinding of rawFindings) {
        findings.push(mapRawFinding({ rawFinding, pageUrl: rawFinding.documentUrl, normalizationOptions, scanRunId: job.scan_run_id }));
      }
      summary.findings_total = findings.length;
    } catch (error) {
      if (!(error instanceof StopScanError)) {
        throw error;
      }
      stopReason = error.message;
    }
  }

  const runState = summary.pages_scanned === 0 && failures.length > 0 ? "failed" : "completed";

  const leftOver = [...state.overLimit].filter((url) => !state.seenUrls.has(url)).length + queue.length;
  if (stopReason == null && leftOver > 0) {
    const limit = job.scan_options.max_pages;
    stopReason = `Stopped at the ${limit}-page limit. ${leftOver} more ${leftOver === 1 ? "page was" : "pages were"} found and not checked. Raise the page limit and rescan to cover them.`;
  }

  return {
    run: {
      id: job.scan_run_id,
      mode: job.mode,
      state: runState,
      scanner_context: job.scanner_context,
      compliance_profile: complianceProfile,
      summary
    },
    pages: visitedPages,
    findings,
    review_items: reviewItems,
    review_packets: reviewPackets,
    documents: [...documents.values()],
    // PDFs veraPDF checked: their findings are complete for this run.
    checked_documents: checkedDocuments,
    sitemap_urls: sitemapUrls,
    failures,
    broken_links: failures
      .filter((failure) => failure.status === 404 || failure.status === 410)
      .map((failure) => ({ url: failure.url, status: failure.status, linked_from: linkParents.get(failure.url) ?? [] }))
      .sort((left, right) => left.url.localeCompare(right.url)),
    discovered_links: [...discoveredLinks],
    skipped_by_robots: [...new Set(skippedByRobots)],
    pages_missing_styles: missingStyles,
    // A problem pictured as gone from one page but found on a later one is
    // not fixed; keep only the picture of it still there.
    evidence: evidence.filter((e) => e.state === "present" || !findings.some((f) => causeKey(f) === e.cause_key)),
    stop_reason: stopReason
  };
}
