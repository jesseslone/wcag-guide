// Visual review of fixes, a few at a time. For each problem a scan no longer
// found, it saves the picture from before and the picture of the same place
// now, asks a reviewer that can see to compare them, and appends the verdict
// to a ledger at once. A second call skips what the ledger already holds, so
// a review can stop anywhere and pick up again. The caller sees counts and
// one line per problem, never the images.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const VERDICTS = ["fixed", "broken", "unclear"];

export function reviewPrompt(pair, hasAfter) {
  return [
    "You are checking an accessibility fix on a web page by eye.",
    `Rule: ${pair.rule_id}. Page: ${pair.page_url}. Element: ${pair.selector}.`,
    "The first image shows the element when the scanner found the problem.",
    hasAfter
      ? "The second image shows the same element after the fix."
      : "After the fix the element is no longer on the page, so there is no second image.",
    "Compare them closely: the element's size, position and colour, and what sits around it. A fix should change only what the rule needed.",
    "broken: the element or its neighbours changed in a way the rule did not need (smaller, moved, cut off, hidden), or something a person needs is gone.",
    "unclear: you cannot tell from the pictures, including when the element was removed and you cannot see whether that was intended.",
    "fixed: only when you can see that the change is what the rule needed and nothing else moved.",
    'Answer with one line of JSON and nothing after it: {"verdict":"fixed"|"broken"|"unclear","reason":"one sentence"}'
  ].join("\n");
}

// The last JSON object in the reviewer's answer that carries a known verdict.
export function parseVerdict(text) {
  const candidates = String(text ?? "").match(/\{[^{}]*\}/g) ?? [];
  for (const candidate of candidates.reverse()) {
    try {
      const value = JSON.parse(candidate);
      if (VERDICTS.includes(value.verdict)) {
        return { verdict: value.verdict, reason: String(value.reason ?? "").slice(0, 300) };
      }
    } catch {
      // Not JSON; keep looking.
    }
  }
  return { verdict: "unclear", reason: "The reviewer's answer had no verdict in it." };
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  return response.json();
}

async function saveImage(api, imageUrl, file) {
  if (!existsSync(file)) {
    const response = await fetch(new URL(imageUrl, api));
    if (!response.ok) {
      throw new Error(`${imageUrl}: HTTP ${response.status}`);
    }
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }
  return file;
}

export async function runVisualReview({ api, runId, outDir, batch = 5, reviewer }) {
  const runDir = path.join(outDir, runId);
  const imageDir = path.join(runDir, "images");
  mkdirSync(imageDir, { recursive: true });
  const ledger = path.join(runDir, "verdicts.jsonl");
  const done = new Map();
  if (existsSync(ledger)) {
    for (const line of readFileSync(ledger, "utf8").split("\n").filter(Boolean)) {
      const entry = JSON.parse(line);
      done.set(entry.key, entry);
    }
  }

  const { pairs } = await getJson(new URL(`/scan-runs/${runId}/evidence`, api));
  const reviewable = pairs.filter((pair) => pair.before?.image_url);
  const todo = reviewable.filter((pair) => !done.has(`${pair.cause_key}@${pair.page_url}`));

  let reviewed = 0;
  for (const pair of todo.slice(0, batch)) {
    const before = await saveImage(api, pair.before.image_url, path.join(imageDir, `${pair.before.id}.jpg`));
    const after = pair.after.image_url
      ? await saveImage(api, pair.after.image_url, path.join(imageDir, `${pair.after.id}.jpg`))
      : null;
    const images = after ? [before, after] : [before];
    const answer = await reviewer({ images, prompt: reviewPrompt(pair, after != null) });
    const entry = {
      key: `${pair.cause_key}@${pair.page_url}`,
      finding_id: pair.finding_id,
      rule_id: pair.rule_id,
      page_url: pair.page_url,
      selector: pair.selector,
      ...parseVerdict(answer),
      before_image: before,
      after_image: after,
      reviewed_at: new Date().toISOString()
    };
    appendFileSync(ledger, `${JSON.stringify(entry)}\n`);
    done.set(entry.key, entry);
    reviewed += 1;
  }

  const entries = [...done.values()];
  const totals = Object.fromEntries(VERDICTS.map((verdict) => [verdict, entries.filter((entry) => entry.verdict === verdict).length]));
  const remaining = reviewable.length - entries.filter((entry) => reviewable.some((pair) => `${pair.cause_key}@${pair.page_url}` === entry.key)).length;
  const attention = entries.filter((entry) => entry.verdict !== "fixed");
  if (reviewable.length === 0) {
    const summary = "Nothing to review: no problem an earlier scan photographed went away in this scan. Pictures are compared only when a scan stops finding a problem a scan before it found.";
    return { reviewed: 0, remaining: 0, totals, ledger, summary };
  }
  const summary = [
    `Reviewed ${reviewed} now; ${totals.fixed} fixed, ${totals.broken} broken, ${totals.unclear} unclear; ${remaining} left.`,
    ...attention.map((entry) => `${entry.verdict}: ${entry.rule_id} on ${entry.page_url} (${entry.selector}): ${entry.reason} [${entry.after_image ?? entry.before_image}]`)
  ].join("\n");
  return { reviewed, remaining, totals, ledger, summary };
}
