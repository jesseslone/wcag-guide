import test from "node:test";
import assert from "node:assert/strict";

import { mapAxeResultsToRawFindings } from "../src/worker/playwright-axe-adapter.js";

test("results axe could not decide come back marked for a person to review, capped per rule", () => {
  const node = (n) => ({ target: [`#el-${n}`], html: `<p id="el-${n}">x</p>`, failureSummary: "Background is a gradient" });
  const raw = mapAxeResultsToRawFindings({
    violations: [{ id: "image-alt", impact: "critical", help: "Images need alt", tags: ["wcag2a", "wcag111"], nodes: [node(0)] }],
    incomplete: [{
      id: "color-contrast", impact: "serious", help: "Text needs contrast", tags: ["wcag2aa", "wcag143"],
      nodes: Array.from({ length: 30 }, (_, n) => node(n))
    }]
  });

  const violations = raw.filter((item) => item.result_type !== "needs_review");
  const review = raw.filter((item) => item.result_type === "needs_review");
  assert.equal(violations.length, 1);
  assert.equal(review.length, 20);
  assert.equal(review[0].rule_id, "color-contrast");
  assert.equal(review[0].failure_summary, "Background is a gradient");
});

test("best-practice rules outside the profile come back as advisory review items, capped per rule", () => {
  const node = (n) => ({ target: [`#el-${n}`], html: `<h3 id="el-${n}">x</h3>`, failureSummary: "Heading levels skip" });
  const raw = mapAxeResultsToRawFindings({
    violations: [
      { id: "heading-order", impact: "moderate", help: "Heading levels should only increase by one", tags: ["cat.semantics", "best-practice"], nodes: Array.from({ length: 25 }, (_, n) => node(n)) },
      { id: "image-alt", impact: "critical", help: "Images need alt", tags: ["wcag2a", "wcag111"], nodes: [node(99)] }
    ]
  }, { requiredTags: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] });

  const advisory = raw.filter((item) => item.result_type === "advisory");
  assert.equal(advisory.length, 20);
  assert.equal(advisory[0].rule_id, "heading-order");
  assert.equal(raw.filter((item) => item.result_type == null).length, 1);
});
