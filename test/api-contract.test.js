import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

import { createRequestHandler } from "../src/app/create-server.js";
import { InMemoryRepository } from "../src/app/repositories/in-memory.js";
import { BackendService } from "../src/app/service.js";

const fixedNow = new Date("2026-03-12T18:00:00.000Z");
const defaultComplianceProfile = {
  id: "title_ii_2026",
  label: "Title II 2026",
  version: "cp-v1",
  standardTarget: "WCAG 2.1 AA",
  axeTags: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
  isDefault: true
};
const enhancedComplianceProfile = {
  id: "enhanced_22_aa",
  label: "Enhanced 2.2 AA",
  version: "cp-v1",
  standardTarget: "WCAG 2.2 AA",
  axeTags: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
  isDefault: false
};

function buildRepository(options = {}) {
  return new InMemoryRepository({
    scanTargets: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        siteKey: "example-gov",
        environment: "prod",
        branch: "main",
        baseUrl: "https://example.gov"
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        siteKey: "example-gov",
        environment: "staging",
        branch: "preview",
        baseUrl: "https://staging.example.gov"
      }
    ],
    scanRuns: [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        mode: "path",
        state: "completed",
        reason: "Overlapping rerun",
        scanOptions: { max_pages: 20, max_depth: 2, concurrency: 2, retries: 1, path_allowlist: ["/forms"], path_denylist: [], query_param_allowlist: [] },
        scannerContext: {
          engine: "axe-core",
          engine_version: "4.10.0",
          browser: "chromium",
          browser_version: "134.0.0",
          viewport: "1440x900",
          user_agent: "fixture-agent",
          fingerprint_version: "fp-v1",
          normalization_version: "norm-v1"
        },
        pagesScanned: 1,
        findingsTotal: 1,
        newCount: 1,
        resolvedCount: 0,
        persistentCount: 0,
        complianceProfile: defaultComplianceProfile,
        startedAt: "2026-03-11T09:59:00.000Z",
        completedAt: "2026-03-11T10:02:00.000Z"
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        mode: "full",
        state: "completed",
        reason: "Baseline",
        scanOptions: { max_pages: 100, max_depth: 3, concurrency: 4, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
        scannerContext: {
          engine: "axe-core",
          engine_version: "4.10.0",
          browser: "chromium",
          browser_version: "134.0.0",
          viewport: "1440x900",
          user_agent: "fixture-agent",
          fingerprint_version: "fp-v1",
          normalization_version: "norm-v1"
        },
        pagesScanned: 2,
        findingsTotal: 2,
        newCount: 2,
        resolvedCount: 0,
        persistentCount: 0,
        complianceProfile: defaultComplianceProfile,
        startedAt: "2026-03-10T10:00:00.000Z",
        completedAt: "2026-03-10T10:05:00.000Z"
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        mode: "full",
        state: "completed",
        reason: "Comparison",
        scanOptions: { max_pages: 100, max_depth: 3, concurrency: 4, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
        scannerContext: {
          engine: "axe-core",
          engine_version: "4.10.0",
          browser: "chromium",
          browser_version: "134.0.0",
          viewport: "1440x900",
          user_agent: "fixture-agent",
          fingerprint_version: "fp-v1",
          normalization_version: "norm-v1"
        },
        pagesScanned: 4,
        findingsTotal: 4,
        newCount: 3,
        resolvedCount: 1,
        persistentCount: 1,
        complianceProfile: enhancedComplianceProfile,
        startedAt: "2026-03-11T10:00:00.000Z",
        completedAt: "2026-03-11T10:09:00.000Z"
      },
      {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        scanTargetId: "22222222-2222-4222-8222-222222222222",
        mode: "path",
        state: "running",
        reason: "Preview spot check",
        scanOptions: { max_pages: 10, max_depth: 1, concurrency: 2, retries: 0, path_allowlist: ["/preview"], path_denylist: [], query_param_allowlist: [] },
        scannerContext: {
          engine: "axe-core",
          engine_version: "4.10.0",
          browser: "chromium",
          browser_version: "134.0.0",
          viewport: "1440x900",
          user_agent: "fixture-agent",
          fingerprint_version: "fp-v1",
          normalization_version: "norm-v1"
        },
        pagesScanned: 1,
        findingsTotal: 0,
        newCount: 0,
        resolvedCount: 0,
        persistentCount: 0,
        complianceProfile: defaultComplianceProfile,
        startedAt: "2026-03-12T08:00:00.000Z",
        completedAt: null
      }
    ],
    findings: [
      {
        id: "44444444-4444-4444-8444-444444444441",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fp-persistent",
        ruleId: "color-contrast",
        severity: "serious",
        status: "open",
        ignoreExpiresAt: null
      },
      {
        id: "44444444-4444-4444-8444-444444444442",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fp-resolved",
        ruleId: "image-alt",
        severity: "moderate",
        status: "open",
        ignoreExpiresAt: null
      },
      {
        id: "44444444-4444-4444-8444-444444444443",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fp-new",
        ruleId: "label",
        severity: "critical",
        status: "open",
        ignoreExpiresAt: null
      },
      {
        id: "44444444-4444-4444-8444-444444444446",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fp-overlap-only",
        ruleId: "aria-required-children",
        severity: "serious",
        status: "open",
        ignoreExpiresAt: null
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fp-expired-ignore",
        ruleId: "heading-order",
        severity: "minor",
        status: "ignored",
        ignoreExpiresAt: "2026-03-11T12:00:00.000Z"
      },
      {
        id: "44444444-4444-4444-8444-444444444445",
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        fingerprint: "fp-active-ignore",
        ruleId: "duplicate-id",
        severity: "moderate",
        status: "ignored",
        ignoreExpiresAt: "2026-03-20T12:00:00.000Z"
      }
    ],
    findingInstances: [
      {
        id: "55555555-5555-4555-8555-555555555550",
        findingId: "44444444-4444-4444-8444-444444444446",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0",
        pageId: "page-2",
        rawUrl: "https://example.gov/forms/contact",
        normalizedUrl: "https://example.gov/forms/contact",
        normalizedSelector: "form fieldset",
        snippet: "Missing required child role",
        detectedAt: "2026-03-11T10:01:00.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555551",
        findingId: "44444444-4444-4444-8444-444444444441",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        pageId: "page-1",
        rawUrl: "https://example.gov/home",
        normalizedUrl: "https://example.gov/home",
        normalizedSelector: "main .hero a",
        snippet: "Need more contrast",
        failureSummary: "Element text is below the required contrast ratio.",
        detectedAt: "2026-03-10T10:03:00.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555552",
        findingId: "44444444-4444-4444-8444-444444444442",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        pageId: "page-2",
        rawUrl: "https://example.gov/forms/contact",
        normalizedUrl: "https://example.gov/forms/contact",
        normalizedSelector: "img.hero",
        snippet: "Missing alt text",
        detectedAt: "2026-03-10T10:04:00.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555553",
        findingId: "44444444-4444-4444-8444-444444444441",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        pageId: "page-1",
        rawUrl: "https://example.gov/home",
        normalizedUrl: "https://example.gov/home",
        normalizedSelector: "main .hero a",
        snippet: "Still low contrast",
        failureSummary: "Contrast remains below 4.5:1 for normal text.",
        detectedAt: "2026-03-11T10:03:00.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555554",
        findingId: "44444444-4444-4444-8444-444444444443",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        pageId: "page-2",
        rawUrl: "https://example.gov/forms/contact",
        normalizedUrl: "https://example.gov/forms/contact",
        normalizedSelector: "form label",
        snippet: "Input missing label",
        failureSummary: "Form control does not have an associated accessible label.",
        detectedAt: "2026-03-11T10:05:00.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555557",
        findingId: "44444444-4444-4444-8444-444444444446",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        pageId: "page-2",
        rawUrl: "https://example.gov/forms/contact",
        normalizedUrl: "https://example.gov/forms/contact",
        normalizedSelector: "form fieldset",
        snippet: "Still missing required child role",
        detectedAt: "2026-03-11T10:05:30.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555555",
        findingId: "44444444-4444-4444-8444-444444444444",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        pageId: "page-1",
        rawUrl: "https://example.gov/home",
        normalizedUrl: "https://example.gov/home",
        normalizedSelector: "main h3",
        snippet: "Skipped heading level",
        detectedAt: "2026-03-11T10:06:00.000Z"
      },
      {
        id: "55555555-5555-4555-8555-555555555556",
        findingId: "44444444-4444-4444-8444-444444444445",
        scanRunId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        pageId: "page-2",
        rawUrl: "https://example.gov/forms/contact",
        normalizedUrl: "https://example.gov/forms/contact",
        normalizedSelector: "#contact-form",
        snippet: "Duplicate id contact-form",
        detectedAt: "2026-03-11T10:07:00.000Z"
      }
    ],
    ruleMetadata: [
      {
        ruleId: "color-contrast",
        ruleHelp: "Elements must meet minimum color contrast ratio thresholds",
        ruleDescription: "Low-contrast text can be unreadable for users with low vision.",
        ruleHelpUrl: "https://dequeuniversity.com/rules/axe/4.11/color-contrast",
        ruleTags: ["wcag2aa", "wcag143"]
      },
      {
        ruleId: "label",
        ruleHelp: "Form elements must have labels",
        ruleDescription: "Inputs need accessible labels so assistive technology can announce purpose.",
        ruleHelpUrl: "https://dequeuniversity.com/rules/axe/4.11/label",
        ruleTags: ["wcag2a", "wcag412"]
      },
      {
        ruleId: "aria-required-children",
        ruleHelp: "Certain ARIA roles must contain particular children",
        ruleDescription: "Composite widgets need required owned elements to expose structure.",
        ruleHelpUrl: "https://dequeuniversity.com/rules/axe/4.11/aria-required-children",
        ruleTags: ["wcag2a", "wcag412"]
      }
    ]
  }, options);
}

