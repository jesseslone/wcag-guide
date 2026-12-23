// One browser session per scan worker. Each page is loaded once; the same load
// supplies the HTML for crawling and the DOM that axe-core scans. In attended
// mode the window is visible, and a blocked page waits for the person at the
// keyboard to clear it instead of failing.

import { packetChecks, takeReviewPackets } from "./review-packets.js";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

import { axeRunFor, mapAxeResultsToRawFindings } from "./playwright-axe-adapter.js";
import { HttpStatusError, StopScanError, THROTTLE_STATUSES, ThrottledError, parseRetryAfter } from "./politeness.js";

const BLOCK_STATUSES = new Set([403, ...THROTTLE_STATUSES]);
const CHALLENGE_TITLE = /just a moment|attention required|access denied|verify you are (a )?human|security check|are you a robot|request rejected/i;

export const defaultProfileDir = path.join(os.homedir(), ".wcag-guide", "browser-profile");

function parseViewport(viewport = "1440x900") {
  const match = /^(\d+)x(\d+)$/.exec(viewport);
  return match
    ? { width: Number.parseInt(match[1], 10), height: Number.parseInt(match[2], 10) }
    : { width: 1440, height: 900 };
}

function notifyDesktop(message) {
  if (process.platform === "darwin") {
    execFile("osascript", ["-e", `display notification ${JSON.stringify(message)} with title "WCAG-Guide scan paused"`], () => {});
  }
}

async function looksLikeChallenge(page) {
  const title = await page.title().catch(() => "");
  if (CHALLENGE_TITLE.test(title)) {
    return true;
  }
  // A visible reCAPTCHA/Turnstile/hCaptcha challenge frame, not just a script include.
  return page.locator(
    "iframe[src*='recaptcha/api2/bframe'], iframe[src*='challenges.cloudflare.com'], iframe[src*='hcaptcha.com/captcha']"
  ).first().isVisible().catch(() => false);
}

const IDLE_PAGE = `<!doctype html><html lang="en"><head><title>WCAG-Guide scanner</title>
<style>body{font:20px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;height:100vh;background:#f6f3ec;color:#1d2a28}</style>
</head><body><main><h1>No scan is running</h1><p>This window is the scanner's browser. Start a scan from the dashboard to watch it here.</p></main></body></html>`;

// A headless browser reads as a bot to a site's protection, so it is kept to
// sites on this machine or this network: dev servers, the demo site, CI.
export function headlessMayScan(url) {
  let host;
  try { host = new URL(url).hostname.replace(/^\[|\]$/g, ""); } catch { return false; }
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "host.docker.internal") return true;
  if (!host.includes(".") && !host.includes(":")) return true;
  if (/\.(test|local|internal)$/.test(host)) return true;
  const ip = host.split(".").map(Number);
  if (ip.length === 4 && ip.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return ip[0] === 127 || ip[0] === 10 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31);
  }
  return false;
}

