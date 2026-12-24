// What a screen reader would say on a page, as text, from Guidepup's virtual
// screen reader: a simulation that follows the W3C rules and runs inside the
// page, with no sound and no screen reader installed. Real ones differ.
import { readFileSync } from "node:fs";

const STEPS = 3000;
const TIME_MS = 5000;
// A reviewer is given at most 12,000 characters of facts, and this is most of them.
const READ_CHARS = 9000;

// The library ships for browsers as a module. A page's security policy can
// refuse to import one, so it runs as a plain script and returns its export.
let library;
export function virtualScreenReaderSource() {
  if (library == null) {
    const code = readFileSync(new URL("../../node_modules/@guidepup/virtual-screen-reader/lib/esm/index.browser.js", import.meta.url), "utf8");
    const exported = /export\s*\{([^}]*)\};?/.exec(code);
    const name = /([\w$]+) as virtual\b/.exec(exported?.[1] ?? "")?.[1];
    if (name == null) {
      throw new Error("This version of @guidepup/virtual-screen-reader is packaged in a way WCAG-Guide does not know.");
    }
    library = `${code.replace(exported[0], () => "")}\n;const __wgReader = ${name};`;
  }
  return library;
}

// Runs in the page.
async function readPage(reader, { steps, timeMs, readChars, pictureHeight, pictures }) {
  const tidy = (text) => (text ?? "").trim().replace(/\s+/g, " ");
  const rendered = (el) => el.checkVisibility({ visibilityProperty: true });
  const box = (el) => {
    const own = el.getBoundingClientRect();
    if (own.width > 1 && own.height > 1) return own;
    // A link around a floating picture can have no size of its own.
    if (getComputedStyle(el).overflow !== "visible") return own;
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect();
  };
  const seen = (el) => {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const rect = box(el);
    if (rect.width <= 1 || rect.height <= 1 || rect.right + scrollX <= 0 || rect.bottom + scrollY <= 0) return false;
    // Text kept for screen readers often sits in a clipped box of one pixel.
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      const outer = up.getBoundingClientRect();
      if ((outer.width <= 1 || outer.height <= 1) && getComputedStyle(up).overflow !== "visible") return false;
    }
    return true;
  };
  const block = (el) => {
    let up = el;
    while (up.parentElement && getComputedStyle(up).display.startsWith("inline")) up = up.parentElement;
    return up;
  };
  const place = (y) => {
    const number = Math.floor(Math.max(0, y) / pictureHeight) + 1;
    return number <= pictures ? `picture ${number}` : "below the pictures";
  };

  const filler = /^(end of )?(paragraph|listitem|rowgroup|strong|emphasis|code|generic)(,|$)/;
  const keepsEnd = /^end of (navigation|main|banner|contentinfo|complementary|region|form|search|dialog|alertdialog|group|list|table|article)(,|$)/;
  const named = /^(link|button|heading|tab|menuitem|columnheader|rowheader|cell|caption|option), /;

  const lines = [];
  let last = null;
  let holder = null;
  let finished = false;
  const deadline = performance.now() + timeMs;
  await reader.start({ container: document.body });
  try {
    for (let n = 0; n < steps && performance.now() < deadline; n += 1) {
      await reader.next();
      const phrase = tidy(await reader.lastSpokenPhrase());
      if (phrase === "end of document") { finished = true; break; }
      const node = reader.activeNode;
      const isText = node?.nodeType === Node.TEXT_NODE;
      const el = isText ? node.parentElement : node;
      // The simulation reads a closed <details> as if it were open.
      if (!phrase || !(el instanceof Element) || el === document.body || !rendered(el) || el.localName === "iframe") continue;
      const plain = isText || phrase === tidy(el.textContent);
      if (!plain) {
        if (filler.test(phrase) || (phrase.startsWith("end of ") && !keepsEnd.test(phrase))) { last = null; continue; }
      } else if (holder?.el.contains(node) && holder.phrase.includes(phrase)) {
        // The words of a link or heading, already said with it.
        continue;
      } else if (last != null && last.block === block(el)) {
        last.says += ` ${phrase}`;
        continue;
      }
      if (!plain && named.test(phrase)) holder = { el, phrase };
      const ends = !plain && phrase.startsWith("end of ");
      const rect = box(el);
      const line = { says: phrase, block: plain ? block(el) : null, hidden: !ends && !seen(el), at: place((ends ? rect.bottom - 1 : rect.top) + scrollY) };
      lines.push(line);
      last = plain ? line : null;
    }
  } finally {
    await reader.stop();
  }

  const read = [];
  let used = 0;
  let cut = false;
  for (const line of lines) {
    const text = `${read.length + 1} [${line.at}] ${line.says.slice(0, 400)}${line.says.length > 400 ? "…" : ""}${line.hidden ? " (not visible)" : ""}`;
    used += JSON.stringify(text).length + 1;
    if (used > readChars) { cut = true; break; }
    read.push(text);
  }

  const said = lines.map((line) => line.says).join(" ").toLowerCase();
  const unread = new Set();
  for (const el of document.querySelectorAll("[aria-hidden='true']")) {
    if (el.parentElement?.closest("[aria-hidden='true']") || !seen(el)) continue;
    const text = tidy(el.innerText);
    if (/[\p{L}\p{N}]/u.test(text) && !said.includes(text.toLowerCase())) unread.add(text.slice(0, 100));
  }
  const cannot = new Set();
  for (const el of document.body.querySelectorAll("*")) {
    if (el.shadowRoot && rendered(el)) cannot.add(el.localName.slice(0, 60));
    else if (el.localName === "iframe" && rendered(el)) cannot.add(`iframe: ${tidy(el.title).slice(0, 60) || "no title"}`);
  }
  return {
    read,
    read_to_the_end: finished && !cut,
    shown_but_hidden_from_screen_readers: [...unread].slice(0, 8),
    this_check_cannot_read: [...cannot].slice(0, 8)
  };
}

export function readAsScreenReader(page, { pictureHeight, pictures }) {
  const limits = { steps: STEPS, timeMs: TIME_MS, readChars: READ_CHARS, pictureHeight, pictures };
  return page.evaluate(`(() => {${virtualScreenReaderSource()}\nreturn (${readPage})(__wgReader, ${JSON.stringify(limits)});})()`);
}