function createMockRequest({ method, path, body }) {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const request = Readable.from(payload);
  request.method = method;
  request.url = path;
  request.headers = {
    host: "local.test"
  };
  return request;
}

function createMockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(chunk = "") {
      this.body += chunk;
    }
  };
}

async function withApi(fn, repositoryOptions = {}) {
  const repository = buildRepository(repositoryOptions);
  const service = new BackendService({
    repository,
    scanOptionsDefaults: {
      max_pages: 25,
      max_depth: 3,
      concurrency: 2,
      retries: 1,
      path_allowlist: [],
      path_denylist: [],
      query_param_allowlist: []
    },
    scannerContext: {
      engine: "axe-core",
      engine_version: "4.10.0",
      browser: "chromium",
      browser_version: "134.0.0",
      viewport: "1440x900",
      user_agent: "fixture-agent",
      fingerprint_version: "fp-v1",
      normalization_version: "norm-v1"
    },
    now: () => new Date(fixedNow),
    timeZone: "America/Los_Angeles"
  });
  const handler = createRequestHandler({ service });

  async function request(method, path, body) {
    const mockRequest = createMockRequest({ method, path, body });
    const mockResponse = createMockResponse();
    await handler(mockRequest, mockResponse);

    return {
      status: mockResponse.statusCode,
      headers: mockResponse.headers,
      json: async () => JSON.parse(mockResponse.body),
      text: async () => mockResponse.body
    };
  }

  try {
    await fn({ repository, request, service });
  } finally {
    await Promise.resolve();
  }
}

test("scan run creation endpoints return contract-shaped envelopes", async () => {
  await withApi(async ({ request }) => {
    const fullResponse = await request("POST", "/scan-runs", {
        scan_target: {
          site_key: "example-gov",
          environment: "prod",
          branch: "main",
          base_url: "https://example.gov"
        },
        reason: "Nightly full scan"
    });

    assert.equal(fullResponse.status, 202);
    const fullPayload = await fullResponse.json();
    assert.equal(fullPayload.run.mode, "full");
    assert.equal(fullPayload.run.state, "queued");
    assert.deepEqual(fullPayload.run.summary, {
      pages_scanned: 0,
      findings_total: 0,
      new_count: 0,
      resolved_count: 0,
      persistent_count: 0
    });

    const pageResponse = await request("POST", "/scan-runs/rescan-page", {
        scan_target: {
          site_key: "example-gov",
          environment: "prod",
          branch: "main",
          base_url: "https://example.gov"
        },
        page_url: "https://example.gov/forms/contact"
    });
    assert.equal(pageResponse.status, 202);
    assert.equal((await pageResponse.json()).run.mode, "page");

    const pathResponse = await request("POST", "/scan-runs/rescan-path", {
        scan_target: {
          site_key: "example-gov",
          environment: "prod",
          branch: "main",
          base_url: "https://example.gov"
        },
        path_prefix: "/forms"
    });
    assert.equal(pathResponse.status, 202);
    assert.equal((await pathResponse.json()).run.mode, "path");
  });
});

test("scan run list and detail endpoints expose lifecycle summaries", async () => {
  await withApi(async ({ request }) => {
    const listResponse = await request(
      "GET",
      "/scan-runs?site_key=example-gov&environment=prod&branch=main&page=1&page_size=5"
    );
    assert.equal(listResponse.status, 200);
    const listPayload = await listResponse.json();
    assert.equal(listPayload.total, 3);
    assert.equal(listPayload.items[0].id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");

    const detailResponse = await request("GET", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(detailResponse.status, 200);
    const detailPayload = await detailResponse.json();
    assert.equal(detailPayload.run.summary.new_count, 3);
    assert.equal(detailPayload.run.summary.resolved_count, 1);
    assert.equal(detailPayload.run.summary.persistent_count, 1);
    assert.equal(detailPayload.run.scan_options.max_pages, 100);
    assert.equal(detailPayload.run.reason, "Comparison");
    assert.equal(detailPayload.run.compliance_profile.id, "enhanced_22_aa");
  });
});

test("compliance profiles endpoint and scan creation expose persisted profile identity", async () => {
  await withApi(async ({ request }) => {
    const profilesResponse = await request("GET", "/compliance-profiles");
    assert.equal(profilesResponse.status, 200);
    const profilesPayload = await profilesResponse.json();
    assert.equal(profilesPayload.default_profile_id, "title_ii_2026");
    assert.equal(profilesPayload.items.length, 4);
    assert.equal(
      profilesPayload.items.find((item) => item.id === "title_ii_2026").is_default,
      true
    );

    const createResponse = await request("POST", "/scan-runs", {
      scan_target: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        base_url: "https://example.gov"
      },
      reason: "Profiled run",
      compliance_profile_id: "advisory_best_practice"
    });
    assert.equal(createResponse.status, 202);

    const createPayload = await createResponse.json();
    assert.equal(createPayload.run.compliance_profile.id, "advisory_best_practice");
    assert.deepEqual(createPayload.run.compliance_profile.axe_tags, [
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
      "best-practice"
    ]);
  });
});

test("scan target endpoints list and upsert targets with existing validation rules", async () => {
  await withApi(async ({ repository, request }) => {
    const listResponse = await request("GET", "/scan-targets?page=1&page_size=10");
    assert.equal(listResponse.status, 200);
    const listPayload = await listResponse.json();
    assert.equal(listPayload.total, 2);
    assert.equal(listPayload.items[0].site_key, "example-gov");

    const upsertResponse = await request("PUT", "/scan-targets", {
      scan_target: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        base_url: "https://www.example.gov"
      }
    });
    assert.equal(upsertResponse.status, 200);
    const upsertPayload = await upsertResponse.json();
    assert.equal(upsertPayload.scan_target.base_url, "https://www.example.gov");

    const storedTarget = await repository.getScanTarget({
      siteKey: "example-gov",
      environment: "prod",
      branch: "main"
    });
    assert.equal(storedTarget.baseUrl, "https://www.example.gov");

    const createResponse = await request("PUT", "/scan-targets", {
      scan_target: {
        site_key: "new-docs",
        environment: "prod",
        branch: "main",
        base_url: "https://docs.example.gov"
      }
    });
    assert.equal(createResponse.status, 200);
    assert.equal((await createResponse.json()).scan_target.site_key, "new-docs");

    const filteredList = await request("GET", "/scan-targets?site_key=new-docs");
    assert.equal(filteredList.status, 200);
    assert.equal((await filteredList.json()).total, 1);

    const invalidResponse = await request("PUT", "/scan-targets", {
      scan_target: {
        site_key: "bad-docs",
        environment: "prod",
        branch: "main",
        base_url: "not-a-url"
      }
    });
    assert.equal(invalidResponse.status, 400);
  });
});

