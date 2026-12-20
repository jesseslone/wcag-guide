import { THROTTLE_STATUSES, ThrottledError, parseRetryAfter } from "./politeness.js";

function parseViewport(viewport = "1440x900") {
  const match = /^(\d+)x(\d+)$/.exec(viewport);
  if (!match) {
    return { width: 1440, height: 900 };
  }

  return {
    width: Number.parseInt(match[1], 10),
    height: Number.parseInt(match[2], 10)
  };
}

// Elements per rule per page kept from axe's undecided results. One gradient
// background can leave hundreds; a person needs examples, not all of them.
export const REVIEW_ITEMS_PER_RULE = 20;

function mapNode(violation, node) {
  return {
    rule_id: violation.id,
    severity: violation.impact ?? "moderate",
    selector: Array.isArray(node.target) ? node.target.join(" ") : "",
    snippet: node.html ?? "",
    summary: node.failureSummary ?? violation.description ?? violation.help ?? "",
    failure_summary: node.failureSummary ?? "",
    rule_help: violation.help ?? "",
    rule_description: violation.description ?? "",
    rule_help_url: violation.helpUrl ?? "",
    rule_tags: Array.isArray(violation.tags) ? [...violation.tags] : []
  };
}

// Violations become findings. Results axe could not decide ("incomplete")
// come back with result_type needs_review, for a person to check. When
// requiredTags is given, a violation of a rule outside it (axe's
// best-practice rules: heading order, landmarks, skip links) comes back as
// advisory: worth fixing, but not a WCAG failure.
export function mapAxeResultsToRawFindings(results = {}, { requiredTags = null } = {}) {
  const findings = [];
  const required = Array.isArray(requiredTags) && requiredTags.length > 0 ? new Set(requiredTags) : null;

  for (const incomplete of results.incomplete ?? []) {
    for (const node of (incomplete.nodes ?? []).slice(0, REVIEW_ITEMS_PER_RULE)) {
      findings.push({ ...mapNode(incomplete, node), result_type: "needs_review" });
    }
  }

  for (const violation of results.violations ?? []) {
    const advisory = required != null && !(violation.tags ?? []).some((tag) => required.has(tag));
    if (advisory) {
      for (const node of (violation.nodes ?? []).slice(0, REVIEW_ITEMS_PER_RULE)) {
        findings.push({ ...mapNode(violation, node), result_type: "advisory" });
      }
      continue;
    }
    for (const node of violation.nodes ?? []) {
      findings.push(mapNode(violation, node));
    }
  }

  return findings;
}


// The tags axe runs with for a profile. A required profile also runs axe's
// best-practice rules; what only those rules find comes back advisory.
export function axeRunFor(profile, fallbackTags = null) {
  const tags = Array.isArray(profile?.axe_tags) && profile.axe_tags.length > 0 ? profile.axe_tags : fallbackTags;
  if (!Array.isArray(tags) || tags.length === 0) {
    return { tags: null, requiredTags: null };
  }
  if (profile?.advisory || tags.includes("best-practice")) {
    return { tags, requiredTags: null };
  }
  return { tags: [...tags, "best-practice"], requiredTags: tags };
}

async function defaultLoadModules() {
  try {
    const [{ chromium }, axeModule] = await Promise.all([
      import("playwright"),
      import("@axe-core/playwright")
    ]);

    return {
      chromium,
      AxeBuilder: axeModule.default ?? axeModule.AxeBuilder ?? axeModule
    };
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    throw new Error(
      "Playwright + axe adapter requires installed dependencies (`playwright`, `@axe-core/playwright`). "
        + `Original error: ${details}`
    );
  }
}

export function createPlaywrightAxeScannerAdapter(options = {}) {
  const loadModules = options.loadModules ?? defaultLoadModules;
  let browserPromise = null;
  let launchedBrowser = null;

  async function getBrowser() {
    if (options.browser != null) {
      return options.browser;
    }

    if (browserPromise == null) {
      browserPromise = (async () => {
        const { chromium } = await loadModules();
        launchedBrowser = await chromium.launch({
          headless: options.headless ?? true
        });
        return launchedBrowser;
      })();
    }

    return browserPromise;
  }

  return {
    async scanPage({ url, scannerContext, job }) {
      const { AxeBuilder } = await loadModules();
      const browser = await getBrowser();
      const context = await browser.newContext({
        userAgent: scannerContext?.user_agent,
        viewport: parseViewport(scannerContext?.viewport)
      });
      const page = await context.newPage();

      try {
        const response = await page.goto(url, {
          waitUntil: options.waitUntil ?? "networkidle",
          timeout: options.timeoutMs ?? 30000
        });
        if (response != null && THROTTLE_STATUSES.has(response.status())) {
          throw new ThrottledError(url, response.status(), parseRetryAfter(await response.headerValue("retry-after")));
        }

        let builder = new AxeBuilder({ page });
        const run = axeRunFor(job?.compliance_profile, options.tags);
        if (typeof builder.withTags === "function" && run.tags) {
          builder = builder.withTags(run.tags);
        }
        if (
          typeof builder.disableRules === "function"
          && Array.isArray(options.disabledRules)
          && options.disabledRules.length > 0
        ) {
          builder = builder.disableRules(options.disabledRules);
        }

        const results = await builder.analyze();
        return mapAxeResultsToRawFindings(results, { requiredTags: run.requiredTags });
      } finally {
        await page.close();
        await context.close();
      }
    },

    async close() {
      if (launchedBrowser != null) {
        await launchedBrowser.close();
        launchedBrowser = null;
        browserPromise = null;
      }
    }
  };
}