export function createBrowserSession({
  headed = true,
  attended = headed,
  profileDir = defaultProfileDir,
  viewport,
  navigationTimeoutMs = 30000,
  attendTimeoutMs = 10 * 60 * 1000,
  onAttention = async () => {},
  log = (line) => process.stderr.write(`${line}\n`),
  loadModules = async () => {
    const [{ chromium }, axeModule] = await Promise.all([import("playwright"), import("@axe-core/playwright")]);
    return { chromium, AxeBuilder: axeModule.default ?? axeModule.AxeBuilder ?? axeModule };
  }
} = {}) {
  let sessionPromise = null;

  function session() {
    sessionPromise ??= (async () => {
      const modules = await loadModules();
      const size = parseViewport(viewport);
      const context = await modules.chromium.launchPersistentContext(profileDir, {
        headless: !headed,
        viewport: size,
        // The window fills the virtual display from its corner; the profile
        // outlives each container, so Chromium thinks it crashed every time.
        args: ["--hide-crash-restore-bubble", "--window-position=0,0", `--window-size=${size.width},${size.height + 140}`]
      });
      const page = context.pages()[0] ?? await context.newPage();
      return { ...modules, page, context, close: () => context.close() };
    })();
    return sessionPromise;
  }

  async function replacePage() {
    const current = await session();
    const old = current.page;
    current.page = await current.context.newPage();
    await Promise.race([old.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
  }

  // Waits for the person to clear a block in the window: a main-frame load
  // that succeeds and no longer shows a challenge.
  async function waitForPerson(page, url, reason) {
    const message = `Scan paused at ${url} (${reason}). Clear it in the browser window; the scan resumes on its own.`;
    log(message);
    notifyDesktop(message);
    await onAttention(`Paused at ${url} (${reason}). Open the live browser and clear it; the scan resumes on its own.`);
    const deadline = Date.now() + attendTimeoutMs;
    while (Date.now() < deadline) {
      const response = await page.waitForResponse(
        (r) => r.request().isNavigationRequest() && r.frame() === page.mainFrame(),
        { timeout: Math.max(1000, deadline - Date.now()) }
      ).catch(() => null);
      if (response == null) {
        break;
      }
      await page.waitForLoadState("load").catch(() => {});
      if (response.status() < 400 && !(await looksLikeChallenge(page))) {
        log(`Resumed at ${page.url()}`);
        await onAttention(null);
        return response;
      }
    }
    await onAttention(null);
    throw new StopScanError(
      `Nobody cleared the block at ${url} within ${Math.round(attendTimeoutMs / 60000)} minutes, so the scan stopped. Pages checked before then are kept.`
    );
  }

  async function navigate(page, url) {
    const response = await page.goto(url, { waitUntil: "load", timeout: navigationTimeoutMs });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    return response;
  }

  // Where the last fetch landed. The scan must run on that page, not on
  // wherever a person watching the window has since clicked to.
  let loadedUrl = null;

  // Stylesheets that failed while the current page loaded.
  const failedStylesheets = new Set();
  let watching = null;
  function watchStylesheets(page) {
    if (watching === page) {
      return;
    }
    watching = page;
    const isSheet = (request) => request.resourceType() === "stylesheet";
    page.on("requestfailed", (request) => {
      if (isSheet(request)) failedStylesheets.add(request.url());
    });
    page.on("response", (response) => {
      if (response.status() >= 400 && isSheet(response.request())) failedStylesheets.add(response.url());
    });
  }

  async function fetchPage(url) {
    if (!headed && !headlessMayScan(url)) {
      throw new StopScanError("A headless browser only scans local and dev sites; bot protection can flag it. Run the worker headed (WORKER_MODE=attended) to scan public sites.");
    }
    const { page } = await session();
    watchStylesheets(page);
    failedStylesheets.clear();
    let response = await navigate(page, url);
    let status = response?.status() ?? 200;
    const challenged = status < 400 && await looksLikeChallenge(page);

    if (BLOCK_STATUSES.has(status) || challenged) {
      if (!attended) {
        if (THROTTLE_STATUSES.has(status)) {
          throw new ThrottledError(url, status, parseRetryAfter(await response.headerValue("retry-after")));
        }
        throw new HttpStatusError(url, challenged ? 403 : status);
      }
      response = await waitForPerson(page, url, challenged ? "challenge page" : `HTTP ${status}`);
      status = response.status();
    } else if (status >= 400) {
      throw new HttpStatusError(url, status);
    }

    const contentType = response?.headers()["content-type"] ?? "text/html";
    const html = /html/i.test(contentType) ? await page.content() : await response.text();
    loadedUrl = page.url();
    // Without its CSS a page scans with the browser's default colours, so
    // its contrast results are wrong: say which stylesheets failed.
    const missingStyles = [...failedStylesheets];
    return { status, contentType, html, finalUrl: loadedUrl, ...(missingStyles.length > 0 ? { missingStyles } : {}) };
  }

  const scanner = {
    // The page is already loaded by fetchPage; scanning makes no request.
    sharesFetchSession: true,

    async scanPage({ job }) {
      const { page, AxeBuilder } = await session();
      if (loadedUrl && page.url() !== loadedUrl) {
        log(`The window moved to ${page.url()}; reloading ${loadedUrl} before scanning it.`);
        await navigate(page, loadedUrl);
      }
      const run = axeRunFor(job?.compliance_profile);
      const analyze = async () => {
        let builder = new AxeBuilder({ page });
        if (run.tags) {
          builder = builder.withTags(run.tags);
        }
        return mapAxeResultsToRawFindings(await builder.analyze(), { requiredTags: run.requiredTags });
      };
      const light = await analyze();
      const wanted = job?.scan_options?.dark_mode;
      if (wanted === false) {
        return light;
      }
      // Again in the dark colour scheme. Sites that follow the device's
      // setting change here; a site with only its own toggle does not.
      // Left unset, the scan only does this when the page looks different
      // in dark. What fails in both is the same problem, so only new ones are kept.
      const look = () => page.evaluate(() => [document.documentElement, document.body, ...document.querySelectorAll("body *")]
        .slice(0, 300)
        .map((el) => { const s = getComputedStyle(el); return `${s.color}|${s.backgroundColor}`; })
        .join(";"));
      const before = wanted === true ? "" : await look();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForTimeout(300);
      let dark = [];
      try {
        if (wanted === true || (await look()) !== before) {
          dark = await analyze();
        }
      } finally {
        await page.emulateMedia({ colorScheme: "light" });
      }
      const key = (item) => `${item.result_type ?? ""}|${item.rule_id}|${item.selector}`;
      const seen = new Set(light.map(key));
      return [
        ...light,
        ...dark.filter((item) => !seen.has(key(item))).map((item) => ({
          ...item,
          summary: `In dark mode: ${item.summary}`,
          failure_summary: `In dark mode: ${item.failure_summary}`
        }))
      ];
    },

    // Which colour scheme the page is being shown in.
    async colorScheme() {
      const { page } = await session();
      return page.evaluate(() => (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
    },

    // A small picture of one flagged element and a margin around it, for a
    // person or an agent to compare before and after a fix.
    async capture({ selector, colorScheme = null }) {
      const { page } = await session();
      if (colorScheme) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(300);
        try {
          return await this.capture({ selector });
        } finally {
          await page.emulateMedia({ colorScheme: "light" });
        }
      }
      const element = selector ? page.locator(selector).first() : null;
      if (element == null || (await element.count().catch(() => 0)) === 0) {
        return { found: false };
      }
      await element.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
      const box = await element.boundingBox({ timeout: 2000 }).catch(() => null);
      if (box == null || box.width === 0 || box.height === 0) {
        return { found: false };
      }
      // At least 360 by 140, centred on the element, so what sits around it
      // is in the picture too: a change of size or position shows against it.
      const clipWidth = Math.max(box.width + 120, 480);
      const clipHeight = Math.min(Math.max(box.height + 120, 200), 900);
      const clip = {
        x: Math.max(0, box.x + box.width / 2 - clipWidth / 2),
        y: Math.max(0, box.y + box.height / 2 - clipHeight / 2),
        width: clipWidth,
        height: clipHeight
      };
      const scale = Math.min(1, 600 / clip.width);
      // A box around the element, so a person can tell which one failed.
      await page.evaluate((rect) => {
        const mark = document.createElement("div");
        mark.setAttribute("data-wg-mark", "");
        Object.assign(mark.style, {
          position: "absolute", left: `${rect.x + window.scrollX - 4}px`, top: `${rect.y + window.scrollY - 4}px`,
          width: `${rect.width + 8}px`, height: `${rect.height + 8}px`, border: "3px solid #d6007e",
          borderRadius: "3px", boxSizing: "border-box", pointerEvents: "none", zIndex: "2147483647"
        });
        document.body.appendChild(mark);
      }, box).catch(() => {});
      const image = await page.screenshot({ type: "jpeg", quality: 60, clip, scale: "css" })
        .finally(() => page.evaluate(() => document.querySelectorAll("[data-wg-mark]").forEach((node) => node.remove())).catch(() => {}));
      const width = Math.round(clip.width);
      if (scale >= 1) {
        return { found: true, image, width, height: Math.round(clip.height) };
      }
      // Wide elements are shrunk in the browser so the file stays small.
      const small = await page.evaluate(async ({ b64, scale }) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        return { data: canvas.toDataURL("image/jpeg", 0.6).split(",")[1], w: canvas.width, h: canvas.height };
      }, { b64: image.toString("base64"), scale });
      return { found: true, image: Buffer.from(small.data, "base64"), width: small.w, height: small.h };
    },

    // What axe does not try: press Tab through the page. Flags an element
    // that looks clickable but that Tab never reaches (a <div> with a click
    // handler), and a focused element that looks no different from when it
    // is not focused. Both are guesses for a person or an agent to confirm,
    // so they come back as review items, not findings. Run it last: tabbing
    // can open menus.
    async keyboardCheck({ maxTabs = 150, perRule = 20 } = {}) {
      const { page } = await session();
      await page.evaluate(() => {
        // A short selector that finds this one element: an id, a class, or
        // a path of nth-of-type steps from the nearest one that has either.
        window.__wgSelector = (el) => {
          const unique = (selector) => { try { return document.querySelectorAll(selector).length === 1; } catch { return false; } };
          const step = (node) => {
            const tag = node.tagName.toLowerCase();
            if (node.id && unique(`#${CSS.escape(node.id)}`)) return { selector: `#${CSS.escape(node.id)}`, done: true };
            const cls = [...node.classList][0];
            if (cls && unique(`${tag}.${CSS.escape(cls)}`)) return { selector: `${tag}.${CSS.escape(cls)}`, done: true };
            const index = [...(node.parentElement?.children ?? [])].filter((child) => child.tagName === node.tagName).indexOf(node) + 1;
            return { selector: `${tag}:nth-of-type(${index})`, done: false };
          };
          const parts = [];
          for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
            const { selector, done } = step(node);
            parts.unshift(selector);
            if (done || unique(parts.join(" > "))) break;
          }
          return parts.join(" > ");
        };
      }).catch(() => {});
      const unreachable = await page.evaluate(() => {
        const focusable = "a[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable='true']";
        const pointer = (el) => el instanceof Element && getComputedStyle(el).cursor === "pointer";
        const out = [];
        for (const el of document.body.querySelectorAll("*")) {
          if (!pointer(el) || pointer(el.parentElement) || el.closest(focusable) || el.closest("label")) continue;
          if (el.closest("[disabled],[inert],[aria-hidden='true']")) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          out.push(window.__wgSelector(el));
        }
        return out;
      }).catch(() => []);
      const look = () => page.evaluate(() => {
        const el = document.activeElement;
        if (el == null || el === document.body || el === document.documentElement) return null;
        const keys = ["outlineStyle", "outlineWidth", "outlineColor", "boxShadow", "backgroundColor", "color", "borderTopColor", "borderBottomColor", "textDecorationLine"];
        const read = () => { const style = getComputedStyle(el); return keys.map((key) => style[key]).join("|"); };
        const focused = read();
        el.blur();
        const blurred = read();
        el.focus();
        return { selector: window.__wgSelector(el), html: el.outerHTML.slice(0, 300), same: focused === blurred };
      }).catch(() => null);
      const hidden = [];
      const seen = new Set();
      await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); }).catch(() => {});
      for (let n = 0; n < maxTabs; n += 1) {
        await page.keyboard.press("Tab");
        const now = await look();
        if (now == null) { if (n > 0) break; continue; }
        if (seen.has(now.selector)) break;
        seen.add(now.selector);
        if (now.same) hidden.push(now);
      }
      const snippets = await page.evaluate((selectors) => selectors.map((selector) => document.querySelector(selector)?.outerHTML.slice(0, 300) ?? ""), unreachable).catch(() => []);
      return [
        ...unreachable.slice(0, perRule).map((selector, index) => ({
          rule_id: "keyboard-unreachable", severity: "serious", result_type: "keyboard", selector, snippet: snippets[index] ?? "",
          failure_summary: "This looks clickable (the pointer changes over it), but Tab never reaches it. If it does something when clicked, make it a <button> or a link.",
          rule_help: "Everything that works with a mouse works with the keyboard",
          rule_tags: ["wcag2a", "wcag211", "cat.keyboard"]
        })),
        ...hidden.slice(0, perRule).map((item) => ({
          rule_id: "focus-not-visible", severity: "serious", result_type: "keyboard", selector: item.selector, snippet: item.html,
          failure_summary: "Tab reaches this, but it looks the same focused as not: no outline, shadow or colour change.",
          rule_help: "Keyboard focus is visible",
          rule_tags: ["wcag2aa", "wcag247", "cat.keyboard"]
        }))
      ];
    },

    // Pictures and facts for the manual checks. Run it last of all.
    async reviewPackets({ timeLimitMs = 60000, graceMs = 15000, ...options } = {}) {
      const { page } = await session();
      let timer;
      const hung = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("The page stopped responding while it was being photographed.")), timeLimitMs + graceMs);
      });
      const taking = takeReviewPackets(page, { timeLimitMs, ...options });
      taking.catch(() => {});
      try {
        return await Promise.race([taking, hung]);
      } catch (error) {
        // A hung or crashed page, or one stuck at phone width, would spoil
        // the pages after it: carry on in a new one.
        try {
          await replacePage();
        } catch (failure) {
          throw new StopScanError(`The browser page could not be replaced after it failed: ${failure.message}`);
        }
        return packetChecks.map((checkId) => ({ check_id: checkId, facts: {}, images: [], not_captured: error.message.split("\n")[0].slice(0, 300) }));
      } finally {
        clearTimeout(timer);
      }
    },

    async pageWidth() {
      const { page } = await session();
      return page.evaluate(() => window.innerWidth);
    },

    // The text a person sees on the loaded page, for spotting a fix that
    // made text disappear.
    async visibleText() {
      const { page } = await session();
      return page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
    },

    async close() {
      if (sessionPromise != null) {
        const { close } = await sessionPromise;
        sessionPromise = null;
        await close();
      }
    }
  };

  // Between scans the live view shows this instead of the last page scanned.
  async function idle() {
    if (sessionPromise == null) {
      return;
    }
    const { page } = await sessionPromise;
    await page.goto("about:blank").catch(() => {});
    await page.setContent(IDLE_PAGE).catch(() => {});
  }

  // The browser that actually scanned, for the run's scanner context.
  async function describe() {
    if (sessionPromise == null) {
      return {};
    }
    const { page } = await sessionPromise;
    const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => null);
    if (!userAgent) {
      return {};
    }
    return {
      browser: "chromium",
      browser_version: /(?:Chrome|Chromium)\/([\d.]+)/.exec(userAgent)?.[1] ?? null,
      user_agent: userAgent
    };
  }

  return { fetchPage, scanner, idle, describe, close: () => scanner.close() };
}
