import test from "node:test";
import assert from "node:assert/strict";

import { diffRun } from "../src/worker/run-diff.js";

const previous = [
  { fingerprint: "a", url: "https://site.test/one" },
  { fingerprint: "b", url: "https://site.test/two" },
  { fingerprint: "c", url: "https://site.test/one" },
  { fingerprint: "c", url: "https://site.test/three" }
];

test("a finding is resolved only when every page it was on was checked and it is gone", () => {
  const diff = diffRun({
    previous,
    current: [],
    pagesChecked: new Set(["https://site.test/one"]),
    runFailed: false
  });
  // a: its only page was checked and it is gone. b: /two never checked.
  // c: also on /three, which was not checked.
  assert.deepEqual(diff.resolved, ["a"]);
});

test("a failed run resolves nothing, even on pages it reached", () => {
  const diff = diffRun({
    previous,
    current: [],
    pagesChecked: new Set(["https://site.test/one", "https://site.test/two", "https://site.test/three"]),
    runFailed: true
  });
  assert.deepEqual(diff.resolved, []);
});

test("a run that checked no pages resolves nothing", () => {
  const diff = diffRun({ previous, current: [], pagesChecked: new Set(), runFailed: false });
  assert.deepEqual(diff.resolved, []);
});

test("findings seen now are new or persistent against the previous findings", () => {
  const diff = diffRun({
    previous,
    current: ["a", "z"],
    pagesChecked: new Set(["https://site.test/one", "https://site.test/two", "https://site.test/three"]),
    runFailed: false
  });
  assert.deepEqual(diff.persistent, ["a"]);
  assert.deepEqual(diff.new, ["z"]);
  assert.deepEqual(diff.resolved.sort(), ["b", "c"]);
});
