import test from "node:test";
import assert from "node:assert/strict";

import { estimatePace } from "../src/app/compliance-report.js";

function fullRun(completedAt, findingsTotal) {
  return { mode: "full", state: "completed", completed_at: completedAt, summary: { findings_total: findingsTotal } };
}

const now = new Date("2026-12-18T12:00:00Z");
const deadline = "2027-04-26";

test("the pace comes from how far the finding count fell between full scans", () => {
  // 100 to 70 over four weeks: 7.5 a week. 70 left at 7.5 a week is 9.33 weeks
  // past the latest scan on 2026-12-15, so 2027-02-18.
  const pace = estimatePace({
    runs: [fullRun("2026-11-17T10:00:00Z", 100), fullRun("2026-12-15T10:00:00Z", 70), { mode: "page", state: "completed", completed_at: "2026-12-16T10:00:00Z", summary: { findings_total: 1 } }],
    openNow: 70,
    now,
    deadline
  });
  assert.equal(pace.status, "estimated");
  assert.equal(pace.fixed_per_week, 7.5);
  assert.equal(pace.since, "2026-11-17T10:00:00Z");
  assert.equal(pace.finish_by, "2027-02-18");
  assert.equal(pace.on_track, true);
  // 18 weeks and 3 days from 2026-12-18 to 2027-04-26: 70 / 18.43 = 3.8.
  assert.equal(pace.needed_per_week, 3.8);
});

test("a count that is not falling, or scans too close together, gives no date", () => {
  assert.equal(estimatePace({ runs: [fullRun("2026-11-17T10:00:00Z", 60), fullRun("2026-12-15T10:00:00Z", 70)], openNow: 70, now, deadline }).status, "not_falling");
  assert.equal(estimatePace({ runs: [fullRun("2026-12-12T10:00:00Z", 90), fullRun("2026-12-15T10:00:00Z", 70)], openNow: 70, now, deadline }).status, "too_soon");
  assert.equal(estimatePace({ runs: [fullRun("2026-12-15T10:00:00Z", 70)], openNow: 70, now, deadline }).status, "too_soon");
  assert.equal(estimatePace({ runs: [fullRun("2026-12-15T10:00:00Z", 0)], openNow: 0, now, deadline }).status, "done");
});

test("only the last 90 days count, so an old burst of fixes does not flatter the pace", () => {
  const pace = estimatePace({
    runs: [fullRun("2026-06-01T10:00:00Z", 500), fullRun("2026-11-17T10:00:00Z", 100), fullRun("2026-12-15T10:00:00Z", 98)],
    openNow: 98,
    now,
    deadline
  });
  assert.equal(pace.fixed_per_week, 0.5);
  assert.equal(pace.on_track, false);
});

test("the pace reads as one plain sentence", async () => {
  const { paceSentence } = await import("../src/shared/pace-sentence.js");
  const day = (value) => value.slice(0, 10);
  assert.equal(
    paceSentence({ status: "estimated", since: "2026-11-17T10:00:00Z", fixed_per_week: 7.5, finish_by: "2027-02-18", on_track: true, needed_per_week: 3.8 }, day),
    "At the pace since 2026-11-17, 7.5 fewer findings a week, the open findings would all be fixed by 2027-02-18, before the deadline."
  );
  assert.equal(
    paceSentence({ status: "estimated", since: "2026-11-17T10:00:00Z", fixed_per_week: 0.5, finish_by: "2030-09-01", on_track: false, needed_per_week: 5.3 }, day),
    "At the pace since 2026-11-17, 0.5 fewer findings a week, the open findings would all be fixed by 2030-09-01, after the deadline. Meeting it takes about 5.3 a week."
  );
  assert.equal(
    paceSentence({ status: "not_falling", since: "2026-11-17T10:00:00Z", needed_per_week: 3.8 }, day),
    "The number of findings has not fallen since 2026-11-17. Meeting the deadline takes about 3.8 fixes a week."
  );
  assert.equal(paceSentence({ status: "too_soon" }, day), "A pace estimate needs two full scans at least a week apart.");
  assert.equal(paceSentence({ status: "done" }, day), "");
});
