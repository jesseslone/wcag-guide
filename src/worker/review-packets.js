// Pictures and facts for the manual checks, taken by the scan so that no
// agent has to drive a browser through hundreds of steps to get them. Each
// packet is one check on one page, with a fixed limit on its size, and says
// how much of the page it covers. Run it after everything else on the page:
// it presses Tab and changes the window's size.
//
// It never presses Enter or Space or follows a link, and it stops any request
// that would send something, such as a field that saves when focus leaves it.
import { readAsScreenReader } from "./screen-reader.js";

const MAX_STOPS = 28;
const STOPS_PER_SHEET = 7;
// Tab presses spent inside one frame, which the page cannot see into.
const MAX_IN_FRAME = 40;
const MAX_IMAGES = 12;
const REFLOW_WIDTH = 320;
const REFLOW_SLICE = 1100;
const REFLOW_SLICES = 3;
const READ_SLICE = 1400;
const READ_SLICES = 3;

export const packetChecks = Object.freeze(["focus", "reflow", "alt-text", "screen-reader"]);

export class ViewportError extends Error {}

class PageMoved extends Error {
  constructor() { super("The page moved to another address while it was being photographed."); }
}
class OutOfTime extends Error {
  constructor() { super("The page ran out of time before this was photographed."); }
}

// The part of the window around a box, never outside it.
function clipAround(box, view, { pad = 20, minWidth = 220, maxWidth = 440, maxHeight = 150 } = {}) {
  const width = Math.min(Math.max(box.width + pad * 2, minWidth), maxWidth, view.width);
  const height = Math.min(Math.max(box.height + pad * 2, 60), maxHeight, view.height);
  // A box larger than the picture is shown from its top left corner.
  const left = box.width + pad * 2 > width ? box.x - pad : box.x + box.width / 2 - width / 2;
  const top = box.height + pad * 2 > height ? box.y - pad : box.y + box.height / 2 - height / 2;
  return {
    x: Math.max(0, Math.min(left, view.width - width)),
    y: Math.max(0, Math.min(top, view.height - height)),
    width,
    height
  };
}

// All of a box that the window shows.
function inWindow(box, view) {
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  return { x, y, width: Math.max(1, Math.min(box.x + box.width, view.width) - x), height: Math.max(1, Math.min(box.y + box.height, view.height) - y) };
}

const onScreen = (box, view) => box.width > 0 && box.height > 0 && box.x < view.width && box.y < view.height && box.x + box.width > 0 && box.y + box.height > 0;

// Lays small pictures out on numbered rows, at their own size: shrinking one
// can lose a thin focus outline. With fit, large ones shrink to be seen whole.
async function sheet(context, rows, headings, { fit = false } = {}) {
  const page = await context.newPage();
  try {
    const picture = (shot) => (shot ? `<img src="data:image/png;base64,${shot.toString("base64")}">` : "<i>nothing to see</i>");
    await page.setContent(`<style>
      body{margin:0;font:16px sans-serif;background:#fff;color:#000}
      table{border-collapse:collapse}td,th{border:1px solid #999;padding:8px;text-align:left;vertical-align:middle}img{display:block}.fit img{max-width:460px;max-height:300px}
      </style><table${fit ? ' class="fit"' : ""}><tr>${headings.map((heading) => `<th>${heading}</th>`).join("")}</tr>
      ${rows.map((row) => `<tr><th>${row.number}</th>${row.shots.map((shot) => `<td>${picture(shot)}</td>`).join("")}</tr>`).join("")}</table>`);
    return await page.locator("table").screenshot({ type: "jpeg", quality: 85, timeout: 5000 });
  } finally {
    await page.close().catch(() => {});
  }
}