test("completed runs can be deleted and active runs are rejected", async () => {
  await withApi(async ({ repository, request }) => {
    const runningResponse = await request("DELETE", "/scan-runs/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1");
    assert.equal(runningResponse.status, 409);

    // Deleting removes evidence, so it is a named decision like any other.
    const anonymous = await request("DELETE", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    assert.equal(anonymous.status, 400);
    // The report rests on the latest full scan, so it cannot be deleted.
    const latest = await request("DELETE", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2?deleted_by=Pat%20Kim");
    assert.equal(latest.status, 409);
    assert.match((await latest.json()).error.message, /latest full scan/);

    const deleteResponse = await request("DELETE", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1?deleted_by=Pat%20Kim");
    assert.equal(deleteResponse.status, 204);
    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.deepEqual(report.deleted_runs.map(({ mode, deleted_by }) => ({ mode, deleted_by })), [{ mode: "full", deleted_by: "Pat Kim" }]);
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /Full scan of March 10, 2026 deleted by Pat Kim on March 12, 2026\./);

    const deletedRun = await repository.getScanRun("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    assert.equal(deletedRun, null);

    const findingsResponse = await request(
      "GET",
      "/findings?site_key=example-gov&environment=prod&branch=main&rule_id=image-alt"
    );
    assert.equal(findingsResponse.status, 200);
    const findingsPayload = await findingsResponse.json();
    assert.equal(findingsPayload.total, 0);
  });
});

test("run findings endpoint returns diff states and supports diff-aware filters", async () => {
  await withApi(async ({ request }) => {
    const resolvedResponse = await request(
      "GET",
      "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/findings?diff_status=resolved"
    );
    assert.equal(resolvedResponse.status, 200);
    const resolvedPayload = await resolvedResponse.json();
    assert.equal(resolvedPayload.total, 1);
    assert.equal(resolvedPayload.items[0].diff_status, "resolved");
    assert.equal(resolvedPayload.items[0].rule_id, "image-alt");

    const ignoredResponse = await request(
      "GET",
      "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/findings?status=ignored&path_prefix=/forms"
    );
    assert.equal(ignoredResponse.status, 200);
    const ignoredPayload = await ignoredResponse.json();
    assert.equal(ignoredPayload.total, 1);
    assert.equal(ignoredPayload.items[0].rule_id, "duplicate-id");
    assert.equal(ignoredPayload.items[0].diff_status, "new");
  });
});

test("run findings diff ignores runs that completed after the current run started", async () => {
  await withApi(async ({ request }) => {
    const response = await request(
      "GET",
      "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/findings?rule_id=aria-required-children"
    );
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.equal(payload.total, 1);
    assert.equal(payload.items[0].rule_id, "aria-required-children");
    assert.equal(payload.items[0].diff_status, "new");
  });
});

test("findings endpoint filters across runs and expires ignored findings automatically", async () => {
  await withApi(async ({ repository, request }) => {
    const response = await request(
      "GET",
      "/findings?site_key=example-gov&environment=prod&branch=main&status=open&path_prefix=/home"
    );
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.total, 2);
    assert.deepEqual(
      payload.items.map((item) => item.rule_id).sort(),
      ["color-contrast", "heading-order"]
    );

    const expiredFinding = await repository.getFinding("44444444-4444-4444-8444-444444444444");
    assert.equal(expiredFinding.finding.status, "open");
    assert.equal(expiredFinding.finding.ignoreExpiresAt, null);

    const statusEvents = await repository.listStatusEvents("44444444-4444-4444-8444-444444444444");
    assert.equal(statusEvents.length, 1);
    assert.equal(statusEvents[0].newStatus, "open");
  });
});

test("status transition endpoint enforces ignore expiration workflow", async () => {
  await withApi(async ({ repository, request }) => {
    const invalidResponse = await request(
      "PATCH",
      "/findings/44444444-4444-4444-8444-444444444443/status",
      { status: "ignored" }
    );
    assert.equal(invalidResponse.status, 400);

    const ignoreResponse = await request(
      "PATCH",
      "/findings/44444444-4444-4444-8444-444444444443/status",
      {
        status: "ignored",
        note: "Third-party widget blocks remediation until vendor fix.",
        ignore_expires_at: "2026-03-18T12:00:00.000Z",
        changed_by: "Dana Lee"
      }
    );
    assert.equal(ignoreResponse.status, 200);
    const ignorePayload = await ignoreResponse.json();
    assert.equal(ignorePayload.finding.status, "ignored");
    assert.equal(ignorePayload.finding.ignore_expires_at, "2026-03-18T12:00:00.000Z");

    const resolveResponse = await request(
      "PATCH",
      "/findings/44444444-4444-4444-8444-444444444443/status",
      {
        status: "resolved",
        changed_by: "Dana Lee",
        note: "Patched in application code."
      }
    );
    assert.equal(resolveResponse.status, 200);
    const resolvePayload = await resolveResponse.json();
    assert.equal(resolvePayload.finding.status, "resolved");
    assert.equal(resolvePayload.finding.ignore_expires_at, null);

    const updatedFinding = await repository.getFinding("44444444-4444-4444-8444-444444444443");
    assert.equal(updatedFinding.finding.status, "resolved");
    assert.equal(updatedFinding.finding.ignoreExpiresAt, null);

    const events = await repository.listStatusEvents("44444444-4444-4444-8444-444444444443");
    assert.equal(events.length, 2);
    assert.deepEqual(
      events.map((event) => event.newStatus).sort(),
      ["ignored", "resolved"]
    );
  });
});

test("finding detail endpoint returns scan target metadata and status history", async () => {
  await withApi(async ({ request }) => {
    const updateResponse = await request(
      "PATCH",
      "/findings/44444444-4444-4444-8444-444444444441/status",
      {
        status: "in_progress",
        note: "Assigned to the forms team.",
        changed_by: "Dana Lee"
      }
    );
    assert.equal(updateResponse.status, 200);

    const detailResponse = await request("GET", "/findings/44444444-4444-4444-8444-444444444441");
    assert.equal(detailResponse.status, 200);
    const payload = await detailResponse.json();

    assert.equal(payload.finding.scan_target.site_key, "example-gov");
    assert.equal(payload.finding.scan_target.branch, "main");
    assert.equal(payload.finding.status, "in_progress");
    assert.equal(payload.finding.rule_metadata.rule_id, "color-contrast");
    assert.equal(
      payload.finding.latest_instance.failure_summary,
      "Contrast remains below 4.5:1 for normal text."
    );
    assert.equal(payload.status_history.length, 1);
    assert.equal(payload.status_history[0].new_status, "in_progress");
  });
});

test("run HVT groups summarize repeated findings with run profile context", async () => {
  await withApi(async ({ request }) => {
    const response = await request(
      "GET",
      "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/hvt-groups?group_level=section_cluster"
    );
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.equal(payload.scan_run_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(payload.compliance_profile.id, "enhanced_22_aa");
    assert.equal(payload.group_level, "section_cluster");
    assert.equal(payload.total, 5);
    assert.equal(payload.items[0].group_level, "section_cluster");
    assert.equal(payload.items[0].highest_severity, "critical");
    assert.equal(payload.items[0].path_prefix, "/forms");
    assert.equal(payload.items[0].finding_count, 1);
    assert.equal(payload.items[0].affected_pages, 1);
    assert.equal(payload.items[0].affected_runs, 1);
    assert.equal(payload.items[0].sample_urls[0], "https://example.gov/forms/contact");

    const persistentGroup = payload.items.find((item) => item.rule_id === "color-contrast");
    assert.equal(persistentGroup.affected_runs, 1);
    assert.equal(persistentGroup.last_seen_at, "2026-03-11T10:03:00.000Z");
  });
});

test("run HVT groups support fix-surface clustering with remediation hints", async () => {
  await withApi(async ({ request }) => {
    const response = await request(
      "GET",
      "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/hvt-groups?group_level=fix_surface_cluster"
    );
    assert.equal(response.status, 200);

    const payload = await response.json();
    assert.equal(payload.group_level, "fix_surface_cluster");
    assert.ok(payload.items.length > 0);
    assert.equal(typeof payload.items[0].likely_fix_surface, "string");
    assert.equal(typeof payload.items[0].suggested_first_look, "string");
  });
});

test("dashboard assets are served by the app", async () => {
  await withApi(async ({ request }) => {
    const htmlResponse = await request("GET", "/dashboard");
    assert.equal(htmlResponse.status, 200);
    assert.match(htmlResponse.headers["content-type"], /text\/html/);
    assert.match(await htmlResponse.text(), /WCAG-Guide Dashboard/);

    const jsResponse = await request("GET", "/dashboard.js");
    assert.equal(jsResponse.status, 200);
    assert.match(jsResponse.headers["content-type"], /text\/javascript/);
    assert.match(await jsResponse.text(), /loadRunDetail/);
  });
});

test("status transition rollback prevents partial finding updates when event persistence fails", async () => {
  await withApi(async ({ repository, request }) => {
    const response = await request(
      "PATCH",
      "/findings/44444444-4444-4444-8444-444444444443/status",
      {
        status: "resolved",
        changed_by: "Dana Lee",
        note: "This should fail atomically."
      }
    );

    assert.equal(response.status, 500);

    const finding = await repository.getFinding("44444444-4444-4444-8444-444444444443");
    assert.equal(finding.finding.status, "open");
    assert.equal(finding.finding.ignoreExpiresAt, null);

    const events = await repository.listStatusEvents("44444444-4444-4444-8444-444444444443");
    assert.equal(events.length, 0);
  }, { failStatusUpdateTransaction: true });
});

test("page_size above contract limit is rejected", async () => {
  await withApi(async ({ request }) => {
    const response = await request("GET", "/findings?page_size=201");
    assert.equal(response.status, 400);

    const payload = await response.json();
    assert.equal(payload.error.code, "bad_request");
    assert.match(payload.error.message, /page_size/);
  });
});

test("active scan runs carry the live browser link and any attention message; finished runs do not", async () => {
  const previous = process.env.LIVE_BROWSER_URL;
  process.env.LIVE_BROWSER_URL = "http://127.0.0.1:6080/vnc.html";
  try {
    await withApi(async ({ request, repository }) => {
      const created = await (await request("POST", "/scan-runs", {
        scan_target: { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" }
      })).json();
      const runId = created.run.id;

      const queued = (await (await request("GET", `/scan-runs/${runId}`)).json()).run;
      assert.equal(queued.live_browser_url, "http://127.0.0.1:6080/vnc.html");
      assert.equal(queued.attention, null);

      // The worker records a pause the way it does in Postgres: on the run itself.
      Object.assign(repository.scanRuns.get(runId), { state: "running", attention: "Paused at https://example.gov/ (HTTP 403)." });
      const paused = (await (await request("GET", `/scan-runs/${runId}`)).json()).run;
      assert.equal(paused.attention, "Paused at https://example.gov/ (HTTP 403).");

      Object.assign(repository.scanRuns.get(runId), { state: "completed", attention: null });
      const done = (await (await request("GET", `/scan-runs/${runId}`)).json()).run;
      assert.equal(done.live_browser_url, null);
      assert.equal(done.attention, null);
    });
  } finally {
    if (previous === undefined) delete process.env.LIVE_BROWSER_URL;
    else process.env.LIVE_BROWSER_URL = previous;
  }
});

test("findings show the element's real selector, not the normalised one used for fingerprints", async () => {
  await withApi(async ({ request, repository }) => {
    const instance = repository.findingInstances.get("55555555-5555-4555-8555-555555555557");
    Object.assign(instance, { normalizedSelector: "#id", rawSelector: "#rg_greeting_link" });

    const detail = await (await request("GET", `/findings/${instance.findingId}`)).json();
    assert.equal(detail.finding.latest_instance.selector, "#rg_greeting_link");

    const runFindings = await (await request("GET", `/scan-runs/${instance.scanRunId}/findings`)).json();
    const listed = runFindings.items.find((item) => item.id === instance.findingId);
    assert.equal(listed.latest_instance.selector, "#rg_greeting_link");
  });
});

test("findings list the most severe first by default", async () => {
  await withApi(async ({ request }) => {
    const body = await (await request("GET", "/findings?page_size=200")).json();
    const rank = { critical: 0, serious: 1, moderate: 2, minor: 3 };
    const ranks = body.items.map((item) => rank[item.severity]);
    assert.ok(ranks.length > 1);
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  });
});

test("a person can cancel a queued scan at once and ask a running scan to stop", async () => {
  await withApi(async ({ request, repository }) => {
    const created = await (await request("POST", "/scan-runs", {
      scan_target: { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" }
    })).json();

    const cancelled = await request("POST", `/scan-runs/${created.run.id}/cancel`);
    assert.equal(cancelled.status, 200);
    const queuedBody = await cancelled.json();
    assert.equal(queuedBody.run.state, "cancelled");
    assert.equal(queuedBody.run.outcome.stop_reason, "Cancelled before it started.");

    const again = await (await request("POST", "/scan-runs", {
      scan_target: { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" }
    })).json();
    repository.scanRuns.get(again.run.id).state = "running";
    const running = await (await request("POST", `/scan-runs/${again.run.id}/cancel`)).json();
    assert.equal(running.run.state, "running");
    assert.equal(running.run.cancel_requested, true);

    const finished = await request("POST", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/cancel");
    assert.equal(finished.status, 409);
  });
});

test("findings name their WCAG success criterion and say whether Title II requires it", async () => {
  await withApi(async ({ request, repository }) => {
    repository.ruleMetadata.set("target-size", {
      ruleId: "target-size", ruleHelp: "Touch targets must have sufficient size and space",
      ruleDescription: "", ruleHelpUrl: "", ruleTags: ["cat.sensory-and-visual-cues", "wcag22aa", "wcag258"]
    });
    const finding = repository.findings.get("44444444-4444-4444-8444-444444444443");
    const contrast = (await (await request("GET", "/findings/44444444-4444-4444-8444-444444444443")).json()).finding;
    assert.equal(contrast.rule_id, "label");
    assert.deepEqual(contrast.rule_metadata.wcag, {
      criteria: [{ id: "4.1.2", name: "Name, Role, Value", level: "A" }],
      title_ii_required: true
    });

    finding.ruleId = "target-size";
    const target = (await (await request("GET", "/findings/44444444-4444-4444-8444-444444444443")).json()).finding;
    assert.deepEqual(target.rule_metadata.wcag, {
      criteria: [{ id: "2.5.8", name: "Target Size (Minimum)", level: "AA" }],
      title_ii_required: false
    });
  });
});

test("a page rescan must stay on the target's site", async () => {
  await withApi(async ({ request }) => {
    const target = { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" };
    const offSite = await request("POST", "/scan-runs/rescan-page", { scan_target: target, page_url: "https://elsewhere.test/page", reason: "typo" });
    assert.equal(offSite.status, 400);
    assert.match((await offSite.json()).error.message, /example\.gov/);
    const onSite = await request("POST", "/scan-runs/rescan-page", { scan_target: target, page_url: "https://example.gov/forms/contact", reason: "verify" });
    assert.equal(onSite.status, 202);
  });
});

test("one page rescan can check several pages of the site", async () => {
  await withApi(async ({ request, repository }) => {
    const target = { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" };
    const urls = ["https://example.gov/forms/contact", "https://example.gov/about"];
    const response = await request("POST", "/scan-runs/rescan-page", { scan_target: target, page_urls: urls, reason: "Group fix" });
    assert.equal(response.status, 202);
    const { run } = await response.json();
    assert.deepEqual(repository.scanRuns.get(run.id).jobScope.seedUrls, urls);

    const mixed = await request("POST", "/scan-runs/rescan-page", { scan_target: target, page_urls: [...urls, "https://elsewhere.test/x"] });
    assert.equal(mixed.status, 400);
    const none = await request("POST", "/scan-runs/rescan-page", { scan_target: target, page_urls: [] });
    assert.equal(none.status, 400);
  });
});

test("a compliance report summarises a site against Title II as JSON, CSV and a printable page", async () => {
  await withApi(async ({ request }) => {
    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();

    assert.equal(report.scan_target.site_key, "example-gov");
    assert.equal(report.standard, "WCAG 2.1 Level A and AA (ADA Title II)");
    assert.equal(report.latest_full_scan.id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(report.latest_full_scan.pages_scanned, 4);
    // heading-order's waiver expired on 2026-03-11, so it is open again.
    assert.deepEqual(report.totals, { open: 5, in_progress: 0, resolved: 0, ignored: 1 });
    assert.deepEqual(report.open_by_severity, { critical: 1, serious: 2, moderate: 1, minor: 1 });

    const byId = Object.fromEntries(report.criteria.map((row) => [row.id ?? "unmapped", row]));
    assert.equal(byId["4.1.2"].name, "Name, Role, Value");
    assert.equal(byId["4.1.2"].title_ii_required, true);
    assert.equal(byId["4.1.2"].open, 2);
    assert.equal(byId["1.4.3"].open, 1);
    assert.equal(byId.unmapped.open, 2);
    assert.equal(byId.unmapped.ignored, 1);

    assert.equal(report.waivers.length, 1);
    assert.equal(report.waivers[0].rule_id, "duplicate-id");
    assert.equal(report.waivers[0].expires_at, "2026-03-20T12:00:00.000Z");

    const csv = await request("GET", `/reports/compliance?${query}&format=csv`);
    assert.match(csv.headers["content-type"], /text\/csv/);
    const lines = (await csv.text()).trim().split("\n");
    assert.equal(lines[0], "criterion,name,level,required_for_title_ii,open,in_progress,resolved,ignored");
    assert.ok(lines.includes('4.1.2,"Name, Role, Value",A,yes,2,0,0,0'));

    const html = await request("GET", `/reports/compliance?${query}&format=html`);
    assert.match(html.headers["content-type"], /text\/html/);
    const page = await html.text();
    assert.match(page, /<h1>Accessibility compliance report: example\.gov \(example-gov\)<\/h1>/);
    assert.match(page, /<th scope="col">Criterion<\/th>/);
  });
});

test("the portfolio lists every site against the Title II deadline", async () => {
  await withApi(async ({ request, repository }) => {
    // In progress is still unresolved, so it counts as open here.
    repository.findings.get("44444444-4444-4444-8444-444444444441").status = "in_progress";
    const portfolio = await (await request("GET", "/reports/portfolio")).json();
    // Fixed clock: 2026-03-12. 410 days to 2027-04-26, 776 to 2028-04-26.
    assert.deepEqual(portfolio.deadlines.map((deadline) => deadline.days_left), [410, 776]);

    const production = portfolio.sites.find((site) => site.scan_target.environment === "prod");
    assert.equal(production.last_full_scan.id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(production.last_full_scan.pages_scanned, 4);
    assert.equal(production.open_total, 5);
    assert.equal(production.open_required, 3);
    assert.deepEqual(production.open_by_severity, { critical: 1, serious: 2, moderate: 1, minor: 1 });
    // Its two full scans finished a day apart: too close for a pace.
    assert.equal(production.pace.status, "too_soon");
    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /A pace estimate needs two full scans at least a week apart\./);
    assert.equal((await request("GET", "/pace-sentence.js")).status, 200);
    // Every site added up, for the row that covers them all.
    const sum = (key) => portfolio.sites.reduce((total, site) => total + site[key], 0);
    assert.equal(portfolio.totals.sites, portfolio.sites.length);
    assert.equal(portfolio.totals.open_total, sum("open_total"));
    assert.equal(portfolio.totals.open_required, sum("open_required"));
    assert.equal(portfolio.totals.open_by_severity.critical, portfolio.sites.reduce((total, site) => total + site.open_by_severity.critical, 0));

    const staging = portfolio.sites.find((site) => site.scan_target.environment === "staging");
    assert.equal(staging.last_full_scan, null);
    assert.equal(staging.open_total, 0);
  });
});

test("a site can be rescanned on a schedule, and a due rescan is queued once", async () => {
  await withApi(async ({ request, service }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const saved = await request("PUT", "/scan-targets/schedule", { ...identity, rescan_every_days: 7 });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).scan_target.rescan_every_days, 7);
    const listed = (await (await request("GET", "/scan-targets?site_key=example-gov&environment=prod")).json()).items[0];
    assert.equal(listed.rescan_every_days, 7);

    // The last full scan started on 2026-03-11; the clock reads 2026-03-12.
    assert.deepEqual(await service.queueDueRescans(), []);

    await request("PUT", "/scan-targets/schedule", { ...identity, rescan_every_days: 1 });
    const queued = await service.queueDueRescans();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].mode, "full");
    assert.equal(queued[0].state, "queued");
    assert.equal(queued[0].reason, "Scheduled rescan, every day");
    assert.equal(queued[0].compliance_profile.id, "enhanced_22_aa");
    assert.deepEqual(await service.queueDueRescans(), [], "a queued rescan is not queued again");

    const invalid = await request("PUT", "/scan-targets/schedule", { ...identity, rescan_every_days: 0 });
    assert.equal(invalid.status, 400);
    const off = await request("PUT", "/scan-targets/schedule", { ...identity, rescan_every_days: null });
    assert.equal((await off.json()).scan_target.rescan_every_days, null);
  });
});

test("a full scan that checked as many pages as its limit is marked as limited everywhere it is counted", async () => {
  await withApi(async ({ request, repository }) => {
    repository.scanRuns.get("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2").scanOptions.max_pages = 4;
    const run = (await (await request("GET", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2")).json()).run;
    assert.equal(run.outcome.page_limit_reached, true);

    const portfolio = await (await request("GET", "/reports/portfolio")).json();
    const production = portfolio.sites.find((site) => site.scan_target.environment === "prod");
    assert.equal(production.last_full_scan.page_limit_reached, true);

    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.latest_full_scan.page_limit_reached, true);
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /stopped at its 4-page limit/);
  });
});

test("a run that did not collect documents or undecided results says so, and does not claim there are none", async () => {
  await withApi(async ({ request }) => {
    const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    assert.equal((await (await request("GET", `/scan-runs/${runId}/documents`)).json()).collected, false);
    assert.equal((await (await request("GET", `/scan-runs/${runId}/review-items`)).json()).collected, false);
    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.documents_collected, false);
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /This scan did not list linked documents/);
    assert.doesNotMatch(page, /found no linked documents/);
  });
});

test("the compliance report opens with a summary a manager can read, in local dates and the dashboard's terms", async () => {
  await withApi(async ({ request }) => {
    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.summary.open_required, 3);
    assert.equal(report.summary.resolved_confirmed, 0);
    assert.equal(report.summary.resolved_claimed, 0);
    assert.equal(report.summary.days_left, 410);
    assert.equal(report.time_zone, "America/Los_Angeles");

    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /3 findings that Title II requires are not yet fixed \(3 open, 0 in progress\), on the 4 pages checked\./);
    assert.match(page, /<dt>Open \(not started\)<\/dt>/);
    // 18:00 UTC on March 12 is a March 12 morning in Los Angeles.
    assert.match(page, /Generated March 12, 2026/);
    assert.match(page, /<th scope="col">Ignored<\/th>/);
    assert.doesNotMatch(page, /Waived|Waivers/);
    assert.match(page, /counted under each/);
    assert.match(page, /href="\?site_key=example-gov&amp;environment=prod&amp;branch=main&amp;format=csv"/);
    assert.match(page, /@media print \{[^}]*\.toolbar/);

    const findingsCsv = await request("GET", `/reports/compliance?${query}&format=findings-csv`);
    const rows = (await findingsCsv.text()).trim().split("\n");
    assert.equal(rows[0], "site,criteria,required_for_title_ii,rule,severity,status,status_changed_by,status_changed_on,fix_confirmed_by_scan,ignored_as,ignored_until,ignore_reason,page,selector,last_seen,scan_run_id");
    assert.equal(rows.length, 7);
    assert.match(rows[1], /^example-gov,/);
    assert.match(rows[1], /,\d{4}-\d{2}-\d{2} \d{2}:\d{2},[0-9a-f-]{36}$/, "a local date a spreadsheet can sort, then the scan");
    assert.match(page, /<dt>Pages that failed to load<\/dt>/);
    assert.match(page, /<dt>Broken links<\/dt><dd>None found<\/dd>/);
  });
});

test("a result for what axe could not decide covers the elements listed then, and asks for a recheck when a scan lists more", async () => {
  await withApi(async ({ repository, request }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const older = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const latest = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    const item = (scanRunId, n) => ({
      scanRunId, pageUrl: `https://example.gov/p${n % 2}`, ruleId: "color-contrast", impact: "serious",
      selector: `#hero${n}`, snippet: "<p>", message: "Background is a gradient", ruleHelp: "Text needs contrast",
      ruleTags: ["wcag2aa", "wcag143"]
    });
    repository.reviewItems.push(item(older, 1), item(older, 2), item(latest, 1), item(latest, 2), item(latest, 3));

    // A pass dismisses real candidates, so it says what was checked.
    const bare = await request("PUT", "/scan-targets/manual-reviews", {
      ...identity, subject: "undecided:color-contrast", recorded_by: "Sam Ortiz", checked_by: "person", result: "passes", scan_run_id: older
    });
    assert.equal(bare.status, 400);
    const saved = await request("PUT", "/scan-targets/manual-reviews", {
      ...identity, subject: "undecided:color-contrast", recorded_by: "Sam Ortiz", checked_by: "person", result: "passes",
      note: "Text sits on the dark end of the gradient", scan_run_id: older
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).manual_review.covered_count, 2);

    const onOlder = await (await request("GET", `/scan-runs/${older}/review-items`)).json();
    assert.equal(onOlder.items[0].recheck_count, 0);
    // The latest scan lists an element the person never saw.
    const onLatest = await (await request("GET", `/scan-runs/${latest}/review-items`)).json();
    assert.equal(onLatest.items[0].recheck_count, 1);

    const report = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main")).json();
    assert.deepEqual(
      report.undecided_reviews.map(({ criteria, covered_count, recheck_count }) => ({ criteria, covered_count, recheck_count })),
      [{ criteria: "1.4.3 Contrast (Minimum)", covered_count: 2, recheck_count: 1 }]
    );
    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /<th scope="row">1\.4\.3 Contrast \(Minimum\)<\/th>/);
    assert.match(page, /Passes for the 2 elements listed then\. Recheck: the latest full scan lists 1 more\./);
  });
});

test("the report lists the pages the latest full scan checked, and those it could not", async () => {
  await withApi(async ({ repository, request }) => {
    const query = "site_key=example-gov&environment=prod&branch=main";
    // A scan from before runs kept their pages says so, and lists none.
    let page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /This scan did not keep its list of pages\. Run a new full scan to list them\./);

    const latest = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    repository.runPages.push(
      { scanRunId: latest, url: "https://example.gov/forms" },
      { scanRunId: latest, url: "https://example.gov/" }
    );
    const run = repository.scanRuns.get(latest);
    run.pagesFailed = [
      { url: "https://example.gov/broken", error: "Failed to fetch https://example.gov/broken: 500" },
      { url: "https://example.gov/gone", error: "Failed to fetch https://example.gov/gone: 404" }
    ];
    run.pagesSkippedByRobots = ["https://example.gov/private"];

    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.deepEqual(report.pages_checked, { listed: true, urls: ["https://example.gov/", "https://example.gov/forms"] });
    page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /<h2>Appendix: pages checked<\/h2>/);
    assert.match(page, /<li>https:\/\/example\.gov\/forms<\/li>/);
    assert.match(page, /<li>https:\/\/example\.gov\/broken: the site had a server error \(HTTP 500\)\.<\/li>/);
    assert.match(page, /<li>https:\/\/example\.gov\/private<\/li>/);
    // A 404 is a broken link on the site, the most common failed page.
    assert.match(page, /<li>https:\/\/example\.gov\/gone: not found \(HTTP 404\): a link on the site points to a page that does not exist\.<\/li>/);
    assert.match(page, /<dt>Pages that failed to load<\/dt><dd>2 pages; 1 more page was skipped because robots\.txt asked<\/dd>/);
    run.pagesSkippedByRobots = [];
    page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /<dt>Pages that failed to load<\/dt><dd>2 pages<\/dd>/);
  });
});

