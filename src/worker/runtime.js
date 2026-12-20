import { HttpStatusError, THROTTLE_STATUSES, ThrottledError, parseRetryAfter } from "./politeness.js";
import { createDemoScannerAdapter, createNoopScannerAdapter } from "./scanner-adapters.js";
import { createPlaywrightAxeScannerAdapter } from "./playwright-axe-adapter.js";

export function createScannerAdapter(kind = process.env.SCANNER_ADAPTER ?? "playwright-axe") {
  switch (kind) {
    case "demo":
      return createDemoScannerAdapter();
    case "playwright-axe":
      return createPlaywrightAxeScannerAdapter();
    case "noop":
      return createNoopScannerAdapter();
    default:
      throw new Error(`Unsupported scanner adapter: ${kind}`);
  }
}

export function createHttpFetchPage(defaultUserAgent = "wcag-guide-worker/0.1.0") {
  return async function fetchPage(url, { signal } = {}) {
    const response = await fetch(url, {
      signal,
      headers: {
        "user-agent": defaultUserAgent
      }
    });

    if (THROTTLE_STATUSES.has(response.status)) {
      throw new ThrottledError(url, response.status, parseRetryAfter(response.headers.get("retry-after")));
    }

    if (!response.ok) {
      throw new HttpStatusError(url, response.status);
    }

    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      html: await response.text()
    };
  };
}

// What a worker scans with. The playwright-axe adapter runs in one browser
// session that both crawls and scans; WORKER_MODE=attended (the default) shows
// the window and waits for a person when a site blocks the scan, and
// WORKER_MODE=headless (Docker, CI) fails over to backoff instead.
export async function createScanRuntime(env = process.env, { onAttention } = {}) {
  const kind = env.SCANNER_ADAPTER ?? "playwright-axe";
  if (kind !== "playwright-axe") {
    const scanner = createScannerAdapter(kind);
    return {
      mode: "http",
      scanner,
      fetchPageFor: (userAgent) => createHttpFetchPage(userAgent),
      idle: async () => {},
      describe: async () => ({}),
      close: async () => scanner.close?.()
    };
  }

  const { createBrowserSession, defaultProfileDir } = await import("./browser-session.js");
  const headed = (env.WORKER_MODE ?? "attended") !== "headless";
  const session = createBrowserSession({
    headed,
    attended: headed,
    profileDir: env.WORKER_BROWSER_PROFILE ?? defaultProfileDir,
    viewport: env.SCANNER_VIEWPORT,
    onAttention: (message) => onAttention?.(message)
  });
  return {
    mode: headed ? "attended" : "headless",
    scanner: session.scanner,
    fetchPageFor: () => session.fetchPage,
    idle: session.idle,
    describe: session.describe,
    close: session.close
  };
}
