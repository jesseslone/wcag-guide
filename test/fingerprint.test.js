import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFindingFingerprint,
  normalizePageTemplate,
  normalizeSelector,
  normalizeSnippet
} from "../src/shared/fingerprint.js";

test("normalizes dynamic path segments to page template", () => {
  const template = normalizePageTemplate("https://docs.example.com/policies/123/550e8400-e29b-41d4-a716-446655440000");
  assert.equal(template, "/policies/{int}/{uuid}");
});

test("normalizes volatile selectors", () => {
  const selector = normalizeSelector("main .css-abc12345 #component_1234567890 .btn");
  assert.equal(selector, "main .cls #id .btn");
});

test("fingerprint is deterministic across equivalent volatile selectors", () => {
  const a = buildFindingFingerprint({
    ruleId: "color-contrast",
    pageUrl: "https://docs.example.com/policies/123?utm_source=x",
    domSelector: "main .css-abc12345 #component_1234567890 .btn",
    htmlSnippet: "<button class='x'>Apply Now</button>",
    normalizationOptions: {
      queryParamAllowlist: []
    }
  });

  const b = buildFindingFingerprint({
    ruleId: "color-contrast",
    pageUrl: "https://docs.example.com/policies/456?utm_source=y",
    domSelector: "main .css-def67890 #component_9876543210 .btn",
    htmlSnippet: "<button class='x'>Apply   Now</button>",
    normalizationOptions: {
      queryParamAllowlist: []
    }
  });

  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(a.fingerprintVersion, "fp-v1");
  assert.equal(a.normalizationVersion, "norm-v1");
});

test("a rendered diagram keeps one fingerprint though its size and generated id change between renders", () => {
  const render = (id, w, h) => buildFindingFingerprint({
    ruleId: "svg-img-alt",
    pageUrl: "https://example.org/about/",
    domSelector: `#mermaid-${id}`,
    htmlSnippet: `<svg aria-roledescription="flowchart-v2" role="img" viewBox="0 0 ${w} ${h}" style="max-width: ${w}px;" width="100%" id="mermaid-${id}">`
  }).fingerprint;
  assert.equal(render("1734567890123", 812.5, 433), render("1734567999999", 798.25, 440));
});

test("snippets other than svg normalize as before, so existing fingerprints stay put", () => {
  assert.equal(normalizeSnippet('<img src="a.png"   width="40">'), '<img src="a.png" width="40">');
});