test("the report lists what axe could not decide and the documents not yet checked, before anyone records a result", async () => {
  await withApi(async ({ repository, request }) => {
    const latest = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    for (const n of [1, 2, 3]) {
      repository.reviewItems.push({
        scanRunId: latest, pageUrl: `https://example.gov/p${n % 2}`, ruleId: "color-contrast", impact: "serious",
        selector: `#hero${n}`, snippet: "<p>", message: "Background is a gradient", ruleHelp: "Text needs contrast",
        ruleTags: ["wcag2aa", "wcag143"]
      });
    }
    repository.documents.push(
      { scanRunId: latest, url: "https://example.gov/a.pdf", type: "pdf", linkedFrom: ["https://example.gov/"] },
      { scanRunId: latest, url: "https://example.gov/b.docx", type: "docx", linkedFrom: ["https://example.gov/"] }
    );
    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.deepEqual(
      report.undecided_reviews.map(({ criteria, result, element_count, page_count }) => ({ criteria, result, element_count, page_count })),
      [{ criteria: "1.4.3 Contrast (Minimum)", result: null, element_count: 3, page_count: 2 }]
    );
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /<td>Not yet checked: 3 elements on 2 pages<\/td>/);
    assert.match(page, /1 rule axe could not decide \(3 elements\) and 2 documents not yet checked\./);
  });
});

