import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpError as SdkMcpError } from "@modelcontextprotocol/sdk/types.js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const fixtureServerPath = fileURLToPath(new URL("../test-support/mcp-fixture-server.mjs", import.meta.url));

async function withMcp(fn, options = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fixtureServerPath],
    cwd: repoRoot,
    env: {
      ...process.env,
      MCP_FIXTURE_OPTIONS: JSON.stringify(options)
    },
    stderr: "pipe"
  });
  const client = new Client({
    name: "test-client",
    version: "1.0.0"
  });
  let stderr = "";

  transport.stderr?.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });

  await client.connect(transport);
  // As real clients do. From here on, the client checks every result against
  // the tool's published schema.
  await client.listTools();

  try {
    await fn({
      client,
      readLogs() {
        return stderr
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return { raw: line };
            }
          });
      }
    });
  } finally {
    await client.close();
  }
}

test("MCP initialize advertises frozen capabilities and tool catalog", async () => {
  await withMcp(async ({ client }) => {
    assert.equal(client.getServerVersion()?.name, "wcag-guide");
    assert.equal(client.getServerVersion()?.version, "0.5.0");
    assert.deepEqual(client.getServerCapabilities()?.tools, { listChanged: false });
    assert.deepEqual(client.getServerCapabilities()?.resources, {
      subscribe: false,
      listChanged: false
    });

    const toolsResponse = await client.listTools();
    assert.equal(toolsResponse.tools.length, 24);
    assert.deepEqual(
      toolsResponse.tools.map((tool) => tool.name),
      [
        "list_compliance_profiles",
        "list_scan_targets",
        "upsert_scan_target",
        "get_target_overview",
        "list_triage_queue",
        "get_scan_run_summary",
        "get_scan_run_hvt_groups",
        "get_finding_detail",
        "update_finding_status",
        "trigger_page_rescan",
        "trigger_path_rescan",
        "trigger_full_scan",
        "cancel_scan_run",
        "delete_scan_run",
        "get_compliance_report",
        "list_review_items",
        "set_rescan_schedule",
        "record_manual_review",
        "get_usage_guide",
        "get_next_review_packet",
        "record_packet_verdict",
        "get_finding_evidence",
        "report_issue",
        "update_reported_issue"
      ]
    );

    const templatesResponse = await client.listResourceTemplates();
    assert.equal(templatesResponse.resourceTemplates.length, 6);
    assert.equal(
      templatesResponse.resourceTemplates[0].uriTemplate,
      "wcag-guide://compliance-profiles"
    );
  });
});

test("read tools return summary-first payloads with cursor-based queue pagination", async () => {
  await withMcp(async ({ client }) => {
    const profiles = await client.callTool({
      name: "list_compliance_profiles",
      arguments: {}
    });
    assert.equal(profiles.structuredContent.default_profile_id, "title_ii_2026");
    assert.equal(profiles.structuredContent.items.length, 4);

    const targets = await client.callTool({
      name: "list_scan_targets",
      arguments: {
        limit: 1
      }
    });
    assert.equal(targets.structuredContent.items.length, 1);
    assert.ok(targets.structuredContent.next_cursor);

    const overview = await client.callTool({
      name: "get_target_overview",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main"
      }
    });

    assert.equal(overview.structuredContent.scan_target.base_url, "https://example.gov");
    assert.equal(overview.structuredContent.latest_completed_run.id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(overview.structuredContent.open_counts.total, 5);
    assert.equal(overview.structuredContent.top_rules[0].rule_id, "label");

    const runSummary = await client.callTool({
      name: "get_scan_run_summary",
      arguments: {
        scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2"
      }
    });
    assert.equal(runSummary.structuredContent.run.compliance_profile.id, "enhanced_22_aa");
    assert.equal(runSummary.structuredContent.hvt_summary.group_level, "section_cluster");
    assert.ok(runSummary.structuredContent.hvt_summary.items.length > 0);

    const queuePageOne = await client.callTool({
      name: "list_triage_queue",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        limit: 2
      }
    });

    assert.equal(queuePageOne.structuredContent.items.length, 2);
    assert.ok(queuePageOne.structuredContent.next_cursor);
    assert.equal(queuePageOne.structuredContent.items[0].diff_status, "new");

    const queuePageTwo = await client.callTool({
      name: "list_triage_queue",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        limit: 2,
        cursor: queuePageOne.structuredContent.next_cursor
      }
    });

    assert.equal(queuePageTwo.structuredContent.items.length, 2);
    assert.equal(queuePageTwo.structuredContent.items[0].rule_id, "aria-required-children");
    const queued = [...queuePageOne.structuredContent.items, ...queuePageTwo.structuredContent.items];
    const label = queued.find((item) => item.rule_id === "label");
    assert.deepEqual(label.wcag_criteria, ["1.3.1", "3.3.2"]);
    assert.equal(label.title_ii_required, true);
    assert.equal(queuePageTwo.structuredContent.items[0].wcag_criteria, undefined, "no rule metadata, no criteria");
  });
});