async function focusPacket(page, step) {
  const view = page.viewportSize();
  await page.evaluate(() => {
    // A page that glides to the focused element is photographed on the way.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("*,html{scroll-behavior:auto!important}");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    document.activeElement?.blur?.();
    window.scrollTo(0, 0);
    // Tab carries on from where focus last was, even after blur. The keyboard
    // check has been through the page, so start again from the top.
    const top = document.createElement("span");
    top.tabIndex = -1;
    document.body.prepend(top);
    top.focus({ preventScroll: true });
    top.remove();
    window.__wgSeen = new Map();
    // The element itself, inside any web components.
    window.__wgFocused = () => {
      let el = document.activeElement;
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      return el == null || el === document.body || el === document.documentElement ? null : el;
    };
  });
  const stops = [];
  const rows = [];
  let more = false;
  let inFrame = 0;
  for (;;) {
    step();
    await page.keyboard.press("Tab");
    await page.waitForTimeout(120);
    step();
    const now = await page.evaluate(() => {
      const el = window.__wgFocused();
      if (el == null) return null;
      const again = window.__wgSeen.get(el) ?? null;
      if (again == null) window.__wgSeen.set(el, window.__wgSeen.size + 1);
      const rect = el.getBoundingClientRect();
      const label = el.labels?.[0]?.innerText;
      const name = el.getAttribute("aria-label") || label || el.innerText || el.getAttribute("title") || el.querySelector?.("img")?.alt || el.getAttribute("placeholder") || "";
      return {
        again,
        element: el.tagName.toLowerCase(),
        name: name.trim().replace(/\s+/g, " ").slice(0, 80),
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      };
    });
    if (now == null) break;
    if (now.again === stops.length) {
      // Still on the same element: Tab is moving inside a frame.
      inFrame += 1;
      if (inFrame < MAX_IN_FRAME) continue;
      more = true;
      break;
    }
    if (now.again != null) break;
    if (stops.length === MAX_STOPS) { more = true; break; }
    inFrame = 0;
    const visible = onScreen(now.box, view);
    let shots = [null, null];
    if (visible) {
      const clip = clipAround(now.box, view);
      const shoot = () => page.screenshot({ type: "png", clip, scale: "css", timeout: 5000 });
      const focused = await shoot();
      await page.evaluate(() => { window.__wgActive = window.__wgFocused(); window.__wgActive.blur(); });
      await page.waitForTimeout(120);
      const plain = await shoot();
      await page.evaluate(() => window.__wgActive.focus({ preventScroll: true }));
      shots = [plain, focused];
    }
    const number = stops.length + 1;
    stops.push({ number, element: now.element, name: now.name, picture: visible ? "shown" : now.box.width === 0 || now.box.height === 0 ? "none: it has no size on the page" : "none: it is outside the window", position: { x: Math.round(now.box.x), y: Math.round(now.box.y) } });
    rows.push({ number, shots });
  }
  const images = [];
  for (let start = 0; start < rows.length; start += STOPS_PER_SHEET) {
    images.push(await sheet(page.context(), rows.slice(start, start + STOPS_PER_SHEET), ["Tab press", "Not focused", "Focused"]));
  }
  return { facts: { stops, more_stops_not_shown: more }, images, ...(rows.length === 0 ? { not_captured: "Tab reached nothing on this page." } : {}) };
}