test("the report names who marked each finding fixed until a scan confirms it, and the CSV carries who changed each status", async () => {
  await withApi(async ({ request }) => {
    const id = "44444444-4444-4444-8444-444444444443";
    const marked = await request("PATCH", `/findings/${id}/status`, { status: "resolved", note: "Added alt text", changed_by: "Dana Lee" });
    assert.equal(marked.status, 200);
    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.deepEqual(report.claimed_fixed.map(({ finding_id, marked_by }) => ({ finding_id, marked_by })), [{ finding_id: id, marked_by: "Dana Lee" }]);
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /<caption>Marked fixed by a person, not yet confirmed by a scan<\/caption>/);
    assert.match(page, /<td>Dana Lee<\/td>\s*<td>March 12, 2026<\/td>/);

    const csv = (await (await request("GET", `/reports/compliance?${query}&format=findings-csv`)).text()).trim().split("\n");
    const row = csv.find((line) => line.includes(",resolved,"));
    assert.match(row, /,resolved,Dana Lee,2026-03-12 11:00,no,/);
  });
});

test("a name needs two words of two letters, and names already used are offered back", async () => {
  await withApi(async ({ request }) => {
    const id = "44444444-4444-4444-8444-444444444443";
    const change = (changed_by) => request("PATCH", `/findings/${id}/status`, { status: "in_progress", changed_by });
    assert.equal((await change("Al B")).status, 400);
    assert.equal((await change("Jo Li")).status, 200);
    assert.equal((await change("Pat J Kim")).status, 200);
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:keyboard", result: "passes", recorded_by: "Sam Ortiz", checked_by: "person" });
    const people = await (await request("GET", "/people")).json();
    assert.deepEqual(people.names, ["Jo Li", "Pat J Kim", "Sam Ortiz"]);
  });
});

