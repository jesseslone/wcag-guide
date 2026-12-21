import test from "node:test";
import assert from "node:assert/strict";

import { progressPoints, progressChart } from "../src/shared/progress-chart.js";

const runs = [
  { mode: "full", state: "completed", completed_at: "2026-10-01T18:00:00Z", summary: { findings_total: 120 } },
  { mode: "page", state: "completed", completed_at: "2026-10-05T18:00:00Z", summary: { findings_total: 3 } },
  { mode: "full", state: "failed", completed_at: "2026-10-08T18:00:00Z", summary: { findings_total: 0 } },
  { mode: "full", state: "completed", completed_at: "2026-11-01T18:00:00Z", summary: { findings_total: 90 } },
  { mode: "full", state: "completed", completed_at: "2026-12-01T18:00:00Z", summary: { findings_total: 75 } }
];

test("progress is the problems each completed full scan found, oldest first", () => {
  assert.deepEqual(progressPoints(runs), [
    { at: "2026-10-01T18:00:00Z", open: 120 },
    { at: "2026-11-01T18:00:00Z", open: 90 },
    { at: "2026-12-01T18:00:00Z", open: 75 }
  ]);
});

test("the chart plots each scan, draws the pace needed to reach zero by the deadline, and says it in words", () => {
  const html = progressChart({ points: progressPoints(runs), deadline: "2027-04-26", date: (value) => value.slice(0, 10) });
  assert.match(html, /<svg[^>]*role="img"/);
  assert.equal((html.match(/<circle/g) ?? []).length, 3);
  assert.match(html, /stroke-dasharray/);
  assert.match(html, /Needed pace/);
  assert.match(html, /<title>2026-11-01: 90 problems<\/title>/);
  assert.match(html, /<table[\s\S]*2026-12-01[\s\S]*75[\s\S]*<\/table>/);
  assert.match(html, /aria-label="[^"]*120[^"]*75[^"]*2027-04-26/);
});

test("with fewer than two full scans there is nothing to chart", () => {
  assert.equal(progressChart({ points: progressPoints(runs.slice(0, 1)), deadline: "2027-04-26", date: String }), "");
});
