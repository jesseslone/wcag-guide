import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createServer } from "../src/app/create-server.js";
import { createService } from "../test-support/mcp-fixtures.js";
import { runVisualReview } from "../src/review/visual-review.js";

const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

async function withApp(fn) {
  const { service, repository } = createService();
  // A second problem, fixed in the same run, so batching has something to split.
  repository.evidence.push(
    { id: "77777777-7777-4777-8777-777777777773", findingId: "44444444-4444-4444-8444-444444444442", cause_key: "image-alt|img|h2", rule_id: "image-alt", scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", state: "present", page_url: "https://example.gov/about", selector: "img", image: repository.evidence[0].image },
    { id: "77777777-7777-4777-8777-777777777774", findingId: "44444444-4444-4444-8444-444444444442", cause_key: "image-alt|img|h2", rule_id: "image-alt", scan_run_id: runId, state: "absent", page_url: "https://example.gov/about", selector: "img", image: repository.evidence[0].image }
  );
  const server = createServer({ service });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const outDir = mkdtempSync(path.join(tmpdir(), "wg-review-"));
  try {
    await fn({ api: `http://127.0.0.1:${server.address().port}`, outDir });
  } finally {
    server.close();
    rmSync(outDir, { recursive: true, force: true });
  }
}

test("a review works in batches, saves each verdict as it is made, and picks up where it stopped", async () => {
  await withApp(async ({ api, outDir }) => {
    const seen = [];
    const reviewer = async ({ images, prompt }) => {
      seen.push({ images, prompt });
      for (const image of images) assert.ok(existsSync(image), `${image} was saved for the reviewer`);
      return images.length === 2
        ? '{"verdict":"broken","reason":"The icon is half the size it was."}'
        : 'Looks fine.\n{"verdict":"fixed","reason":"The element is gone and nothing else moved."}';
    };

    const first = await runVisualReview({ api, runId, outDir, batch: 1, reviewer });
    assert.equal(first.reviewed, 1);
    assert.equal(first.remaining, 1);
    const ledger = path.join(outDir, runId, "verdicts.jsonl");
    assert.equal(readFileSync(ledger, "utf8").trim().split("\n").length, 1, "saved before the next one starts");

    const second = await runVisualReview({ api, runId, outDir, batch: 5, reviewer });
    assert.equal(second.reviewed, 1);
    assert.equal(second.remaining, 0);
    assert.equal(seen.length, 2, "nothing reviewed twice");
    assert.match(seen[0].prompt, /color-contrast|image-alt/);

    const lines = readFileSync(ledger, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(lines.map((line) => line.verdict).sort(), ["broken", "fixed"]);
    assert.ok(lines.every((line) => line.finding_id && line.before_image));
    assert.deepEqual(second.totals, { fixed: 1, broken: 1, unclear: 0 });
    assert.match(second.summary, /1 broken/);
  });
});

test("an answer the reviewer cannot be read from is recorded as unclear, not as fixed", async () => {
  await withApp(async ({ api, outDir }) => {
    const result = await runVisualReview({ api, runId, outDir, batch: 5, reviewer: async () => "I think it is probably fine" });
    assert.deepEqual(result.totals, { fixed: 0, broken: 0, unclear: 2 });
  });
});

test("the pi reviewer runs with no tools, so a tool-call gate has nothing to hold", async () => {
  const { reviewerCommand } = await import("../src/cli/review-command.js");
  const [command, args] = reviewerCommand("pi", { images: ["/r/a.jpg", "/r/b.jpg"], prompt: "Compare." });
  assert.equal(command, "pi");
  assert.ok(args.includes("--no-tools"));
  assert.deepEqual(args.slice(-3), ["@/r/a.jpg", "@/r/b.jpg", "Compare."]);
  const [, claudeArgs] = reviewerCommand("claude", { images: ["/r/a.jpg"], prompt: "Compare." });
  assert.equal(claudeArgs[claudeArgs.indexOf("--tools") + 1], "Read", "Claude gets only the read tool, to open the pictures");
});

test("a run with nothing fixed says so instead of printing an empty review", async () => {
  await withApp(async ({ api, outDir }) => {
    const result = await runVisualReview({ api, runId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", outDir, reviewer: async () => assert.fail("nothing to show") });
    assert.equal(result.reviewed, 0);
    assert.match(result.summary, /^Nothing to review: no problem an earlier scan photographed went away in this scan\./);
  });
});