test("a person can record the result of a manual check, and the review list and report show it", async () => {
  await withApi(async ({ request }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const saved = await request("PUT", "/scan-targets/manual-reviews", {
      ...identity, subject: "check:keyboard", recorded_by: "Sam Ortiz", checked_by: "person", result: "fails", note: "Menu traps focus"
    });
    assert.equal(saved.status, 200);
    await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "document:https://example.gov/a.pdf", recorded_by: "Sam Ortiz", checked_by: "person", result: "passes" });
    const invalid = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:keyboard", result: "maybe" });
    assert.equal(invalid.status, 400);

    const review = await (await request("GET", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/review-items")).json();
    assert.equal(review.recorded["check:keyboard"].result, "fails");
    assert.equal(review.recorded["check:keyboard"].note, "Menu traps focus");
    assert.equal(review.recorded["check:keyboard"].recorded_at, "2026-03-12T18:00:00.000Z");

    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    const keyboard = report.manual_checks.find((check) => check.id === "keyboard");
    assert.equal(keyboard.result, "fails");
    const focus = report.manual_checks.find((check) => check.id === "focus");
    assert.equal(focus.result, null);
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /Manual checks/);
    assert.match(page, /Menu traps focus/);
    assert.match(page, /1 of 9 checks recorded/);
  });
});

test("a false positive is ignored with a reason and no expiry; an accepted issue needs a date", async () => {
  await withApi(async ({ request }) => {
    const id = "44444444-4444-4444-8444-444444444443";
    const falsePositive = await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", false_positive: true, note: "The label is visible; axe misreads the icon font", changed_by: "Dana Lee"
    });
    assert.equal(falsePositive.status, 200);
    const payload = await falsePositive.json();
    assert.equal(payload.finding.ignore_kind, "false_positive");
    assert.equal(payload.finding.ignore_expires_at, null);

    const both = await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", false_positive: true, note: "x", ignore_expires_at: "2026-06-01T00:00:00.000Z"
    });
    assert.equal(both.status, 400);

    const accepted = await (await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", note: "Vendor fix due in May", ignore_expires_at: "2026-06-01T00:00:00.000Z", changed_by: "Dana Lee"
    })).json();
    assert.equal(accepted.finding.ignore_kind, "accepted");

    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /Accepted until June 1, 2026|Accepted until May 31, 2026/);
  });
});

test("the portfolio says how old each scan is, what changed, and when the next scheduled scan is due", async () => {
  await withApi(async ({ request }) => {
    await request("PUT", "/scan-targets/schedule", { site_key: "example-gov", environment: "prod", branch: "main", rescan_every_days: 7 });
    const portfolio = await (await request("GET", "/reports/portfolio")).json();
    const production = portfolio.sites.find((site) => site.scan_target.environment === "prod");
    // Last full scan started 2026-03-11T10:00Z; the clock reads 2026-03-12T18:00Z.
    assert.equal(production.last_full_scan.age_days, 1);
    assert.equal(production.last_full_scan.stale, false);
    assert.equal(production.last_full_scan.fixed_since_previous, 1);
    assert.equal(production.last_full_scan.new_since_previous, 3);
    assert.equal(production.next_rescan_at, "2026-03-18T10:00:00.000Z");
    assert.equal(production.resolved_total, 0);

    const staging = portfolio.sites.find((site) => site.scan_target.environment === "staging");
    assert.equal(staging.next_rescan_at, null);
  });
});

test("a failed manual check needs a note, a result can be cleared, and the report summarises them", async () => {
  await withApi(async ({ request }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const noNote = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:focus", recorded_by: "Sam Ortiz", checked_by: "person", result: "fails" });
    assert.equal(noNote.status, 400);
    await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:focus", recorded_by: "Sam Ortiz", checked_by: "person", result: "fails", note: "Focus ring hidden in nav" });
    await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "undecided:color-contrast", recorded_by: "Sam Ortiz", checked_by: "person", result: "passes", note: "Checked the hero gradient" });
    await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:media", recorded_by: "Sam Ortiz", checked_by: "person", result: "passes" });
    const cleared = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:media", result: null, checked_by: "person" });
    assert.equal(cleared.status, 200);

    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.manual_checks.find((check) => check.id === "media").result, null);
    assert.deepEqual(report.undecided_reviews.map((item) => [item.rule_id, item.result]), [["color-contrast", "passes"]]);
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /Manual checks: 1 fails \(Focus order and visibility\), 8 not checked\./);
    assert.match(page, /Checked the hero gradient/);
  });
});