test("tool errors return isError without schema-invalid structured content", async () => {
  await withMcp(async ({ client }) => {
    const result = await client.callTool({
      name: "get_target_overview",
      arguments: {
        site_key: "missing-site",
        environment: "prod",
        branch: "main"
      }
    });

    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.match(result.content[0].text, /not_found/);
  });
});

test("finding detail and HVT group tools expose enriched run-scoped metadata", async () => {
  await withMcp(async ({ client }) => {
    const findingDetail = await client.callTool({
      name: "get_finding_detail",
      arguments: {
        finding_id: "44444444-4444-4444-8444-444444444441"
      }
    });

    assert.equal(findingDetail.structuredContent.finding.rule_metadata.rule_id, "color-contrast");
    assert.equal(
      findingDetail.structuredContent.finding.latest_instance.failure_summary,
      "Contrast remains below 4.5:1 for normal text."
    );

    const hvtGroups = await client.callTool({
      name: "get_scan_run_hvt_groups",
      arguments: {
        scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        group_level: "section_cluster",
        limit: 3
      }
    });

    assert.equal(hvtGroups.structuredContent.scan_run_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(hvtGroups.structuredContent.compliance_profile.id, "enhanced_22_aa");
    assert.equal(hvtGroups.structuredContent.group_level, "section_cluster");
    assert.equal(hvtGroups.structuredContent.items.length, 3);
    assert.equal(hvtGroups.structuredContent.items[0].group_level, "section_cluster");
    assert.equal(hvtGroups.structuredContent.items[0].representative_rule_id.length > 0, true);
  });
});

test("MCP HVT tool supports fix-surface clustering", async () => {
  await withMcp(async ({ client }) => {
    const hvtGroups = await client.callTool({
      name: "get_scan_run_hvt_groups",
      arguments: {
        scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        group_level: "fix_surface_cluster",
        limit: 3
      }
    });

    assert.equal(hvtGroups.structuredContent.group_level, "fix_surface_cluster");
    assert.ok(hvtGroups.structuredContent.items.length > 0);
    assert.equal(typeof hvtGroups.structuredContent.items[0].likely_fix_surface, "string");
    assert.equal(typeof hvtGroups.structuredContent.items[0].suggested_first_look, "string");
  });
});

test("overview and triage queue choose the latest completed run by completed_at when runs overlap", async () => {
  await withMcp(async ({ client }) => {
    const overview = await client.callTool({
      name: "get_target_overview",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main"
      }
    });

    assert.equal(
      overview.structuredContent.latest_completed_run.id,
      "99999999-9999-4999-8999-999999999992"
    );

    const queue = await client.callTool({
      name: "list_triage_queue",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        limit: 5
      }
    });

    assert.equal(queue.structuredContent.applied_filters.scan_run_id, "99999999-9999-4999-8999-999999999992");
    assert.equal(queue.structuredContent.items[0].finding_id, "99999999-9999-4999-8999-999999999991");
    assert.equal(queue.structuredContent.items[0].diff_status, "new");
  }, {
    repositoryOptions: {
      state: {
        scanRuns: [
          {
            id: "99999999-9999-4999-8999-999999999991",
            scanTargetId: "11111111-1111-4111-8111-111111111111",
            mode: "page",
            state: "completed",
            reason: "Started later, finished earlier",
            scanOptions: {
              max_pages: 10,
              max_depth: 1,
              concurrency: 1,
              retries: 0,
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
            pagesScanned: 1,
            findingsTotal: 1,
            newCount: 1,
            resolvedCount: 0,
            persistentCount: 0,
            startedAt: "2026-03-11T10:10:00.000Z",
            completedAt: "2026-03-11T10:11:00.000Z"
          },
          {
            id: "99999999-9999-4999-8999-999999999992",
            scanTargetId: "11111111-1111-4111-8111-111111111111",
            mode: "page",
            state: "completed",
            reason: "Started earlier, finished later",
            scanOptions: {
              max_pages: 10,
              max_depth: 1,
              concurrency: 1,
              retries: 0,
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
            pagesScanned: 1,
            findingsTotal: 1,
            newCount: 1,
            resolvedCount: 0,
            persistentCount: 0,
            startedAt: "2026-03-11T10:09:00.000Z",
            completedAt: "2026-03-11T10:20:00.000Z"
          }
        ],
        findings: [
          {
            id: "99999999-9999-4999-8999-999999999990",
            scanTargetId: "11111111-1111-4111-8111-111111111111",
            fingerprint: "fp-overlap-early-finish",
            ruleId: "landmark-one-main",
            severity: "moderate",
            status: "open",
            ignoreExpiresAt: null
          },
          {
            id: "99999999-9999-4999-8999-999999999991",
            scanTargetId: "11111111-1111-4111-8111-111111111111",
            fingerprint: "fp-overlap-late-finish",
            ruleId: "region",
            severity: "critical",
            status: "open",
            ignoreExpiresAt: null
          }
        ],
        findingInstances: [
          {
            id: "99999999-9999-4999-8999-999999999993",
            findingId: "99999999-9999-4999-8999-999999999990",
            scanRunId: "99999999-9999-4999-8999-999999999991",
            pageId: "page-overlap-1",
            rawUrl: "https://example.gov/overlap/early",
            normalizedUrl: "https://example.gov/overlap/early",
            normalizedSelector: "main",
            snippet: "Earlier completed overlap run",
            detectedAt: "2026-03-11T10:10:30.000Z"
          },
          {
            id: "99999999-9999-4999-8999-999999999994",
            findingId: "99999999-9999-4999-8999-999999999991",
            scanRunId: "99999999-9999-4999-8999-999999999992",
            pageId: "page-overlap-2",
            rawUrl: "https://example.gov/overlap/late",
            normalizedUrl: "https://example.gov/overlap/late",
            normalizedSelector: "section",
            snippet: "Later completed overlap run",
            detectedAt: "2026-03-11T10:19:30.000Z"
          }
        ]
      }
    }
  });
});

test("resources expose URI-addressed snapshots and structured read errors", async () => {
  await withMcp(async ({ client }) => {
    const profilesResource = await client.readResource({
      uri: "wcag-guide://compliance-profiles"
    });
    const profilesPayload = JSON.parse(profilesResource.contents[0].text);
    assert.equal(profilesPayload.default_profile_id, "title_ii_2026");

    const targetSummary = await client.readResource({
      uri: "wcag-guide://targets/example-gov/prod/main/summary"
    });
    const targetPayload = JSON.parse(targetSummary.contents[0].text);
    assert.equal(targetPayload.scan_target.site_key, "example-gov");

    const queueResource = await client.readResource({
      uri: "wcag-guide://queues/example-gov/prod/main?status=open&severity=serious&limit=1"
    });
    const queuePayload = JSON.parse(queueResource.contents[0].text);
    assert.equal(queuePayload.items.length, 1);
    assert.equal(queuePayload.items[0].severity, "serious");

    const hvtResource = await client.readResource({
      uri: "wcag-guide://scan-runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/hvt-groups?group_level=section_cluster&limit=2"
    });
    const hvtPayload = JSON.parse(hvtResource.contents[0].text);
    assert.equal(hvtPayload.scan_run_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(hvtPayload.items.length, 2);

    await assert.rejects(
      () =>
        client.readResource({
          uri: "wcag-guide://queues/example-gov/prod/main?cursor=not-a-real-cursor"
        }),
      (error) => error instanceof SdkMcpError && error.data?.code === "invalid_cursor"
    );

    await assert.rejects(
      () =>
        client.readResource({
          uri: "wcag-guide://queues/example-gov/prod/main?unsupported=yes"
        }),
      (error) => error instanceof SdkMcpError && error.data?.code === "bad_request"
    );
  });
});

test("triage queue cursor is rejected when filters change", async () => {
  await withMcp(async ({ client }) => {
    const queuePage = await client.callTool({
      name: "list_triage_queue",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        limit: 1
      }
    });

    const invalidReuse = await client.callTool({
      name: "list_triage_queue",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        severity: "serious",
        limit: 1,
        cursor: queuePage.structuredContent.next_cursor
      }
    });

    assert.equal(invalidReuse.isError, true);
    assert.equal(invalidReuse.structuredContent, undefined);
    assert.match(invalidReuse.content[0].text, /invalid_cursor/);
  });
});