async function reflowPacket(page, step) {
  const size = page.viewportSize();
  try {
    step();
    // The page gets all 320 pixels, as on a phone: a desktop scrollbar would
    // take 15 of them.
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync("html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}");
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    await page.setViewportSize({ width: REFLOW_WIDTH, height: 800 });
    // Nothing focused, so a skip link is back out of sight.
    await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
    await page.waitForTimeout(400);
    step();
    const facts = await page.evaluate(() => {
      const root = document.documentElement;
      const wide = [];
      for (const el of document.body.querySelectorAll("*")) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0 || rect.right <= root.clientWidth + 1 || rect.left >= root.clientWidth) continue;
        // Data tables, maps, video and code may scroll sideways (1.4.10).
        if (el.closest("table,iframe,video,canvas,pre,svg")) continue;
        let inScroller = false;
        for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
          if (getComputedStyle(up).overflowX !== "visible") { inScroller = true; break; }
        }
        if (inScroller || wide.some((item) => item.el.contains(el))) continue;
        wide.push({ el, element: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : el.classList[0] ? `.${el.classList[0]}` : ""}`, width: Math.round(rect.width) });
      }
      return {
        viewport_width: root.clientWidth,
        content_width: root.scrollWidth,
        scrolls_sideways: root.scrollWidth > root.clientWidth + 1,
        page_height: root.scrollHeight,
        wider_than_screen: wide.slice(0, 10).map(({ element, width }) => ({ element, width }))
      };
    });
    const images = [];
    const shown = Math.min(facts.page_height, REFLOW_SLICE * REFLOW_SLICES);
    for (let y = 0; y < shown; y += REFLOW_SLICE) {
      step();
      images.push(await page.screenshot({
        type: "jpeg", quality: 75, fullPage: true, scale: "css", timeout: 8000,
        clip: { x: 0, y, width: REFLOW_WIDTH, height: Math.min(REFLOW_SLICE, shown - y) }
      }));
    }
    return { facts: { ...facts, height_shown: shown }, images };
  } finally {
    // Every later page would be scanned at phone width.
    await page.setViewportSize(size).catch((error) => {
      throw new ViewportError(`The browser window could not be put back to its size: ${error.message}`);
    });
  }
}

async function altPacket(page, step) {
  const view = page.viewportSize();
  step();
  const found = await page.evaluateHandle(() => {
    const seen = new Set();
    return [...document.querySelectorAll("img,[role='img'],input[type='image']")].filter((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest("[aria-hidden='true']")) return false;
      // The same picture with the same text is one question.
      const key = `${el.currentSrc || el.outerHTML.slice(0, 300)}|${el.getAttribute("alt")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
  const total = await found.evaluate((list) => list.length);
  const images = [];
  const rows = [];
  for (let n = 0; n < total && images.length < MAX_IMAGES; n += 1) {
    step();
    const element = (await found.evaluateHandle((list, index) => list[index], n)).asElement();
    // In the middle, clear of a header that stays at the top.
    await element.evaluate((el) => el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }));
    await page.waitForTimeout(80);
    const box = await element.boundingBox().catch(() => null);
    const facts = await element.evaluate((el) => ({
      alt: el.getAttribute("alt"),
      aria_label: el.getAttribute("aria-label"),
      role: el.getAttribute("role"),
      inside_link: el.closest("a,button") != null,
      link_text: (el.closest("a,button")?.innerText ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
      caption: (el.closest("figure")?.querySelector("figcaption")?.innerText ?? "").trim().slice(0, 200)
    }));
    const visible = box != null && onScreen(box, view);
    const shot = visible
      ? await page.screenshot({ type: "png", clip: inWindow(box, view), scale: "css", timeout: 5000 })
      : null;
    const number = images.length + 1;
    images.push({ number, ...facts, alt: facts.alt == null ? null : facts.alt.slice(0, 300) });
    rows.push({ number, shots: [shot] });
  }
  await found.dispose();
  const sheets = [];
  for (let start = 0; start < rows.length; start += 4) {
    sheets.push(await sheet(page.context(), rows.slice(start, start + 4), ["Image", "Picture"], { fit: true }));
  }
  return { facts: { images_on_page: total, images_shown: images.length, images }, images: sheets, ...(total === 0 ? { not_captured: "The page shows no images." } : {}) };
}

// What a screen reader would say, in order, beside the page it says it about.
async function screenReaderPacket(page, step) {
  const view = page.viewportSize();
  step();
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo({ top: 0, left: 0, behavior: "instant" }); });
  await page.waitForTimeout(120);
  const facts = await readAsScreenReader(page, { pictureHeight: READ_SLICE, pictures: READ_SLICES });
  if (facts.read.length === 0) {
    return { facts, images: [], not_captured: "The screen reader check found nothing to read on this page." };
  }
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const shown = Math.min(height, READ_SLICE * READ_SLICES);
  const images = [];
  for (let y = 0; y < shown; y += READ_SLICE) {
    step();
    images.push(await page.screenshot({
      type: "jpeg", quality: 70, fullPage: true, scale: "css", timeout: 8000,
      clip: { x: 0, y, width: view.width, height: Math.min(READ_SLICE, shown - y) }
    }));
  }
  return { facts: { ...facts, page_height: height, height_shown: shown }, images };
}

// Text cut through the middle of an emoji, or holding a null, cannot be
// stored as JSON, and would take the scan's results down with it.
export function storable(value) {
  if (typeof value === "string") return value.toWellFormed().replaceAll("\u0000", "");
  if (Array.isArray(value)) return value.map(storable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable(item)]));
  return value;
}

const takers = { focus: focusPacket, reflow: reflowPacket, "alt-text": altPacket, "screen-reader": screenReaderPacket };

export async function takeReviewPackets(page, { timeLimitMs = 60000, now = Date.now } = {}) {
  const address = () => page.url().split("#")[0];
  const start = address();
  const deadline = now() + timeLimitMs;
  const step = () => {
    if (address() !== start) throw new PageMoved();
    if (now() >= deadline) throw new OutOfTime();
  };
  const block = (route) => (["GET", "HEAD", "OPTIONS"].includes(route.request().method()) ? route.fallback() : route.abort("aborted"));
  await page.route("**/*", block);
  const packets = [];
  for (const checkId of packetChecks) {
    let packet;
    try {
      step();
      packet = await takers[checkId](page, step);
      step();
    } catch (error) {
      if (error instanceof ViewportError) {
        throw error;
      }
      // A page that navigated breaks whatever was running on it.
      const cause = error instanceof OutOfTime || address() === start ? error : new PageMoved();
      packet = { facts: {}, images: [], not_captured: cause.message.split("\n")[0].slice(0, 300) };
    }
    packets.push({ check_id: checkId, facts: storable(packet.facts), images: packet.images, not_captured: packet.not_captured ?? null });
  }
  await page.unroute("**/*", block);
  // A page that left partway may have been photographed on its way out.
  return address() === start
    ? packets
    : packets.map((packet) => ({ ...packet, facts: {}, images: [], not_captured: new PageMoved().message }));
}