test("a site's first full scan is called that, not a jump in new findings", async () => {
  await withApi(async ({ request, repository }) => {
    repository.scanRuns.delete("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
    const portfolio = await (await request("GET", "/reports/portfolio")).json();
    const production = portfolio.sites.find((site) => site.scan_target.environment === "prod");
    assert.equal(production.last_full_scan.first_full_scan, true);
    assert.equal(production.last_full_scan.new_since_previous, null);
    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /This is the site's first full scan\./);
  });
});

test("ignoring a finding names who decided, and the report shows who decided and who checked", async () => {
  await withApi(async ({ request }) => {
    const id = "44444444-4444-4444-8444-444444444443";
    const anonymous = await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", false_positive: true, note: "Icon font glyph, not an image"
    });
    assert.equal(anonymous.status, 400);
    assert.match((await anonymous.json()).error.message, /who/);
    const named = await (await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", false_positive: true, note: "Icon font glyph, not an image", changed_by: "Dana Lee"
    })).json();
    assert.equal(named.status_history[0].changed_by, "Dana Lee");

    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:keyboard", result: "passes", recorded_by: "Sam Ortiz", checked_by: "person" });

    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.waivers.find((waiver) => waiver.finding_id === id).decided_by, "Dana Lee");
    assert.equal(report.manual_checks.find((check) => check.id === "keyboard").recorded_by, "Sam Ortiz");
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /<th scope="col">Decided by<\/th>/);
    assert.match(page, /Dana Lee/);
    assert.match(page, /Sam Ortiz/);
    const csv = await (await request("GET", `/reports/compliance?${query}&format=findings-csv`)).text();
    assert.match(csv.split("\n")[0], /,status_changed_by,/);
    assert.match(csv, /Dana Lee/);
  });
});

test("claims a person answers for need a real name: marking fixed, ignoring, and manual results", async () => {
  await withApi(async ({ request }) => {
    const id = "44444444-4444-4444-8444-444444444443";
    const unnamed = await request("PATCH", `/findings/${id}/status`, { status: "resolved" });
    assert.equal(unnamed.status, 400);
    assert.match((await unnamed.json()).error.message, /name/);
    const initial = await request("PATCH", `/findings/${id}/status`, { status: "resolved", changed_by: "x" });
    assert.equal(initial.status, 400, "a first and last name, or an email");
    assert.equal((await request("PATCH", `/findings/${id}/status`, { status: "resolved", changed_by: "Pat Kim" })).status, 200);
    assert.equal((await request("PATCH", `/findings/${id}/status`, { status: "in_progress", changed_by: "pkim@example.org" })).status, 200);
    // Any change can undo someone's claim, so every change carries a name.
    assert.equal((await request("PATCH", `/findings/${id}/status`, { status: "open" })).status, 400);
    assert.equal((await request("PATCH", `/findings/${id}/status`, { status: "in_progress" })).status, 400);
    // An exception stands in the report, so its reason has to explain it.
    const vague = await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", note: "ok", ignore_expires_at: "2026-12-31T12:00:00.000Z", changed_by: "Pat Kim"
    });
    assert.equal(vague.status, 400);
    assert.match((await vague.json()).error.message, /15 characters/);

    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const anonymousCheck = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:keyboard", result: "passes" });
    assert.equal(anonymousCheck.status, 400);
    const namedCheck = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:keyboard", result: "passes", recorded_by: "Pat Kim", checked_by: "person" });
    assert.equal(namedCheck.status, 200);

    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /Names are typed by each person and are not verified/);
  });
});

test("the report shows what was set aside, who decided and when, and who prepared it", async () => {
  await withApi(async ({ request }) => {
    const query = "site_key=example-gov&environment=prod&branch=main";
    const id = "44444444-4444-4444-8444-444444444443";
    await request("PATCH", `/findings/${id}/status`, {
      status: "ignored", note: "Vendor widget, contract renewal", ignore_expires_at: "2030-12-31T12:00:00.000Z", changed_by: "Dana Lee"
    });
    const page = await (await request("GET", `/reports/compliance?${query}&format=html&prepared_by=Pat%20Kim`)).text();
    // The fixture already holds one accepted exception.
    assert.match(page, /2 findings are set aside: 0 marked not an issue, 2 accepted until a date \(latest: December 31, 2030, after the Title II deadline\)\./);
    assert.match(page, /<th scope="col">Criterion<\/th><th scope="col">Severity<\/th>/);
    assert.match(page, /<th scope="col">Decided on<\/th>/);
    // 18:00 UTC is 10 AM in Los Angeles, on daylight time from March 8.
    assert.match(page, /Prepared by Pat Kim on March 12, 2026, 11:00 AM PDT\./);
    assert.match(page, /Report ID [0-9a-f]{8}-20260312-1800/);
    // A name that would not be accepted for a decision is not printed either.
    const junk = await (await request("GET", `/reports/compliance?${query}&format=html&prepared_by=x`)).text();
    assert.doesNotMatch(junk, /Prepared by [A-Za-z]/);
    assert.match(junk, /Generated March 12, 2026, 11:00 AM PDT\./);
    // With no name, the screen offers to add one before printing.
    assert.match(junk, /<form class="prepared-by" method="get" action="\/reports\/compliance">/);
    assert.match(junk, /<label for="prepared-by">Your name, printed as Prepared by<\/label>/);
    assert.match(junk, /<input type="hidden" name="site_key" value="example-gov">/);
    assert.match(junk, /<input type="hidden" name="format" value="html">/);
    assert.doesNotMatch(page, /name="prepared_by"/);
    assert.match(page, /<h1>Accessibility compliance report: example\.gov \(example-gov\)<\/h1>/);
    assert.match(page, /Reviewed by/);
    assert.match(page, /<div class="table-scroll" role="region" aria-label="[^"]+" tabindex="0">/);
  });
});

test("the same element failing on many pages can be listed once, with how many pages it is on", async () => {
  await withApi(async ({ request, repository }) => {
    // Make the heading finding on /home the same element as the label finding
    // on /forms/contact: one rule, one selector, two pages.
    const twin = repository.findings.get("44444444-4444-4444-8444-444444444444");
    Object.assign(twin, { ruleId: "label", severity: "critical", status: "open", ignoreExpiresAt: null });
    repository.findingInstances.get("55555555-5555-4555-8555-555555555555").normalizedSelector = "form label";

    const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    const every = await (await request("GET", `/scan-runs/${runId}/findings?rule_id=label`)).json();
    assert.equal(every.total, 2);
    assert.equal(every.items[0].repeat_count, undefined);

    const once = await (await request("GET", `/scan-runs/${runId}/findings?rule_id=label&repeats=collapse`)).json();
    assert.equal(once.total, 1);
    assert.equal(once.items[0].repeat_count, 2);

    const all = await (await request("GET", `/scan-runs/${runId}/findings?repeats=collapse`)).json();
    const full = await (await request("GET", `/scan-runs/${runId}/findings`)).json();
    assert.equal(all.total, full.total - 1);
  });
});

test("an element axe could not decide can get its own result, and the report lists the ones that fail", async () => {
  await withApi(async ({ repository, request }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const latest = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      repository.reviewItems.push({
        scanRunId: latest, pageUrl: `https://example.gov/p${n}`, ruleId: "color-contrast", impact: "serious",
        selector: `#hero${n}`, snippet: "<p>", message: "Background is a gradient", ruleHelp: "Text needs contrast",
        ruleTags: ["wcag2aa", "wcag143"]
      });
    }
    // Every element is listed, not only the first five, each with its subject.
    const listed = await (await request("GET", `/scan-runs/${latest}/review-items`)).json();
    assert.equal(listed.items[0].elements.length, 7);
    const seventh = listed.items[0].elements[6];
    assert.equal(seventh.subject, "element:color-contrast https://example.gov/p7 #hero7");

    const bare = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: seventh.subject, recorded_by: "Sam Ortiz", checked_by: "person", result: "fails" });
    assert.equal(bare.status, 400, "a failure says what fails");
    const saved = await request("PUT", "/scan-targets/manual-reviews", {
      ...identity, subject: seventh.subject, recorded_by: "Sam Ortiz", checked_by: "person", result: "fails", note: "White text on the light end"
    });
    assert.equal(saved.status, 200);
    await request("PUT", "/scan-targets/manual-reviews", {
      ...identity, subject: listed.items[0].elements[0].subject, recorded_by: "Sam Ortiz", checked_by: "person", result: "passes"
    });

    const report = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main")).json();
    assert.deepEqual(report.undecided_reviews[0].element_results, { passes: 1, fails: 1, not_applicable: 0 });
    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /Checked one by one: 1 passed, 1 failed\./);
    assert.match(page, /<caption>Elements found failing on review<\/caption>/);
    assert.match(page, /<td class="mono">#hero7<\/td>/);
    assert.match(page, /White text on the light end/);
  });
});

test("a finding's pictures are listed and served as JPEGs for the dashboard", async () => {
  await withApi(async ({ repository, request }) => {
    repository.evidence.push({
      id: "77777777-7777-4777-8777-777777777771",
      findingId: "44444444-4444-4444-8444-444444444441",
      scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      state: "present",
      page_url: "https://example.gov/home",
      selector: "main a",
      image: "/9j/2Q=="
    });

    const list = await request("GET", "/findings/44444444-4444-4444-8444-444444444441/evidence");
    assert.equal(list.status, 200);
    const { shots } = await list.json();
    assert.equal(shots[0].image_url, "/evidence/77777777-7777-4777-8777-777777777771.jpg");

    const image = await request("GET", shots[0].image_url);
    assert.equal(image.status, 200);
    assert.equal(image.headers["content-type"], "image/jpeg");

    const missing = await request("GET", "/evidence/77777777-7777-4777-8777-777777777779.jpg");
    assert.equal(missing.status, 404);
  });
});