test("target management and mutation tools preserve validation, audit trail, and async run handles", async () => {
  await withMcp(async ({ client, readLogs }) => {
    const createdTarget = await client.callTool({
      name: "upsert_scan_target",
      arguments: {
        site_key: "example-org",
        environment: "adhoc",
        branch: "live",
        base_url: "https://example.org"
      }
    });
    assert.equal(createdTarget.structuredContent.scan_target.base_url, "https://example.org");

    const listedTarget = await client.callTool({
      name: "list_scan_targets",
      arguments: {
        site_key: "example-org",
        limit: 5
      }
    });
    assert.equal(listedTarget.structuredContent.items.length, 1);
    assert.equal(listedTarget.structuredContent.items[0].branch, "live");

    const invalidUpdate = await client.callTool({
      name: "update_finding_status",
      arguments: {
        finding_id: "44444444-4444-4444-8444-444444444443",
        status: "ignored"
      }
    });
    assert.equal(invalidUpdate.isError, true);
    assert.equal(invalidUpdate.structuredContent, undefined);
    assert.match(invalidUpdate.content[0].text, /bad_request/);

    const validUpdate = await client.callTool({
      name: "update_finding_status",
      arguments: {
        finding_id: "44444444-4444-4444-8444-444444444443",
        status: "in_progress",
        note: "Investigating form remediation.",
        changed_by: "Dana Lee"
      }
    });
    assert.equal(validUpdate.structuredContent.finding.status, "in_progress");
    assert.equal(validUpdate.structuredContent.latest_status_event.changed_by, "Dana Lee");

    const namedIgnore = await client.callTool({
      name: "update_finding_status",
      arguments: {
        finding_id: "44444444-4444-4444-8444-444444444443",
        status: "ignored",
        false_positive: true,
        note: "Axe misreads the icon font.",
        changed_by: "Dana Lee"
      }
    });
    assert.equal(namedIgnore.isError, undefined, JSON.stringify(namedIgnore.content));
    assert.equal(namedIgnore.structuredContent.latest_status_event.changed_by, "Dana Lee");

    const updatedFinding = await client.callTool({
      name: "get_finding_detail",
      arguments: {
        finding_id: "44444444-4444-4444-8444-444444444443"
      }
    });
    assert.deepEqual(updatedFinding.structuredContent.status_history.slice(0, 2).map((event) => event.changed_by), ["Dana Lee", "Dana Lee"]);

    const pageRescan = await client.callTool({
      name: "trigger_page_rescan",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        page_url: "https://example.gov/forms/contact",
        reason: "Verify remediation after form changes.",
        compliance_profile_id: "advisory_best_practice"
      }
    });
    assert.equal(pageRescan.structuredContent.run.mode, "page");
    assert.equal(pageRescan.structuredContent.run.state, "queued");
    assert.equal(pageRescan.structuredContent.run.compliance_profile.id, "advisory_best_practice");

    const pathRescan = await client.callTool({
      name: "trigger_path_rescan",
      arguments: {
        site_key: "example-gov",
        environment: "prod",
        branch: "main",
        path_prefix: "/forms",
        reason: "Verify shared forms section."
      }
    });
    assert.equal(pathRescan.structuredContent.run.mode, "path");
    assert.equal(pathRescan.structuredContent.run.state, "queued");

    const fullScan = await client.callTool({
      name: "trigger_full_scan",
      arguments: {
        site_key: "example-org",
        environment: "adhoc",
        branch: "live",
        base_url: "https://example.org",
        reason: "Initial baseline",
        compliance_profile_id: "enhanced_22_aa",
        scan_options: {
          max_pages: 50,
          max_depth: 4,
          concurrency: 3,
          retries: 2
        }
      }
    });
    assert.equal(fullScan.structuredContent.run.mode, "full");
    assert.equal(fullScan.structuredContent.run.scan_options.max_pages, 50);
    assert.equal(fullScan.structuredContent.run.compliance_profile.id, "enhanced_22_aa");
    assert.equal(fullScan.structuredContent.run.scan_target.base_url, "https://example.org");

    // Every option the tool's schema offers is taken, and comes back.
    const { tools } = await client.listTools();
    const offered = Object.keys(tools.find((tool) => tool.name === "trigger_full_scan").inputSchema.properties.scan_options.properties
      ?? tools.find((tool) => tool.name === "trigger_full_scan").inputSchema.$defs.scan_options.properties);
    const chosen = Object.fromEntries(offered.map((key) => [key, ["max_pages", "max_depth", "concurrency", "retries"].includes(key) ? 2 : true]));
    assert.equal(chosen.review_packets, true);
    const withOptions = await client.callTool({
      name: "trigger_full_scan",
      arguments: { site_key: "example-org", environment: "adhoc", branch: "live", base_url: "https://example.org", reason: "All options", scan_options: chosen }
    });
    assert.equal(withOptions.isError, undefined, JSON.stringify(withOptions.content));
    assert.deepEqual(withOptions.structuredContent.run.scan_options, chosen);

    // The same address under another name would split its history.
    const again = { site_key: "example-org", environment: "adhoc", branch: "second", base_url: "https://example.org/", reason: "Same site, new name" };
    const refused = await client.callTool({ name: "trigger_full_scan", arguments: again });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /same_site/);
    const separate = await client.callTool({ name: "trigger_full_scan", arguments: { ...again, new_target: true } });
    assert.equal(separate.isError, undefined, JSON.stringify(separate.content));
    assert.equal(separate.structuredContent.run.scan_target.branch, "second");

    const auditLog = readLogs().find((entry) => entry.event === "tool_call" && entry.tool === "trigger_page_rescan");
    assert.equal(auditLog.outcome, "ok");
  });
});

