// Per-host request pacing, throttle backoff, and robots.txt handling for the crawler.

export class ThrottledError extends Error {
  constructor(url, status, retryAfterMs = null) {
    super(`Throttled by ${url}: HTTP ${status}`);
    this.name = "ThrottledError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

// Ends the whole crawl, keeping what was scanned so far. The message becomes
// the run's stop reason.
export class StopScanError extends Error {
  constructor(message) {
    super(message);
    this.name = "StopScanError";
  }
}

export class CircuitOpenError extends StopScanError {
  constructor(host, throttles) {
    super(`Stopped crawling ${host} after ${throttles} consecutive throttle responses`);
    this.name = "CircuitOpenError";
    this.host = host;
  }
}

export const THROTTLE_STATUSES = new Set([429, 503]);

// A non-throttle HTTP failure. Client errors are not retried; a 403 may be a
// firewall blocking the crawler, so the caller backs off the host as well.
export class HttpStatusError extends Error {
  constructor(url, status) {
    super(`Failed to fetch ${url}: ${status}`);
    this.name = "HttpStatusError";
    this.status = status;
  }

  get retryable() {
    return this.status >= 500 || this.status === 408;
  }
}

// Retry-After is either delta-seconds or an HTTP date.
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null) {
    return null;
  }
  const trimmed = String(value).trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000;
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) {
    return null;
  }
  return Math.max(0, date - now);
}

function hostOf(url) {
  return new URL(url).host.toLowerCase();
}

export function createHostGate({
  minIntervalMs = 1000,
  maxBackoffMs = 120000,
  maxConsecutiveThrottles = 4,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  random = Math.random
} = {}) {
  const hosts = new Map();

  function hostState(host) {
    if (!hosts.has(host)) {
      hosts.set(host, {
        intervalMs: minIntervalMs,
        nextAllowedAt: 0,
        throttles: 0,
        tail: Promise.resolve()
      });
    }
    return hosts.get(host);
  }

  return {
    // Resolves when the caller may send one request to the URL's host.
    // Callers for the same host are served one at a time, in order.
    acquire(url) {
      const state = hostState(hostOf(url));
      const turn = state.tail.then(async () => {
        const wait = state.nextAllowedAt - now();
        if (wait > 0) {
          await sleep(wait);
        }
        state.nextAllowedAt = now() + state.intervalMs;
      });
      state.tail = turn.catch(() => {});
      return turn;
    },

    reportSuccess(url) {
      hostState(hostOf(url)).throttles = 0;
    },

    // Returns the delay applied. Throws CircuitOpenError once the host has
    // throttled us too many times in a row.
    reportThrottle(url, retryAfterMs = null) {
      const host = hostOf(url);
      const state = hostState(host);
      state.throttles += 1;
      if (state.throttles > maxConsecutiveThrottles) {
        throw new CircuitOpenError(host, state.throttles);
      }
      const exponential = state.intervalMs * 2 ** state.throttles;
      const jitter = 1 + random() * 0.25;
      const delay = Math.min(maxBackoffMs, Math.max(retryAfterMs ?? 0, exponential * jitter));
      state.nextAllowedAt = Math.max(state.nextAllowedAt, now() + delay);
      return delay;
    },

    setMinInterval(url, ms) {
      const state = hostState(hostOf(url));
      state.intervalMs = Math.max(state.intervalMs, ms);
    },

    intervalFor(url) {
      return hostState(hostOf(url)).intervalMs;
    }
  };
}

// Minimal robots.txt reader: the group matching our user agent token, else "*".
// Longest matching rule wins; Allow wins a tie. Supports * and $ in paths.
export function parseRobots(text, userAgent = "") {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;

  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const field = match[1].toLowerCase();
    const value = match[2].trim();

    // Sitemap lines belong to no group.
    if (field === "sitemap") {
      if (value !== "") {
        sitemaps.push(value);
      }
      continue;
    }

    if (field === "user-agent") {
      if (!lastWasAgent) {
        current = { agents: [], rules: [], crawlDelayMs: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current == null) {
      continue;
    }
    if (field === "allow" || field === "disallow") {
      if (value !== "") {
        current.rules.push({ allow: field === "allow", path: value });
      }
    } else if (field === "crawl-delay") {
      const seconds = Number.parseFloat(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        current.crawlDelayMs = Math.round(seconds * 1000);
      }
    }
  }

  const token = userAgent.toLowerCase().split("/")[0];
  const group = groups.find((g) => token && g.agents.some((a) => a !== "*" && token.includes(a)))
    ?? groups.find((g) => g.agents.includes("*"))
    ?? { rules: [], crawlDelayMs: null };

  const compiled = group.rules.map((rule) => {
    const anchored = rule.path.endsWith("$");
    const body = (anchored ? rule.path.slice(0, -1) : rule.path)
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return { ...rule, length: rule.path.length, regex: new RegExp(`^${body}${anchored ? "$" : ""}`) };
  });

  return {
    crawlDelayMs: group.crawlDelayMs,
    sitemaps,
    isAllowed(url) {
      const parsed = new URL(url);
      const path = `${parsed.pathname}${parsed.search}`;
      let best = null;
      for (const rule of compiled) {
        if (rule.regex.test(path) && (best == null || rule.length > best.length || (rule.length === best.length && rule.allow))) {
          best = rule;
        }
      }
      return best == null || best.allow;
    }
  };
}

// Crawler politeness settings from the environment, as executeScanJob dependencies.
export function politenessFromEnv(env = process.env) {
  const int = (name, fallback) => {
    const value = Number.parseInt(env[name] ?? "", 10);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return {
    hostGate: createHostGate({
      minIntervalMs: int("WORKER_MIN_REQUEST_INTERVAL_MS", 1000),
      maxBackoffMs: int("WORKER_MAX_BACKOFF_MS", 120000),
      maxConsecutiveThrottles: int("WORKER_MAX_CONSECUTIVE_THROTTLES", 4)
    }),
    respectRobots: (env.WORKER_RESPECT_ROBOTS ?? "true") !== "false"
  };
}