test("a run lists each problem it no longer found with its picture from before, for a reviewer to compare", async () => {
  const { createService } = await import("../test-support/mcp-fixtures.js");
  const { service } = createService();
  const handler = createRequestHandler({ service });
  const response = createMockResponse();
  await handler(createMockRequest({ method: "GET", path: "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/evidence" }), response);
  assert.equal(response.statusCode, 200, response.body);
  const { pairs } = JSON.parse(response.body);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].rule_id, "color-contrast");
  assert.equal(pairs[0].finding_id, "44444444-4444-4444-8444-444444444441");
  assert.equal(pairs[0].before.image_url, "/evidence/77777777-7777-4777-8777-777777777771.jpg");
  assert.equal(pairs[0].after.state, "absent");
  assert.equal(pairs[0].after.image_url, null);
});

test("a scan of an address an existing site already has is refused with that site named, unless new_target is set", async () => {
  await withApi(async ({ request }) => {
    const again = await request("POST", "/scan-runs", {
      scan_target: { site_key: "example-gov", environment: "production", branch: "main", base_url: "https://example.gov/" }
    });
    assert.equal(again.status, 409);
    const body = await again.json();
    assert.equal(body.error.code, "same_site");
    assert.match(body.error.message, /example-gov \/ prod \/ main/);
    assert.deepEqual(body.error.existing, { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" });

    const allowed = await request("POST", "/scan-runs", {
      scan_target: { site_key: "example-gov", environment: "production", branch: "main", base_url: "https://example.gov/" },
      new_target: true
    });
    assert.equal(allowed.status, 202);
  });
});

test("a scan request may give the site's fields at the top level instead of inside scan_target", async () => {
  await withApi(async ({ request }) => {
    const flat = await request("POST", "/scan-runs", { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" });
    assert.equal(flat.status, 202);
    const missing = await request("POST", "/scan-runs", { reason: "x" });
    assert.equal(missing.status, 400);
    assert.match((await missing.json()).error.message, /scan_target: \{ site_key, environment, branch, base_url \}/);
  });
});

test("documents carry veraPDF's result, and the report says a person still checks every PDF", async () => {
  await withApi(async ({ repository, request }) => {
    const latest = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    repository.documents.push(
      { scanRunId: latest, url: "https://example.gov/untagged.pdf", type: "pdf", linkedFrom: ["https://example.gov/"],
        machineCheck: { tool: "veraPDF", profile: "PDF/UA-1", state: "failed", failed_rules: 3, note: "veraPDF found 3 PDF/UA-1 rules failing." } },
      { scanRunId: latest, url: "https://example.gov/tagged.pdf", type: "pdf", linkedFrom: ["https://example.gov/"],
        machineCheck: { tool: "veraPDF", profile: "PDF/UA-1", state: "passed", failed_rules: 0, note: "veraPDF found no PDF/UA-1 failures." } },
      { scanRunId: latest, url: "https://example.gov/skipped.pdf", type: "pdf", linkedFrom: ["https://example.gov/"],
        machineCheck: { tool: "veraPDF", profile: "PDF/UA-1", state: "not_checked", failed_rules: null, note: "Not machine-checked: veraPDF was not reachable." } },
      { scanRunId: latest, url: "https://example.gov/plan.docx", type: "docx", linkedFrom: ["https://example.gov/"] }
    );
    const documents = await (await request("GET", `/scan-runs/${latest}/documents`)).json();
    const byUrl = Object.fromEntries(documents.items.map((item) => [item.url, item]));
    assert.equal(byUrl["https://example.gov/untagged.pdf"].machine_check.state, "failed");
    assert.equal(byUrl["https://example.gov/tagged.pdf"].machine_check.state, "passed");
    assert.equal(byUrl["https://example.gov/plan.docx"].machine_check, null);

    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.documents.find((item) => item.url.endsWith("tagged.pdf") && !item.url.endsWith("untagged.pdf")).machine_check.state, "passed");
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /<th scope="col">Machine check<\/th>/);
    assert.match(page, /veraPDF: passes PDF\/UA-1/);
    assert.match(page, /veraPDF: 3 PDF\/UA-1 rules fail/);
    assert.match(page, /Not machine-checked: veraPDF was not reachable/);
    assert.match(page, /cannot judge reading order or alt text quality/);
  });
});

test("a scan can turn PDF checks off; check_pdfs must be true or false", async () => {
  await withApi(async ({ request }) => {
    const scan_target = { site_key: "example-gov", environment: "prod", branch: "main", base_url: "https://example.gov" };
    const bad = await request("POST", "/scan-runs", { scan_target, scan_options: { check_pdfs: "no" } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error.message, /check_pdfs/);

    const ok = await request("POST", "/scan-runs", { scan_target, scan_options: { check_pdfs: false } });
    assert.equal(ok.status, 202);
    assert.equal((await ok.json()).run.scan_options.check_pdfs, false);
  });
});

test("a review says whether a person or an agent made it, and the report shows which", async () => {
  await withApi(async ({ request }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const bad = await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:keyboard", result: "passes", recorded_by: "Sam Ortiz", checked_by: "robot" });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error.message, /checked_by/);

    const agent = await (await request("PUT", "/scan-targets/manual-reviews", {
      ...identity, subject: "check:keyboard", result: "passes", recorded_by: "Sam Ortiz", checked_by: "agent", model: "vision-model-1"
    })).json();
    assert.equal(agent.manual_review.checked_by, "agent");
    assert.equal(agent.manual_review.model, "vision-model-1");
    const person = await (await request("PUT", "/scan-targets/manual-reviews", { ...identity, subject: "check:focus", result: "passes", recorded_by: "Sam Ortiz", checked_by: "person" })).json();
    assert.equal(person.manual_review.checked_by, "person");

    const query = "site_key=example-gov&environment=prod&branch=main";
    const report = await (await request("GET", `/reports/compliance?${query}`)).json();
    assert.equal(report.manual_checks.find((check) => check.id === "keyboard").checked_by, "agent");
    const page = await (await request("GET", `/reports/compliance?${query}&format=html`)).text();
    assert.match(page, /Agent \(vision-model-1\) for Sam Ortiz/);
    assert.match(page, /1 of 2 recorded results came from an agent; no person has confirmed them\./);
    assert.doesNotMatch(page, /Checks only a person can make/);
  });
});

test("an agent cannot replace or clear a person's review; a person can replace an agent's", async () => {
  await withApi(async ({ request }) => {
    const base = { site_key: "example-gov", environment: "prod", branch: "main", subject: "check:keyboard", recorded_by: "Sam Ortiz" };
    const put = (body) => request("PUT", "/scan-targets/manual-reviews", { ...base, ...body });
    assert.equal((await put({ result: "passes", checked_by: "agent", model: "m1" })).status, 200);
    assert.equal((await put({ result: "passes", checked_by: "agent", model: "m2" })).status, 200, "an agent may update an agent's");
    assert.equal((await put({ result: "fails", note: "Menu traps focus" })).status, 400, "it has to say who checked");
    assert.equal((await put({ result: "fails", note: "Menu traps focus", checked_by: "person" })).status, 200);
    for (const result of ["passes", null]) {
      const refused = await put({ result, checked_by: "agent", model: "m1" });
      assert.equal(refused.status, 409);
      assert.match((await refused.json()).error.message, /person/);
    }
    const review = await (await request("GET", "/scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/review-items")).json();
    assert.equal(review.recorded["check:keyboard"].result, "fails");
    assert.equal(review.recorded["check:keyboard"].checked_by, "person");
  });
});

test("the report shows an agent's look at sample pages apart from the checks, and says it is a sample", async () => {
  await withApi(async ({ request, repository }) => {
    repository.reviewPackets.push({
      id: "99999999-9999-4999-8999-999999999991", scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", check_id: "focus", page_url: "https://example.gov/home",
      position: 0, facts: {}, images: [], verdict: "problem", reason: "Row 2 <b>looks</b> the same", model: "m1", recorded_by: "Sam Ortiz"
    });
    const page = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(page, /This is a sample, not a result for the site/);
    assert.match(page, /Row 2 &lt;b&gt;looks/);
    assert.match(page, /Agent \(m1\) for Sam Ortiz/);
    assert.match(page, /0 of 9 checks recorded/);

    // An agent's pass that its own pictures contradict does not read as a pass.
    await request("PUT", "/scan-targets/manual-reviews", { site_key: "example-gov", environment: "prod", branch: "main", subject: "check:focus", result: "passes", recorded_by: "Sam Ortiz", checked_by: "agent", model: "m1" });
    const after = await (await request("GET", "/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html")).text();
    assert.match(after, /Manual checks: 1 passes or does not apply, 8 not checked\. That one was recorded by an agent and not confirmed by a person\./);
    assert.match(after, /Passes \(agent, not confirmed\) But an agent saw a problem in the pictures of 1 sample page, listed below\./);
  });
});