test("an agent sees when an attended scan is paused for a person, with a live browser link it can open", async () => {
  const previous = process.env.LIVE_BROWSER_URL;
  process.env.LIVE_BROWSER_URL = "/live/vnc.html?autoconnect=1";
  const pausedRunId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  try {
    await withMcp(async ({ client }) => {
      const summary = await client.callTool({
        name: "get_scan_run_summary",
        arguments: { scan_run_id: pausedRunId }
      });
      assert.equal(summary.isError, undefined, JSON.stringify(summary.content));
      const run = summary.structuredContent.run;
      assert.equal(run.state, "running");
      assert.equal(run.attention, "Paused at https://example.gov/ (HTTP 403). Open the live browser and clear it; the scan resumes on its own.");
      assert.equal(run.live_browser_url, "http://localhost:8080/live/vnc.html?autoconnect=1");
    }, {
      repositoryOptions: { state: {
        scanRuns: [{
          id: pausedRunId,
          scanTargetId: "11111111-1111-4111-8111-111111111111",
          mode: "full",
          state: "running",
          reason: "Attended scan",
          attention: "Paused at https://example.gov/ (HTTP 403). Open the live browser and clear it; the scan resumes on its own.",
          scanOptions: { max_pages: 25, max_depth: 2, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
          scannerContext: { engine: "axe-core", engine_version: "4.14.1", browser: "chromium", browser_version: "1.66.0", viewport: "1440x900", user_agent: "fixture", fingerprint_version: "fp-v1", normalization_version: "norm-v1" },
          pagesScanned: 0, findingsTotal: 0, newCount: 0, resolvedCount: 0, persistentCount: 0,
          startedAt: "2026-03-12T17:00:00.000Z",
          completedAt: null
        }]
      } }
    });
  } finally {
    if (previous === undefined) delete process.env.LIVE_BROWSER_URL;
    else process.env.LIVE_BROWSER_URL = previous;
  }
});

test("an agent can cancel a scan it started", async () => {
  const runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  await withMcp(async ({ client }) => {
    const result = await client.callTool({
      name: "cancel_scan_run",
      arguments: { scan_run_id: runId }
    });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(result.structuredContent.run.state, "cancelled");
    assert.equal(result.structuredContent.run.outcome.stop_reason, "Cancelled before it started.");
  }, {
    repositoryOptions: { state: {
      scanRuns: [{
        id: runId,
        scanTargetId: "11111111-1111-4111-8111-111111111111",
        mode: "full",
        state: "queued",
        reason: "Agent scan",
        scanOptions: { max_pages: 25, max_depth: 2, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
        scannerContext: {},
        pagesScanned: 0, findingsTotal: 0, newCount: 0, resolvedCount: 0, persistentCount: 0,
        startedAt: "2026-03-12T17:00:00.000Z",
        completedAt: null
      }]
    } }
  });
});

test("an agent can read a site's compliance report and link a person to it", async () => {
  await withMcp(async ({ client }) => {
    const result = await client.callTool({
      name: "get_compliance_report",
      arguments: { site_key: "example-gov", environment: "prod", branch: "main" }
    });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(result.structuredContent.standard, "WCAG 2.1 Level A and AA (ADA Title II)");
    assert.ok(result.structuredContent.criteria.length > 0);
    assert.equal(
      result.structuredContent.report_url,
      "http://localhost:8080/reports/compliance?site_key=example-gov&environment=prod&branch=main&format=html"
    );
  });
});

test("an agent can put a site on a weekly rescan", async () => {
  await withMcp(async ({ client }) => {
    const result = await client.callTool({
      name: "set_rescan_schedule",
      arguments: { site_key: "example-gov", environment: "prod", branch: "main", rescan_every_days: 7 }
    });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.equal(result.structuredContent.scan_target.rescan_every_days, 7);
  });
});

test("an agent can record a person's manual check, and the report carries it", async () => {
  await withMcp(async ({ client }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const result = await client.callTool({
      name: "record_manual_review",
      arguments: { ...identity, subject: "check:keyboard", result: "passes", note: "Checked by hand", recorded_by: "Sam Ortiz" }
    });
    assert.equal(result.structuredContent.manual_review.recorded_by, "Sam Ortiz");
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const report = await client.callTool({ name: "get_compliance_report", arguments: identity });
    assert.equal(report.structuredContent.manual_checks.find((check) => check.id === "keyboard").result, "passes");
  });
});

test("a run summary counts only what the run found; what it found fixed is listed apart", async () => {
  await withMcp(async ({ client }) => {
    const summary = (await client.callTool({
      name: "get_scan_run_summary",
      arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2" }
    })).structuredContent;

    const ruleIds = summary.top_rules.map((rule) => rule.rule_id);
    assert.ok(!ruleIds.includes("image-alt"), "a finding this run found fixed is not a top rule");
    assert.ok(summary.sample_findings.every((finding) => finding.diff_status !== "resolved"));
    assert.deepEqual(summary.fixed_rules, [{ rule_id: "image-alt", count: 1 }]);
  });
});

test("the triage queue says when a newer scan is still running, so its list may be out of date", async () => {
  await withMcp(async ({ client }) => {
    const queue = (await client.callTool({
      name: "list_triage_queue",
      arguments: { site_key: "example-gov", environment: "prod", branch: "main", limit: 5 }
    })).structuredContent;

    assert.equal(queue.applied_filters.scan_run_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
    assert.equal(queue.scan_in_progress.id, "77777777-7777-4777-8777-777777777771");
    assert.equal(queue.scan_in_progress.state, "running");
    assert.match(queue.scan_in_progress.note, /from the last finished scan/);
  }, {
    repositoryOptions: {
      state: {
        scanRuns: [{
          id: "77777777-7777-4777-8777-777777777771",
          scanTargetId: "11111111-1111-4111-8111-111111111111",
          mode: "full",
          state: "running",
          reason: "In flight",
          scanOptions: { max_pages: 10, max_depth: 1, concurrency: 1, retries: 0, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
          pagesScanned: 1, findingsTotal: 0, newCount: 0, resolvedCount: 0, persistentCount: 0,
          startedAt: "2026-03-12T10:00:00.000Z",
          completedAt: null
        }]
      }
    }
  });
});

test("an agent can set one status on several findings with the same cause in one call", async () => {
  await withMcp(async ({ client }) => {
    const base = { status: "in_progress", note: "Same header template on every page.", changed_by: "Dana Lee" };
    const bad = await client.callTool({
      name: "update_finding_status",
      arguments: { ...base, finding_id: "44444444-4444-4444-8444-444444444441", also_finding_ids: ["44444444-4444-4444-8444-444444444443", "44444444-4444-4444-8444-999999999999"] }
    });
    assert.equal(bad.isError, true, "an unknown id fails the whole call");
    const untouched = await client.callTool({ name: "get_finding_detail", arguments: { finding_id: "44444444-4444-4444-8444-444444444441" } });
    assert.equal(untouched.structuredContent.finding.status, "open", "nothing changed when one id was wrong");

    const ok = await client.callTool({
      name: "update_finding_status",
      arguments: { ...base, finding_id: "44444444-4444-4444-8444-444444444441", also_finding_ids: ["44444444-4444-4444-8444-444444444443"] }
    });
    assert.equal(ok.isError, undefined, JSON.stringify(ok.content));
    assert.deepEqual(ok.structuredContent.also_updated, ["44444444-4444-4444-8444-444444444443"]);
    const other = await client.callTool({ name: "get_finding_detail", arguments: { finding_id: "44444444-4444-4444-8444-444444444443" } });
    assert.equal(other.structuredContent.finding.status, "in_progress");
  });
});

test("an agent can delete a run that scanned broken pages, naming who decided", async () => {
  await withMcp(async ({ client }) => {
    const unnamed = await client.callTool({ name: "delete_scan_run", arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" } });
    assert.equal(unnamed.isError, true);

    const deleted = await client.callTool({
      name: "delete_scan_run",
      arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", deleted_by: "Dana Lee" }
    });
    assert.equal(deleted.isError, undefined, JSON.stringify(deleted.content));
    assert.equal(deleted.structuredContent.deleted_scan_run_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");

    const gone = await client.callTool({ name: "get_scan_run_summary", arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" } });
    assert.equal(gone.isError, true);
  });
});

test("an agent can pull a usage guide that walks the scan, fix and rescan loop", async () => {
  await withMcp(async ({ client }) => {
    assert.match(client.getInstructions() ?? "", /get_usage_guide/, "the server tells agents to read the guide first");
    const guide = (await client.callTool({ name: "get_usage_guide", arguments: {} })).structuredContent.guide;
    for (const tool of ["upsert_scan_target", "trigger_full_scan", "get_scan_run_summary", "update_finding_status", "trigger_page_rescan", "delete_scan_run", "record_manual_review"]) {
      assert.match(guide, new RegExp(tool), `the guide covers ${tool}`);
    }
    assert.match(guide, /localhost/, "the guide says how to scan a local dev server");
    const resource = await client.readResource({ uri: "wcag-guide://guide" });
    assert.equal(resource.contents[0].text, guide);
  });
});

test("an agent can see a finding's pictures, before and after, to check a fix by eye", async () => {
  await withMcp(async ({ client }) => {
    const result = await client.callTool({ name: "get_finding_evidence", arguments: { finding_id: "44444444-4444-4444-8444-444444444441" } });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    assert.deepEqual(result.structuredContent.shots.map((s) => [s.state, s.has_image]), [["present", true], ["absent", false]]);
    const images = result.content.filter((c) => c.type === "image");
    assert.equal(images.length, 1);
    assert.equal(images[0].mimeType, "image/jpeg");
    assert.equal(images[0].data, "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDPoooryj6I/9k=");
    const text = result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    assert.match(text, /no longer on the page/i, "a missing element is said in words, since there is no picture");
  });
});

test("an agent reports an issue axe missed; it is listed with review items until marked fixed", async () => {
  await withMcp(async ({ client }) => {
    const target = { site_key: "example-gov", environment: "prod", branch: "main" };
    const reported = await client.callTool({
      name: "report_issue",
      arguments: {
        ...target,
        page_url: "https://example.gov/",
        selector: "div.theme-switcher",
        criterion: "2.1.1",
        description: "The theme switcher is a div with a click handler; Tab never reaches it.",
        reported_by: "pi agent"
      }
    });
    assert.equal(reported.isError, undefined, JSON.stringify(reported.content));
    const issue = reported.structuredContent.reported_issue;
    assert.equal(issue.status, "open");
    assert.equal(issue.criterion, "2.1.1");

    const listed = await client.callTool({ name: "list_review_items", arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2" } });
    assert.deepEqual(listed.structuredContent.reported_issues.map((item) => item.id), [issue.id]);

    const fixed = await client.callTool({
      name: "update_reported_issue",
      arguments: { id: issue.id, status: "fixed", note: "Now a <button>.", updated_by: "pi agent" }
    });
    assert.equal(fixed.structuredContent.reported_issue.status, "fixed");

    const bad = await client.callTool({ name: "report_issue", arguments: { ...target, page_url: "https://example.gov/", criterion: "9.9", description: "x", reported_by: "pi" } });
    assert.equal(bad.isError, true);
  });
});

test("the compliance report lists issues people and agents reported, and counts the hints", async () => {
  await withMcp(async ({ client }) => {
    const target = { site_key: "example-gov", environment: "prod", branch: "main" };
    await client.callTool({
      name: "report_issue",
      arguments: { ...target, page_url: "https://example.gov/", criterion: "2.4.1", description: "No skip link on any page.", reported_by: "pi agent" }
    });
    const report = await client.callTool({ name: "get_compliance_report", arguments: target });
    assert.equal(report.isError, undefined, JSON.stringify(report.content));
    const issues = report.structuredContent.reported_issues;
    assert.equal(issues.length, 1);
    assert.equal(issues[0].criterion, "2.4.1");
    assert.equal(issues[0].reported_by, "pi agent");
    assert.equal(issues[0].status, "open");
    assert.deepEqual(Object.keys(report.structuredContent.hints).sort(), ["advisory", "keyboard"]);
  });
});

test("a reported issue is listed on the site's latest run, not on scans that finished before it was reported", async () => {
  await withMcp(async ({ client }) => {
    await client.callTool({
      name: "report_issue",
      arguments: { site_key: "example-gov", environment: "prod", branch: "main", page_url: "https://example.gov/", criterion: "2.4.1", description: "No skip link on any page.", reported_by: "pi agent" }
    });
    const latest = await client.callTool({ name: "list_review_items", arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2" } });
    const older = await client.callTool({ name: "list_review_items", arguments: { scan_run_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" } });
    assert.equal(latest.structuredContent.reported_issues.length, 1);
    assert.equal(older.structuredContent.reported_issues.length, 0);
  });
});

test("list_review_items gives each linked PDF what veraPDF found, and the tool says a person still checks it", async () => {
  const runId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  await withMcp(async ({ client }) => {
    const tools = await client.listTools();
    const tool = tools.tools.find((item) => item.name === "list_review_items");
    assert.match(tool.description, /veraPDF/);
    assert.match(tool.description, /reading order/);
    const listed = await client.callTool({ name: "list_review_items", arguments: { scan_run_id: runId } });
    assert.equal(listed.isError, undefined, JSON.stringify(listed.content));
    const [pdf, docx] = listed.structuredContent.documents;
    assert.equal(pdf.machine_check.state, "failed");
    assert.equal(pdf.machine_check.failed_rules, 2);
    assert.equal(docx.machine_check, null);
  }, {
    repositoryOptions: {
      state: {
        documents: [
          { scanRunId: runId, url: "https://example.gov/a.pdf", type: "pdf", linkedFrom: ["https://example.gov/"],
            machineCheck: { tool: "veraPDF", profile: "PDF/UA-1", state: "failed", failed_rules: 2, note: "veraPDF found 2 PDF/UA-1 rules failing." } },
          { scanRunId: runId, url: "https://example.gov/b.docx", type: "docx", linkedFrom: ["https://example.gov/"] }
        ]
      }
    }
  });
});

test("an agent's own review is recorded as an agent's, with its model; a person's check says person", async () => {
  await withMcp(async ({ client }) => {
    const identity = { site_key: "example-gov", environment: "prod", branch: "main" };
    const own = await client.callTool({
      name: "record_manual_review",
      arguments: { ...identity, subject: "check:keyboard", result: "passes", note: "Tabbed through every page", recorded_by: "Sam Ortiz", model: "vision-model-1" }
    });
    assert.equal(own.isError, undefined, JSON.stringify(own.content));
    assert.equal(own.structuredContent.manual_review.checked_by, "agent");
    assert.equal(own.structuredContent.manual_review.model, "vision-model-1");
    const relayed = await client.callTool({
      name: "record_manual_review",
      arguments: { ...identity, subject: "check:focus", result: "passes", recorded_by: "Sam Ortiz", checked_by: "person" }
    });
    assert.equal(relayed.structuredContent.manual_review.checked_by, "person");
  });
});


test("an agent is handed one packet at a time, with its pictures, and always reaches the end", async () => {
  const run = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const packet = (n, over) => ({
    id: `99999999-9999-4999-8999-99999999999${n}`, scan_run_id: run, check_id: "focus", page_url: `https://example.gov/${n}`, position: n,
    facts: { stops: [] }, images: [{ id: `88888888-8888-4888-8888-88888888888${n}`, image: "/9j/" }], ...over
  });
  const reviewPackets = [packet(1), packet(2), packet(3, { not_captured: "The page moved.", images: [] })];
  await withMcp(async ({ client }) => {
    const next = async (args = {}) => client.callTool({ name: "get_next_review_packet", arguments: { scan_run_id: run, ...args } });
    const first = await next();
    assert.equal(first.isError, undefined, JSON.stringify(first.content));
    assert.equal(first.structuredContent.packet.page_url, "https://example.gov/1");
    assert.match(first.structuredContent.packet.question, /Tab/);
    assert.equal(first.content.filter((item) => item.type === "image").length, 1);

    const bare = await client.callTool({ name: "record_packet_verdict", arguments: { packet_id: first.structuredContent.packet.id, verdict: "problem", reason: "" } });
    assert.equal(bare.isError, true, "a verdict says what was seen");
    const judged = await client.callTool({ name: "record_packet_verdict", arguments: { packet_id: first.structuredContent.packet.id, verdict: "problem", reason: "Row 2 looks the same", model: "m1" } });
    assert.equal(judged.structuredContent.totals.left, 1);

    // An agent that never answers is not handed the same packet for ever.
    assert.equal((await next()).structuredContent.packet.page_url, "https://example.gov/2");
    assert.equal((await next()).structuredContent.packet.page_url, "https://example.gov/2");
    const end = (await next()).structuredContent;
    assert.equal(end.packet, null);
    assert.deepEqual([end.totals.problem, end.totals.unclear, end.totals.not_captured, end.totals.left], [1, 1, 1, 0]);
    assert.match(end.next, /Stop here/);
    assert.equal((await next({ retry_unclear: true })).structuredContent.packet.page_url, "https://example.gov/2");

    const report = (await client.callTool({ name: "get_compliance_report", arguments: { site_key: "example-gov", environment: "prod", branch: "main" } })).structuredContent;
    assert.equal(report.manual_checks.find((check) => check.id === "focus").result, null, "a look at sample pages is not a result for the site");
  }, { repositoryOptions: { state: { reviewPackets } } });
});


test("two agents get different packets, a verdict is not silently replaced, and asking to retry every time still ends", async () => {
  const run = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const reviewPackets = [1, 2].map((n) => ({
    id: `99999999-9999-4999-8999-99999999999${n}`, scan_run_id: run, check_id: "focus", page_url: `https://example.gov/${n}`, position: n, facts: {}, images: []
  }));
  await withMcp(async ({ client }) => {
    const next = async (args = {}) => (await client.callTool({ name: "get_next_review_packet", arguments: { scan_run_id: run, ...args } })).structuredContent.packet;
    const judge = (id, verdict) => client.callTool({ name: "record_packet_verdict", arguments: { packet_id: id, verdict, reason: "Looked" } });
    const [a, b] = [await next(), await next()];
    assert.notEqual(a.id, b.id);
    assert.equal((await judge(a.id, "problem")).isError, undefined);
    assert.equal((await judge(a.id, "no_problem_seen")).isError, true);
    // B is slow: its packet was closed meanwhile, and its answer still counts.
    await next();
    assert.equal(await next(), null);
    assert.equal((await judge(b.id, "unclear")).isError, undefined);
    let given = 0;
    for (let turn = 0; turn < 10; turn += 1) {
      const packet = await next({ retry_unclear: true });
      if (packet == null) break;
      given += 1;
      await judge(packet.id, "unclear");
    }
    assert.equal(given, 1, "each packet is retried once");
  }, { repositoryOptions: { state: { reviewPackets } } });
});
