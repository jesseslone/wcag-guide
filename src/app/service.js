import { packetQuestion } from "../shared/packet-questions.js";
import { createHash, randomUUID } from "node:crypto";

import {
  defaultScannerContext,
  findingDiffStatuses,
  findingSeverities,
  findingSeverityRank,
  findingStatuses,
  findingStatusRank
} from "./constants.js";
import {
  complianceProfiles,
  getComplianceProfile,
  getDefaultComplianceProfile
} from "./compliance-profiles.js";
import { ApiError } from "./errors.js";
import { wcagCriterion, wcagFromRuleTags } from "../shared/wcag-criteria.js";
import { buildComplianceReport, buildPortfolio, defaultTimeZone, renderFindingsCsv } from "./compliance-report.js";
import { manualChecks } from "../shared/manual-checks.js";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
}

function parsePositiveInteger(value, fallback, maximum = null, fieldName = "value") {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ApiError(400, "bad_request", `${fieldName} must be a positive integer`);
  }
  if (maximum !== null && parsed > maximum) {
    throw new ApiError(400, "bad_request", `${fieldName} must be less than or equal to ${maximum}`);
  }
  return parsed;
}

function parseDateTime(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) {
    throw new ApiError(400, "bad_request", `${fieldName} must be a valid date-time`);
  }
  return parsed.toISOString();
}

function optionalEnum(value, allowed, fieldName) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (!allowed.includes(value)) {
    throw new ApiError(400, "bad_request", `${fieldName} is invalid`);
  }
  return value;
}

function requiredEnum(value, allowed, fieldName) {
  const parsed = optionalEnum(value, allowed, fieldName);
  if (!parsed) {
    throw new ApiError(400, "bad_request", `${fieldName} is required`);
  }
  return parsed;
}

function compareStrings(left, right) {
  return String(left ?? "").localeCompare(String(right ?? ""));
}

// Timestamps arrive as Date objects from Postgres and as ISO strings from the
// in-memory store. Compared as text, a Date sorts by weekday name.
function compareTimes(left, right) {
  const toTime = (value) => (value == null ? -Infinity : new Date(value).getTime());
  return toTime(left) - toTime(right);
}

function pathFromNormalizedUrl(normalizedUrl) {
  try {
    return new URL(normalizedUrl).pathname;
  } catch {
    return normalizedUrl;
  }
}

function firstPathPrefix(normalizedUrl) {
  const path = pathFromNormalizedUrl(normalizedUrl);
  if (path === "/") {
    return "/";
  }
  const [segment] = path.split("/").filter(Boolean);
  return segment ? `/${segment}` : "/";
}

const hvtGroupLevels = ["fix_surface_cluster", "component_cluster", "section_cluster"];

function selectorElementType(selector) {
  if (!selector) {
    return "element";
  }

  const matches = selector.toLowerCase().match(/(^|[\s>+~])([a-z][a-z0-9-]*)/g) ?? [];
  const last = matches.at(-1)?.trim().split(/[\s>+~]/).at(-1);
  return last || "element";
}

function selectorSemanticCue(selector) {
  const value = String(selector ?? "").toLowerCase();
  const patterns = [
    ["navigation", /\b(nav|menu|breadcrumb|pagination)\b/],
    ["header", /\b(header|hero|masthead)\b/],
    ["footer", /\bfooter\b/],
    ["button", /\b(btn|button|cta)\b/],
    ["card", /\b(card|tile|panel)\b/],
    ["form", /\b(form|label|input|select|textarea|fieldset)\b/],
    ["table", /\b(table|grid|tbody|thead|td|th)\b/],
    ["badge", /\b(badge|tag|pill)\b/],
    ["link", /\ba\b/]
  ];

  for (const [cue, pattern] of patterns) {
    if (pattern.test(value)) {
      return cue;
    }
  }

  return selectorElementType(selector);
}

function normalizeColorToken(value) {
  if (!value) {
    return null;
  }

  return value.trim().toLowerCase().replace(/\s+/g, "");
}

function parseColorContrastFailureSummary(summary) {
  const value = String(summary ?? "");
  if (!value) {
    return {};
  }

  const foregroundMatch = value.match(/foreground color:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
  const backgroundMatch = value.match(/background color:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i);
  const actualRatioMatch = value.match(/contrast(?: ratio)?(?: of)?\s*([0-9]+(?:\.[0-9]+)?)(?::1)?/i);
  const requiredRatioMatch = value.match(/expected contrast ratio of\s*([0-9]+(?:\.[0-9]+)?):1/i);

  return {
    foreground: normalizeColorToken(foregroundMatch?.[1] ?? null),
    background: normalizeColorToken(backgroundMatch?.[1] ?? null),
    actualRatio: actualRatioMatch?.[1] ?? null,
    requiredRatio: requiredRatioMatch?.[1] ?? null
  };
}

function inferFixSurface(ruleId, semanticCue, affectedPages) {
  if (ruleId === "color-contrast") {
    if (["navigation", "header", "footer", "button", "card", "badge", "table", "form"].includes(semanticCue)) {
      return "shared_component";
    }
    return affectedPages > 1 ? "shared_css_token" : "content_specific";
  }

  if (["page-has-heading-one", "document-title"].includes(ruleId)) {
    return "shared_template";
  }

  if (["link-name", "button-name", "label", "image-alt"].includes(ruleId)) {
    return affectedPages > 1 ? "shared_component" : "content_specific";
  }

  return affectedPages > 1 ? "shared_component" : "unknown";
}

function fixSurfaceFirstLook({ ruleId, semanticCue, pathPrefix, contrast }) {
  const scope = pathPrefix && pathPrefix !== "/"
    ? `in the ${pathPrefix} section`
    : "across the shared site styles";

  if (ruleId === "color-contrast") {
    const colorLabel = contrast.foreground && contrast.background
      ? ` using ${contrast.foreground} on ${contrast.background}`
      : "";

    switch (semanticCue) {
      case "navigation":
        return `Check shared navigation link styles${colorLabel} ${scope}.`;
      case "header":
      case "footer":
      case "card":
      case "button":
      case "badge":
      case "table":
      case "form":
        return `Check the shared ${semanticCue} styles${colorLabel} ${scope}.`;
      default:
        return `Check the shared text/link color tokens${colorLabel} ${scope}.`;
    }
  }

  if (["page-has-heading-one", "document-title"].includes(ruleId)) {
    return "Check the page template or route-level metadata before editing individual pages.";
  }

  if (["link-name", "button-name", "label", "image-alt"].includes(ruleId)) {
    return "Check the reusable component or CMS field that renders this control before fixing pages one by one.";
  }

  return "Check for a shared template, component, or style token before making page-level fixes.";
}

function buildFixSurfaceCluster(record) {
  const pathPrefix = firstPathPrefix(record.latestInstance.normalizedUrl);
  const semanticCue = selectorSemanticCue(record.latestInstance.selector);

  if (record.finding.ruleId === "color-contrast") {
    const contrast = parseColorContrastFailureSummary(record.latestInstance.failureSummary);
    const colorSignature = contrast.foreground && contrast.background
      ? `${contrast.foreground} on ${contrast.background}`
      : contrast.requiredRatio
        ? `below ${contrast.requiredRatio}:1`
        : "contrast issue";

    return {
      pathPrefix,
      normalizedSelector: `${semanticCue} | ${colorSignature}`,
      semanticCue,
      contrast
    };
  }

  return {
    pathPrefix,
    normalizedSelector: `${semanticCue} | ${record.finding.ruleId}`,
    semanticCue,
    contrast: {}
  };
}

function normalizeScanTarget(scanTarget) {
  if (!isObject(scanTarget)) {
    throw new ApiError(400, "bad_request", "scan_target is required: send scan_target: { site_key, environment, branch, base_url }");
  }

  for (const fieldName of ["site_key", "environment", "branch", "base_url"]) {
    if (typeof scanTarget[fieldName] !== "string" || scanTarget[fieldName].trim() === "") {
      throw new ApiError(400, "bad_request", `scan_target.${fieldName} is required`);
    }
  }

  try {
    new URL(scanTarget.base_url);
  } catch {
    throw new ApiError(400, "bad_request", "scan_target.base_url must be a valid URI");
  }

  return {
    site_key: scanTarget.site_key,
    environment: scanTarget.environment,
    branch: scanTarget.branch,
    base_url: scanTarget.base_url
  };
}

function normalizeScanTargetIdentity(scanTarget) {
  if (!isObject(scanTarget)) {
    throw new ApiError(400, "bad_request", "scan_target is required: send scan_target: { site_key, environment, branch, base_url }");
  }

  for (const fieldName of ["site_key", "environment", "branch"]) {
    if (typeof scanTarget[fieldName] !== "string" || scanTarget[fieldName].trim() === "") {
      throw new ApiError(400, "bad_request", `scan_target.${fieldName} is required`);
    }
  }

  return {
    site_key: scanTarget.site_key,
    environment: scanTarget.environment,
    branch: scanTarget.branch
  };
}

function normalizeScanOptions(input, defaults) {
  if (input !== undefined && !isObject(input)) {
    throw new ApiError(400, "bad_request", "scan_options must be an object");
  }

  const normalized = {
    ...defaults,
    ...(input ?? {})
  };

  for (const key of ["max_pages", "max_depth", "concurrency", "retries"]) {
    if (!Number.isInteger(normalized[key])) {
      throw new ApiError(400, "bad_request", `${key} must be an integer`);
    }
  }

  if (normalized.max_pages < 1 || normalized.max_pages > 5000) {
    throw new ApiError(400, "bad_request", "max_pages must be between 1 and 5000");
  }
  if (normalized.max_depth < 0 || normalized.max_depth > 20) {
    throw new ApiError(400, "bad_request", "max_depth must be between 0 and 20");
  }
  if (normalized.concurrency < 1 || normalized.concurrency > 20) {
    throw new ApiError(400, "bad_request", "concurrency must be between 1 and 20");
  }
  if (normalized.retries < 0 || normalized.retries > 5) {
    throw new ApiError(400, "bad_request", "retries must be between 0 and 5");
  }

  if (normalized.dark_mode !== undefined && typeof normalized.dark_mode !== "boolean") {
    throw new ApiError(400, "bad_request", "dark_mode must be true or false");
  }

  if (normalized.check_pdfs !== undefined && typeof normalized.check_pdfs !== "boolean") {
    throw new ApiError(400, "bad_request", "check_pdfs must be true or false");
  }

  if (normalized.review_packets !== undefined && typeof normalized.review_packets !== "boolean") {
    throw new ApiError(400, "bad_request", "review_packets must be true or false");
  }

  for (const key of ["path_allowlist", "path_denylist", "query_param_allowlist"]) {
    if (!Array.isArray(normalized[key])) {
      throw new ApiError(400, "bad_request", `${key} must be an array`);
    }
  }

  return normalized;
}

function normalizeReason(reason) {
  if (reason === undefined) {
    return null;
  }
  if (typeof reason !== "string" || reason.length > 512) {
    throw new ApiError(400, "bad_request", "reason must be a string up to 512 characters");
  }
  return reason;
}

function paginate(items, page, pageSize) {
  const offset = (page - 1) * pageSize;
  return {
    items: items.slice(offset, offset + pageSize),
    total: items.length
  };
}

function mapScanTarget(scanTarget) {
  return {
    site_key: scanTarget.siteKey,
    environment: scanTarget.environment,
    branch: scanTarget.branch,
    base_url: scanTarget.baseUrl,
    rescan_every_days: scanTarget.rescanEveryDays ?? null
  };
}

function mapComplianceProfile(profile) {
  return {
    id: profile.id,
    label: profile.label,
    version: profile.version,
    standard_target: profile.standardTarget,
    axe_tags: profile.axeTags,
    is_default: profile.isDefault
  };
}

function mapRuleMetadata(ruleMetadata) {
  if (!ruleMetadata) {
    return undefined;
  }

  return {
    rule_id: ruleMetadata.ruleId,
    rule_help: ruleMetadata.ruleHelp,
    rule_description: ruleMetadata.ruleDescription,
    rule_help_url: ruleMetadata.ruleHelpUrl,
    rule_tags: ruleMetadata.ruleTags ?? [],
    wcag: wcagFromRuleTags(ruleMetadata.ruleTags ?? [])
  };
}

// Where the attended worker's live browser (noVNC) is served, linked from
// active runs in the dashboard. Unset when the worker runs headless.
function liveBrowserUrlFor(state) {
  const url = process.env.LIVE_BROWSER_URL;
  return url && (state === "queued" || state === "running") ? url : null;
}

function mapScanRun(runRecord) {
  return {
    id: runRecord.run.id,
    scan_target: mapScanTarget(runRecord.scanTarget),
    compliance_profile: mapComplianceProfile(runRecord.run.complianceProfile ?? getDefaultComplianceProfile()),
    mode: runRecord.run.mode,
    state: runRecord.run.state,
    reason: runRecord.run.reason,
    attention: runRecord.run.attention ?? null,
    live_browser_url: liveBrowserUrlFor(runRecord.run.state),
    cancel_requested: Boolean(runRecord.run.cancelRequestedAt),
    outcome: {
      failure_reason: runRecord.run.failureReason ?? null,
      stop_reason: runRecord.run.stopReason ?? null,
      pages_failed: runRecord.run.pagesFailed ?? [],
      pages_skipped_by_robots: runRecord.run.pagesSkippedByRobots ?? [],
      pages_missing_styles: runRecord.run.pagesMissingStyles ?? [],
      pages_lost_text: runRecord.run.pagesLostText ?? [],
      broken_links: runRecord.run.brokenLinks ?? [],
      sitemap_urls: runRecord.run.sitemapUrls ?? 0,
      // Runs before the worker reported its limit still show it: a scan
      // that checked as many pages as allowed probably left some.
      page_limit_reached: /^Stopped at the \d+-page limit/.test(runRecord.run.stopReason ?? "")
        || (runRecord.run.mode !== "page" && runRecord.run.pagesScanned >= (runRecord.run.scanOptions?.max_pages ?? Infinity))
    },
    scan_options: runRecord.run.scanOptions,
    started_at: runRecord.run.startedAt,
    completed_at: runRecord.run.completedAt,
    summary: {
      pages_scanned: runRecord.run.pagesScanned,
      findings_total: runRecord.run.findingsTotal,
      new_count: runRecord.run.newCount,
      resolved_count: runRecord.run.resolvedCount,
      persistent_count: runRecord.run.persistentCount
    },
    last_page_url: runRecord.run.lastPageUrl ?? null,
    scanner_context: {
      ...defaultScannerContext,
      ...runRecord.run.scannerContext
    }
  };
}

// One row per element that fails the same way on many pages: a shared
// header or footer, say. Kept in sort order; repeat_count says how many
// pages share it.
function collapseRepeats(findings) {
  const rows = new Map();
  for (const finding of findings) {
    const key = [finding.rule_id, finding.latest_instance.selector, finding.severity, finding.status, finding.diff_status].join("\u0000");
    const row = rows.get(key);
    if (row) {
      row.repeat_count += 1;
    } else {
      rows.set(key, { ...finding, repeat_count: 1 });
    }
  }
  return [...rows.values()];
}

function mapFinding(record, diffStatus) {
  const finding = {
    id: record.finding.id,
    fingerprint: record.finding.fingerprint,
    rule_id: record.finding.ruleId,
    severity: record.finding.severity,
    status: record.finding.status,
    ignore_expires_at: record.finding.ignoreExpiresAt,
    ignore_kind: record.finding.status === "ignored" ? (record.finding.ignoreExpiresAt ? "accepted" : "false_positive") : null,
    scan_target: record.scanTarget ? mapScanTarget(record.scanTarget) : undefined,
    latest_instance: {
      id: record.latestInstance.id,
      scan_run_id: record.latestInstance.scanRunId,
      page_url: record.latestInstance.pageUrl,
      normalized_url: record.latestInstance.normalizedUrl,
      selector: record.latestInstance.selector,
      snippet: record.latestInstance.snippet ?? "",
      failure_summary: record.latestInstance.failureSummary ?? null,
      detected_at: record.latestInstance.detectedAt
    }
  };

  if (record.finding.ruleMetadata) {
    finding.rule_metadata = mapRuleMetadata(record.finding.ruleMetadata);
  }

  if (diffStatus) {
    finding.diff_status = diffStatus;
  }

  return finding;
}

function mapStatusEvent(event) {
  return {
    id: event.id,
    previous_status: event.previousStatus,
    new_status: event.newStatus,
    note: event.note,
    ignore_expires_at: event.ignoreExpiresAt,
    changed_by: event.changedBy,
    changed_at: event.changedAt,
    scan_run_id: event.scanRunId ?? null
  };
}

// A name someone answers for: a first and last name, or an email. There are
// no accounts, so this is the whole check; the report says names are not
// verified.
export function isPersonName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) {
    return true;
  }
  // Two words of at least two letters: "Jo Li" and "Pat J Kim", not "Al B".
  const words = name.split(/\s+/).filter((word) => (word.match(/\p{L}/gu) ?? []).length >= 2);
  return words.length >= 2;
}

function mapReportedIssue(issue) {
  const criterion = wcagCriterion(issue.criterion);
  return {
    id: issue.id, page_url: issue.pageUrl, selector: issue.selector ?? null,
    criterion: issue.criterion, criterion_name: criterion?.name ?? null, level: criterion?.level ?? null,
    description: issue.description, reported_by: issue.reportedBy, status: issue.status,
    note: issue.note ?? null, updated_by: issue.updatedBy ?? null,
    created_at: issue.createdAt, updated_at: issue.updatedAt
  };
}

const GIVEN_UP = "Given out twice with no answer.";

function mapReviewPacket(row) {
  return {
    id: row.id, check_id: row.check_id, page_url: row.page_url, ...packetQuestion(row.check_id),
    facts: row.facts ?? {}, not_captured: row.not_captured ?? null,
    image_urls: row.image_ids.map((id) => `/packet-images/${id}.jpg`),
    verdict: row.verdict ?? null, reason: row.reason ?? null, model: row.model ?? null, recorded_by: row.recorded_by ?? null,
    judged_at: row.judged_at ? new Date(row.judged_at).toISOString() : null
  };
}

function packetTotals(packets) {
  const count = (test) => packets.filter(test).length;
  return {
    packets: packets.length,
    pages: new Set(packets.map((packet) => packet.page_url)).size,
    problem: count((packet) => packet.verdict === "problem"),
    no_problem_seen: count((packet) => packet.verdict === "no_problem_seen"),
    unclear: count((packet) => packet.verdict === "unclear"),
    not_captured: count((packet) => packet.not_captured != null),
    left: count((packet) => packet.verdict == null && packet.not_captured == null)
  };
}

function personReviewed() {
  return new ApiError(409, "conflict", "a person recorded this result; an agent cannot replace or clear it. Tell the person what you found, or use report_issue.");
}

function mapManualReview(review) {
  return {
    subject: review.subject, result: review.result, note: review.note ?? null,
    recorded_at: review.recordedAt, recorded_by: review.recordedBy ?? null,
    checked_by: review.checkedBy ?? "person", model: review.model ?? null,
    ...(review.covers ? { covered_count: review.covers.length } : {})
  };
}

// An element axe could not decide, as a key a later scan can be compared on.
function reviewItemKey(item) {
  return `${item.pageUrl} ${item.selector}`;
}

// One element's own result, apart from its rule's: element:<rule> <page> <selector>.
function elementSubject(item) {
  return `element:${item.ruleId} ${reviewItemKey(item)}`;
}

function elementResults(reviews, ruleId) {
  const counts = { passes: 0, fails: 0, not_applicable: 0 };
  for (const review of reviews) {
    if (review.subject.startsWith(`element:${ruleId} `) && counts[review.result] !== undefined) {
      counts[review.result] += 1;
    }
  }
  return counts;
}

// How many of these elements a recorded result did not cover. Null when the
// result was recorded before results kept what they covered.
function recheckCount(review, items) {
  if (!review?.covers) {
    return null;
  }
  const covered = new Set(review.covers);
  return new Set(items.map(reviewItemKey).filter((key) => !covered.has(key))).size;
}

// Whether a resolved finding's fix was confirmed by a scan, or only claimed
// by a person. events: newest first. Null unless the finding is resolved.
export function verificationFrom(status, events) {
  if (status !== "resolved") {
    return null;
  }
  const latest = events[0];
  if (latest?.changedBy === "scanner" && latest.newStatus === "resolved") {
    return { state: "confirmed", confirmed_by_run_id: latest.scanRunId ?? null, confirmed_at: latest.changedAt };
  }
  return { state: "claimed", confirmed_by_run_id: null, confirmed_at: null };
}

function createHvtGroupId({ groupLevel, ruleId, normalizedSelector, pathPrefix }) {
  const version = groupLevel === "fix_surface_cluster" ? "hvt-v2" : "hvt-v1";
  return createHash("sha256")
    .update([version, groupLevel, ruleId, normalizedSelector, pathPrefix ?? ""].join("|"))
    .digest("hex");
}

function mapHvtGroup(group) {
  return {
    group_id: group.groupId,
    group_level: group.groupLevel,
    rule_id: group.ruleId,
    normalized_selector: group.normalizedSelector,
    path_prefix: group.pathPrefix ?? null,
    highest_severity: group.highestSeverity,
    finding_count: group.findingCount,
    finding_ids: [...group.findingIds],
    status_counts: group.statusCounts,
    ignored_finding_ids: group.ignoredIds,
    resolved_finding_ids: group.resolvedIds,
    affected_pages: group.affectedPages,
    page_urls: [...group.pageUrls],
    affected_runs: group.affectedRuns,
    sample_urls: group.sampleUrls,
    sample_selectors: group.sampleSelectors,
    representative_snippet: group.representativeSnippet ?? null,
    last_seen_at: group.lastSeenAt,
    likely_fix_surface: group.likelyFixSurface ?? null,
    suggested_first_look: group.suggestedFirstLook ?? null,
    rule_metadata: group.ruleMetadata ? mapRuleMetadata(group.ruleMetadata) : null
  };
}

function buildHvtGroups({ runFindings, findingInstances, groupLevel }) {
  const groups = new Map();

  for (const record of runFindings) {
    const instances = findingInstances.filter((instance) => instance.findingId === record.finding.id);
    const fixSurfaceCluster = groupLevel === "fix_surface_cluster"
      ? buildFixSurfaceCluster(record)
      : null;
    const pathPrefix = groupLevel === "section_cluster"
      ? firstPathPrefix(record.latestInstance.normalizedUrl)
      : groupLevel === "fix_surface_cluster"
        ? fixSurfaceCluster.pathPrefix
        : null;
    const normalizedSelector = fixSurfaceCluster?.normalizedSelector ?? record.latestInstance.selector;
    const semanticCue = fixSurfaceCluster?.semanticCue ?? selectorSemanticCue(record.latestInstance.selector);
    const contrast = fixSurfaceCluster?.contrast ?? {};
    const key = [groupLevel, record.finding.ruleId, normalizedSelector, pathPrefix ?? ""].join("|");
    const existing = groups.get(key) ?? {
      groupId: createHvtGroupId({
        groupLevel,
        ruleId: record.finding.ruleId,
        normalizedSelector,
        pathPrefix
      }),
      groupLevel,
      ruleId: record.finding.ruleId,
      normalizedSelector,
      pathPrefix,
      highestSeverity: record.finding.severity,
      findingIds: new Set(),
      statusCounts: {},
      ignoredIds: [],
      resolvedIds: [],
      pageUrls: new Set(),
      runIds: new Set(),
      sampleUrls: [],
      sampleSelectors: [],
      representativeSnippet: null,
      lastSeenAt: record.latestInstance.detectedAt,
      ruleMetadata: record.finding.ruleMetadata ?? null,
      semanticCue,
      contrast,
      likelyFixSurface: null,
      suggestedFirstLook: null
    };

    if (!existing.findingIds.has(record.finding.id)) {
      existing.statusCounts[record.finding.status] = (existing.statusCounts[record.finding.status] ?? 0) + 1;
      if (record.finding.status === "ignored") {
        existing.ignoredIds.push(record.finding.id);
      }
      if (record.finding.status === "resolved") {
        existing.resolvedIds.push(record.finding.id);
      }
    }
    existing.findingIds.add(record.finding.id);

    for (const instance of instances) {
      const instancePathPrefix = firstPathPrefix(instance.normalizedUrl);
      if ((groupLevel === "section_cluster" || groupLevel === "fix_surface_cluster") && instancePathPrefix !== pathPrefix) {
        continue;
      }

      existing.pageUrls.add(instance.normalizedUrl);
      existing.runIds.add(instance.scanRunId);

      if (existing.sampleUrls.length < 5 && !existing.sampleUrls.includes(instance.pageUrl)) {
        existing.sampleUrls.push(instance.pageUrl);
      }
      if (existing.sampleSelectors.length < 5 && !existing.sampleSelectors.includes(instance.selector)) {
        existing.sampleSelectors.push(instance.selector);
      }
      if (!existing.representativeSnippet && instance.snippet) {
        existing.representativeSnippet = instance.snippet;
      }
      if (findingSeverityRank[record.finding.severity] < findingSeverityRank[existing.highestSeverity]) {
        existing.highestSeverity = record.finding.severity;
      }
      if (instance.detectedAt > existing.lastSeenAt) {
        existing.lastSeenAt = instance.detectedAt;
      }
    }

    groups.set(key, existing);
  }

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      findingCount: group.findingIds.size,
      affectedPages: group.pageUrls.size,
      affectedRuns: group.runIds.size,
      likelyFixSurface: inferFixSurface(group.ruleId, group.semanticCue, group.pageUrls.size),
      suggestedFirstLook: fixSurfaceFirstLook({
        ruleId: group.ruleId,
        semanticCue: group.semanticCue,
        pathPrefix: group.pathPrefix,
        contrast: group.contrast
      })
    }))
    // What Title II requires first, then the fix that clears the most
    // findings; severity breaks ties.
    .sort((left, right) => {
      const required = (group) => (group.ruleMetadata && !wcagFromRuleTags(group.ruleMetadata.ruleTags ?? [])?.title_ii_required ? 1 : 0);
      if (required(left) !== required(right)) {
        return required(left) - required(right);
      }
      if (right.findingCount !== left.findingCount) {
        return right.findingCount - left.findingCount;
      }
      const severityCompare = findingSeverityRank[left.highestSeverity] - findingSeverityRank[right.highestSeverity];
      if (severityCompare !== 0) {
        return severityCompare;
      }
      if (right.affectedPages !== left.affectedPages) {
        return right.affectedPages - left.affectedPages;
      }
      return compareStrings(left.groupId, right.groupId);
    });
}

function compareRuns(left, right, sortBy, sortOrder) {
  const direction = sortOrder === "asc" ? 1 : -1;
  let compare;

  switch (sortBy) {
    case "completed_at":
      compare = compareTimes(left.run.completedAt, right.run.completedAt);
      break;
    case "started_at":
    default:
      compare = compareTimes(left.run.startedAt, right.run.startedAt);
      break;
  }

  if (compare === 0) {
    compare = compareStrings(left.run.id, right.run.id);
  }

  return compare * direction;
}

function compareScanTargets(left, right) {
  return (
    compareStrings(left.site_key, right.site_key) ||
    compareStrings(left.environment, right.environment) ||
    compareStrings(left.branch, right.branch) ||
    compareStrings(left.base_url, right.base_url)
  );
}

function compareFindings(left, right, sortBy, sortOrder) {
  const direction = sortOrder === "asc" ? 1 : -1;
  let compare;

  switch (sortBy) {
    case "rule_id":
      compare = compareStrings(left.rule_id, right.rule_id);
      break;
    case "status":
      compare = findingStatusRank[left.status] - findingStatusRank[right.status];
      break;
    case "started_at":
    case "completed_at":
      compare = compareTimes(left.latest_instance.detected_at, right.latest_instance.detected_at);
      break;
    case "severity":
    default:
      // Descending severity means most severe first; the rank counts up from critical.
      compare = findingSeverityRank[right.severity] - findingSeverityRank[left.severity];
      break;
  }

  // Ties keep one stable order whichever way the list is sorted.
  return compare * direction || compareStrings(left.id, right.id);
}

function ensureFindingMatchesFilters(finding, query) {
  const status = optionalEnum(query.status, findingStatuses, "status");
  const severity = optionalEnum(query.severity, findingSeverities, "severity");

  if (status && finding.status !== status) {
    return false;
  }
  if (severity && finding.severity !== severity) {
    return false;
  }
  if (query.rule_id && finding.rule_id !== query.rule_id) {
    return false;
  }
  if (query.path_prefix) {
    const path = pathFromNormalizedUrl(finding.latest_instance.normalized_url);
    if (!path.startsWith(query.path_prefix)) {
      return false;
    }
  }
  return true;
}

export class BackendService {
  constructor({ repository, scanOptionsDefaults, scannerContext, now = () => new Date(), timeZone = defaultTimeZone() }) {
    this.timeZone = timeZone;
    this.repository = repository;
    this.scanOptionsDefaults = scanOptionsDefaults;
    this.scannerContext = {
      ...defaultScannerContext,
      ...scannerContext
    };
    this.now = now;
  }

  async listComplianceProfiles() {
    return {
      default_profile_id: getDefaultComplianceProfile().id,
      items: complianceProfiles.map(mapComplianceProfile)
    };
  }

  async listScanTargets(query) {
    const page = parsePositiveInteger(query.page, 1, null, "page");
    const pageSize = parsePositiveInteger(query.page_size, 50, 200, "page_size");
    const targets = await this.listAllScanTargets(query);
    const paged = paginate(targets, page, pageSize);

    return {
      items: paged.items,
      page,
      page_size: pageSize,
      total: paged.total
    };
  }

  async listAllScanTargets(query = {}) {
    const targets = await this.repository.listScanTargets({
      siteKey: query.site_key,
      environment: query.environment,
      branch: query.branch
    });

    return targets.map(mapScanTarget).sort(compareScanTargets);
  }

  async upsertScanTarget(body) {
    if (!isObject(body)) {
      throw new ApiError(400, "bad_request", "request body must be a JSON object");
    }

    const target = await this.repository.upsertScanTarget(normalizeScanTarget(body.scan_target ?? body));
    return {
      scan_target: mapScanTarget(target)
    };
  }

  async setManualReview(body) {
    if (!isObject(body)) {
      throw new ApiError(400, "bad_request", "request body must be a JSON object");
    }
    const identity = normalizeScanTargetIdentity(body);
    if (typeof body.subject !== "string" || !/^(check|document|undecided|element):.+/.test(body.subject)) {
      throw new ApiError(400, "bad_request", "subject must be check:<id>, document:<url>, undecided:<rule> or element:<rule> <page url> <selector>");
    }
    if (body.result !== null && !["passes", "fails", "not_applicable"].includes(body.result)) {
      throw new ApiError(400, "bad_request", "result must be passes, fails, not_applicable, or null to clear it");
    }
    if (body.result !== null && !isPersonName(body.recorded_by)) {
      throw new ApiError(400, "bad_request", "a manual result needs recorded_by: the name of who checked, as a first and last name or an email");
    }
    // Never assumed: an agent calling the API directly once passed for a person.
    if (body.result !== null && body.checked_by === undefined) {
      throw new ApiError(400, "bad_request", "a manual result needs checked_by: person or agent");
    }
    const checkedBy = body.checked_by ?? "agent";
    if (!["person", "agent"].includes(checkedBy)) {
      throw new ApiError(400, "bad_request", "checked_by must be person or agent");
    }
    if (body.model !== undefined && body.model !== null && typeof body.model !== "string") {
      throw new ApiError(400, "bad_request", "model must be a string");
    }
    const target = await this.findScanTargetRecord(identity);
    if (body.result === null) {
      if (!await this.repository.deleteManualReview(target.id, body.subject, { checkedBy })) {
        throw personReviewed();
      }
      return { manual_review: null };
    }
    const hasNote = typeof body.note === "string" && body.note.trim() !== "";
    if (body.result === "fails" && !hasNote) {
      throw new ApiError(400, "bad_request", "a failing result needs a note saying what fails");
    }
    const undecidedRule = body.subject.startsWith("undecided:") ? body.subject.slice("undecided:".length) : null;
    if (undecidedRule && body.result === "passes" && !hasNote) {
      throw new ApiError(400, "bad_request", "a passing result for what axe could not decide needs a note saying what was checked");
    }
    const review = {
      subject: body.subject,
      result: body.result,
      note: typeof body.note === "string" && body.note.trim() !== "" ? body.note.trim() : null,
      recordedAt: this.now().toISOString(),
      recordedBy: typeof body.recorded_by === "string" && body.recorded_by.trim() !== "" ? body.recorded_by.trim().slice(0, 120) : null,
      checkedBy,
      model: checkedBy === "agent" && typeof body.model === "string" && body.model.trim() !== "" ? body.model.trim().slice(0, 120) : null,
      covers: undecidedRule ? await this.undecidedCovers(target, undecidedRule, body.scan_run_id) : null
    };
    if (!await this.repository.setManualReview(target.id, review)) {
      throw personReviewed();
    }
    return { manual_review: mapManualReview(review) };
  }

  // A problem an agent or a person found that the scanner did not. It stays
  // open, and listed with the review items, until someone marks it fixed.
  async reportIssue(body) {
    if (!isObject(body)) {
      throw new ApiError(400, "bad_request", "request body must be a JSON object");
    }
    const identity = normalizeScanTargetIdentity(body);
    const text = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
    const pageUrl = text(body.page_url);
    if (!pageUrl || !/^https?:\/\//.test(pageUrl)) {
      throw new ApiError(400, "bad_request", "page_url must be the http(s) address of the page");
    }
    const criterion = wcagCriterion(text(body.criterion) ?? "");
    if (!criterion) {
      throw new ApiError(400, "bad_request", "criterion must be a WCAG success criterion number, like 2.1.1");
    }
    const description = text(body.description);
    if (!description || description.length < 10) {
      throw new ApiError(400, "bad_request", "description must say what is wrong, in at least 10 characters");
    }
    const reportedBy = text(body.reported_by);
    if (!reportedBy) {
      throw new ApiError(400, "bad_request", "reported_by must name who found it: a person, or the agent");
    }
    const target = await this.findScanTargetRecord(identity);
    const issue = await this.repository.createReportedIssue(target.id, {
      pageUrl, selector: text(body.selector), criterion: criterion.id, description: description.slice(0, 2000),
      reportedBy: reportedBy.slice(0, 120), createdAt: this.now().toISOString()
    });
    return { reported_issue: mapReportedIssue(issue) };
  }

  // Issues belong on the site's latest run and on runs that ended after they
  // were reported: an older scan predates them and cannot vouch for them.
  async reportedIssuesForRun(run) {
    const issues = await this.repository.listReportedIssues(run.scanTarget.id);
    if (issues.length === 0) {
      return [];
    }
    const { site_key: siteKey, environment, branch } = { site_key: run.scanTarget.siteKey, environment: run.scanTarget.environment, branch: run.scanTarget.branch };
    const runs = await this.listAllScanRuns({ site_key: siteKey, environment, branch });
    const ended = (item) => item.completed_at ?? item.started_at ?? item.created_at ?? null;
    const latest = runs.filter((item) => item.state === "completed").sort((a, b) => String(ended(b)).localeCompare(String(ended(a))))[0];
    const runEnd = run.run.completedAt ?? null;
    return issues
      .filter((issue) => latest?.id === run.run.id || runEnd == null || runEnd >= issue.createdAt)
      .map(mapReportedIssue);
  }

  async updateReportedIssue(body) {
    if (!isObject(body) || !isUuid(body.id)) {
      throw new ApiError(400, "bad_request", "id must be the UUID of a reported issue");
    }
    if (!["open", "fixed", "not_an_issue"].includes(body.status)) {
      throw new ApiError(400, "bad_request", "status must be open, fixed or not_an_issue");
    }
    const updatedBy = typeof body.updated_by === "string" && body.updated_by.trim() !== "" ? body.updated_by.trim().slice(0, 120) : null;
    if (!updatedBy) {
      throw new ApiError(400, "bad_request", "updated_by must name who changed it");
    }
    const note = typeof body.note === "string" && body.note.trim() !== "" ? body.note.trim().slice(0, 2000) : null;
    if (body.status === "not_an_issue" && !note) {
      throw new ApiError(400, "bad_request", "not_an_issue needs a note saying why");
    }
    const issue = await this.repository.updateReportedIssue(body.id, {
      status: body.status, note, updatedBy, updatedAt: this.now().toISOString()
    });
    if (!issue) {
      throw new ApiError(404, "not_found", "no reported issue has that id");
    }
    return { reported_issue: mapReportedIssue(issue) };
  }

  // The elements a result for an undecided rule covers: those the person was
  // looking at (scan_run_id), or else those the site's latest full scan lists.
  async undecidedCovers(target, ruleId, scanRunId) {
    let runId = null;
    if (isUuid(scanRunId)) {
      const run = await this.repository.getScanRun(scanRunId);
      if (run?.scanTarget.id === target.id) {
        runId = scanRunId;
      }
    }
    runId ??= (await this.latestFullScanId(target)) ?? null;
    if (!runId) {
      return [];
    }
    const items = (await this.repository.listRunReviewItems(runId)).filter((item) => item.ruleId === ruleId);
    return [...new Set(items.map(reviewItemKey))];
  }

  async latestFullScanId(target) {
    const runs = await this.listAllScanRuns({ site_key: target.siteKey, environment: target.environment, branch: target.branch });
    return runs
      .filter((run) => run.mode === "full" && run.state === "completed")
      .sort((left, right) => String(right.completed_at).localeCompare(String(left.completed_at)))[0]?.id;
  }

  // Names people have recorded on this server, offered back so one person
  // is spelled one way.
  async listPeople() {
    const names = await this.repository.listRecordedNames();
    return { names: [...new Set(names.map((name) => name.trim()).filter(isPersonName))].sort((a, b) => a.localeCompare(b)) };
  }

  async findScanTargetRecord({ site_key: siteKey, environment, branch }) {
    const [target] = await this.repository.listScanTargets({ siteKey, environment, branch });
    if (!target) {
      throw new ApiError(404, "not_found", "scan target not found");
    }
    return target;
  }

  async manualReviewMap(scanTargetId) {
    const reviews = await this.repository.listManualReviews(scanTargetId);
    return Object.fromEntries(reviews.map((review) => [review.subject, mapManualReview(review)]));
  }

  async setRescanSchedule(body) {
    if (!isObject(body)) {
      throw new ApiError(400, "bad_request", "request body must be a JSON object");
    }
    const identity = normalizeScanTargetIdentity(body);
    const days = body.rescan_every_days ?? null;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
      throw new ApiError(400, "bad_request", "rescan_every_days must be a whole number of days from 1 to 365, or null for no schedule");
    }
    const target = await this.repository.setRescanSchedule(identity, days);
    if (!target) {
      throw new ApiError(404, "not_found", "scan target not found");
    }
    return { scan_target: mapScanTarget(target) };
  }

  // Queue a full rescan for each scheduled site whose last full scan started
  // longer ago than its schedule, unless one is already queued or running.
  // Each repeats the last full scan's rule set and options.
  async queueDueRescans() {
    const targets = (await this.listAllScanTargets({})).filter((target) => target.rescan_every_days);
    const queued = [];
    for (const target of targets) {
      const identity = { site_key: target.site_key, environment: target.environment, branch: target.branch };
      const fullRuns = (await this.listAllScanRuns(identity)).filter((run) => run.mode === "full");
      if (fullRuns.some((run) => run.state === "queued" || run.state === "running")) {
        continue;
      }
      const last = fullRuns.sort((left, right) => new Date(right.started_at ?? 0) - new Date(left.started_at ?? 0))[0];
      const dueAt = last?.started_at ? new Date(last.started_at).getTime() + target.rescan_every_days * 86400000 : 0;
      if (this.now().getTime() < dueAt) {
        continue;
      }
      const every = target.rescan_every_days === 1 ? "every day" : `every ${target.rescan_every_days} days`;
      const { run } = await this.createScanRun({
        scan_target: target,
        reason: `Scheduled rescan, ${every}`,
        compliance_profile_id: last?.compliance_profile?.id,
        scan_options: last?.scan_options
      }, "full");
      queued.push(run);
    }
    return queued;
  }

  // Adding a site again under another name would start its history over,
  // with every finding "new". Name the site that already has the address.
  async refuseSecondTargetForSite(scanTarget) {
    const targets = await this.repository.listScanTargets({});
    const same = (target) => target.siteKey === scanTarget.site_key && target.environment === scanTarget.environment && target.branch === scanTarget.branch;
    if (targets.some(same)) {
      return;
    }
    const address = (value) => value.trim().toLowerCase().replace(/\/+$/, "");
    const existing = targets.find((target) => address(target.baseUrl) === address(scanTarget.base_url));
    if (existing) {
      const name = `${existing.siteKey} / ${existing.environment} / ${existing.branch}`;
      throw new ApiError(409, "same_site", `${name} already scans ${existing.baseUrl}. Scan that site, or send new_target: true to start a separate history.`, {
        existing: { site_key: existing.siteKey, environment: existing.environment, branch: existing.branch, base_url: existing.baseUrl }
      });
    }
  }

  async createScanRun(body, mode) {
    if (!isObject(body)) {
      throw new ApiError(400, "bad_request", "request body must be a JSON object");
    }

    // A page rescan names one page (page_url) or several (page_urls), all on
    // the target's site.
    let pageUrls = [];
    if (mode === "page") {
      pageUrls = Array.isArray(body.page_urls) ? body.page_urls : typeof body.page_url === "string" && body.page_url ? [body.page_url] : [];
      if (pageUrls.length === 0) {
        throw new ApiError(400, "bad_request", "page_url or page_urls is required");
      }
      if (pageUrls.length > 100) {
        throw new ApiError(400, "bad_request", "page_urls takes at most 100 pages");
      }
      const baseUrl = typeof body.scan_target?.base_url === "string" ? URL.parse(body.scan_target.base_url) : null;
      for (const value of pageUrls) {
        const pageUrl = typeof value === "string" ? URL.parse(value) : null;
        if (!pageUrl) {
          throw new ApiError(400, "bad_request", "page_url must be a valid URI");
        }
        if (baseUrl && pageUrl.hostname.toLowerCase() !== baseUrl.hostname.toLowerCase()) {
          throw new ApiError(400, "bad_request", `page_url must be on ${baseUrl.hostname}, the target's site`);
        }
      }
      pageUrls = [...new Set(pageUrls)];
    }

    if (mode === "path" && (typeof body.path_prefix !== "string" || body.path_prefix.length === 0)) {
      throw new ApiError(400, "bad_request", "path_prefix is required");
    }

    const complianceProfile = getComplianceProfile(body.compliance_profile_id);
    if (!complianceProfile) {
      throw new ApiError(400, "bad_request", "compliance_profile_id is invalid");
    }
    // The site's fields may come at the top level, as the MCP tools take them.
    const targetFields = body.scan_target ?? (typeof body.site_key === "string"
      ? { site_key: body.site_key, environment: body.environment, branch: body.branch, base_url: body.base_url }
      : undefined);
    const scanTarget = normalizeScanTarget(targetFields);
    if (mode === "full" && body.new_target !== true) {
      await this.refuseSecondTargetForSite(scanTarget);
    }

    const result = await this.repository.createScanRun({
      scanTarget,
      mode,
      reason: normalizeReason(body.reason),
      scanOptions: normalizeScanOptions(body.scan_options, this.scanOptionsDefaults),
      complianceProfile,
      scannerContext: this.scannerContext,
      jobScope: {
        seedUrls: mode === "page" ? pageUrls : Array.isArray(body.seed_urls) ? body.seed_urls : [],
        pageUrl: mode === "page" ? pageUrls[0] : null,
        pathPrefix: body.path_prefix ?? null
      }
    });

    return {
      run: mapScanRun(result)
    };
  }

  async listScanRuns(query) {
    const page = parsePositiveInteger(query.page, 1, null, "page");
    const pageSize = parsePositiveInteger(query.page_size, 50, 200, "page_size");
    const ordered = await this.listAllScanRuns(query);
    const paged = paginate(ordered, page, pageSize);

    return {
      items: paged.items,
      page,
      page_size: pageSize,
      total: paged.total
    };
  }

  async listAllScanRuns(query = {}) {
    const sortBy = query.sort_by ?? "started_at";
    const sortOrder = query.sort_order === "asc" ? "asc" : "desc";
    const runs = await this.repository.listScanRuns({
      siteKey: query.site_key,
      environment: query.environment,
      branch: query.branch
    });

    return runs.sort((left, right) => compareRuns(left, right, sortBy, sortOrder)).map(mapScanRun);
  }

  async getScanRun(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }

    const run = await this.repository.getScanRun(scanRunId);
    if (!run) {
      throw new ApiError(404, "not_found", "scan run not found");
    }

    return {
      run: mapScanRun(run)
    };
  }

  // A queued scan is cancelled at once. A running scan records the request
  // and the worker stops it before its next page.
  async listRunDocuments(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    const [run, documents] = await Promise.all([this.repository.getScanRun(scanRunId), this.repository.listRunDocuments(scanRunId)]);
    return {
      collected: Boolean(run?.run.detailsCollected),
      // machine_check is what veraPDF found for a PDF, or null when no
      // machine checked the file. A person still reviews every document.
      items: documents.map((document) => ({ url: document.url, type: document.type, linked_from: document.linkedFrom, machine_check: document.machineCheck ?? null }))
    };
  }

  // The pages a run checked. listed is false for runs from before runs kept
  // their pages.
  async listRunPages(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    const urls = await this.repository.listRunPages(scanRunId);
    return { listed: urls.length > 0, urls };
  }

  // Results axe could not decide, grouped by rule: how many elements on how
  // many pages, what the rule checks, and a few examples to look at.
  async listRunReviewItems(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    const [run, items] = await Promise.all([this.repository.getScanRun(scanRunId), this.repository.listRunReviewItems(scanRunId)]);
    const reviews = run ? await this.repository.listManualReviews(run.scanTarget.id) : [];
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.ruleId)) {
        groups.set(item.ruleId, {
          rule_id: item.ruleId,
          kind: item.kind ?? "undecided",
          rule_help: item.ruleHelp,
          impact: item.impact,
          wcag: wcagFromRuleTags(item.ruleTags),
          count: 0,
          pages: new Set(),
          examples: [],
          elements: []
        });
      }
      const group = groups.get(item.ruleId);
      group.count += 1;
      group.pages.add(item.pageUrl);
      const element = { page_url: item.pageUrl, selector: item.selector, snippet: item.snippet, message: item.message };
      if (group.examples.length < 5) {
        group.examples.push(element);
      }
      group.elements.push({ ...element, subject: elementSubject(item) });
    }
    return {
      collected: Boolean(run?.run.detailsCollected),
      recorded: run ? await this.manualReviewMap(run.scanTarget.id) : {},
      items: [...groups.values()]
        .map(({ pages, ...group }) => ({
          ...group,
          page_count: pages.size,
          recheck_count: recheckCount(
            reviews.find((review) => review.subject === `undecided:${group.rule_id}`),
            items.filter((item) => item.ruleId === group.rule_id)
          )
        }))
        .sort((left, right) => right.count - left.count || left.rule_id.localeCompare(right.rule_id)),
      manual_checks: manualChecks,
      reported_issues: run ? await this.reportedIssuesForRun(run) : []
    };
  }

  async portfolio() {
    const targets = await this.listAllScanTargets({});
    const [findings, runs] = await Promise.all([this.listAllFindings({}), this.listAllScanRuns({})]);
    const sameTarget = (target) => (item) => item.scan_target?.site_key === target.site_key
      && item.scan_target?.environment === target.environment
      && item.scan_target?.branch === target.branch;
    return buildPortfolio({
      now: this.now(),
      timeZone: this.timeZone,
      sites: targets.map((target) => ({
        scanTarget: target,
        findings: findings.filter(sameTarget(target)),
        runs: runs.filter(sameTarget(target))
      }))
    });
  }

  async complianceReport(query) {
    return (await this.complianceData(query)).report;
  }

  // One row per finding, with whether a scan confirmed each fix.
  async complianceFindingsCsv(query) {
    const { findings, verification, statusChanges, waiverNotes } = await this.complianceData(query);
    return renderFindingsCsv(findings, verification, { siteKey: query.site_key, timeZone: this.timeZone, statusChanges, reasons: waiverNotes });
  }

  async complianceData(query) {
    const { scan_target: scanTarget } = await this.getScanTarget(query);
    const identity = { site_key: scanTarget.site_key, environment: scanTarget.environment, branch: scanTarget.branch };
    const [findings, runs] = await Promise.all([this.listAllFindings(identity), this.listAllScanRuns(identity)]);
    const waiverNotes = new Map();
    const waiverDeciders = new Map();
    const waiverDates = new Map();
    const verification = new Map();
    // Who moved each finding into its status, and when.
    const statusChanges = new Map();
    for (const finding of findings.filter((item) => item.status !== "open")) {
      const events = await this.repository.listStatusEvents(finding.id);
      const change = events.find((event) => event.newStatus === finding.status);
      statusChanges.set(finding.id, { by: change?.changedBy ?? null, at: change?.changedAt ?? null });
      if (finding.status === "in_progress") {
        continue;
      }
      if (finding.status === "ignored") {
        // Newest first: the latest decision to ignore carries the reason.
        const decision = events.find((event) => event.newStatus === "ignored");
        waiverNotes.set(finding.id, decision?.note ?? null);
        waiverDeciders.set(finding.id, decision?.changedBy ?? null);
        waiverDates.set(finding.id, decision?.changedAt ?? null);
      } else {
        verification.set(finding.id, verificationFrom(finding.status, events).state);
      }
    }
    const report = buildComplianceReport({ scanTarget, findings, runs, waiverNotes, waiverDeciders, waiverDates, verification, now: this.now(), timeZone: this.timeZone });
    // A fix a person claimed, which no scan has confirmed yet.
    report.claimed_fixed = findings
      .filter((finding) => finding.status === "resolved" && verification.get(finding.id) !== "confirmed")
      .map((finding) => ({
        finding_id: finding.id,
        criteria: (finding.rule_metadata?.wcag?.criteria ?? []).map((criterion) => `${criterion.id} ${criterion.name}`),
        rule_id: finding.rule_id,
        page_url: finding.latest_instance?.page_url ?? null,
        marked_by: statusChanges.get(finding.id)?.by ?? null,
        marked_at: statusChanges.get(finding.id)?.at ?? null
      }));

    const documents = report.latest_full_scan ? await this.listRunDocuments(report.latest_full_scan.id) : { collected: false, items: [] };
    report.documents_collected = documents.collected;
    report.deleted_runs = (await this.repository.listDeletedRuns((await this.findScanTargetRecord(identity)).id)).map((item) => ({
      scan_run_id: item.scanRunId, mode: item.mode, started_at: item.startedAt, completed_at: item.completedAt,
      deleted_by: item.deletedBy, deleted_at: item.deletedAt
    }));
    report.pages_checked = report.latest_full_scan ? await this.listRunPages(report.latest_full_scan.id) : { listed: false, urls: [] };
    report.documents = documents.items;
    const recorded = await this.manualReviewMap((await this.findScanTargetRecord(identity)).id);
    report.manual_checks = manualChecks.map((check) => ({
      ...check,
      result: recorded[`check:${check.id}`]?.result ?? null,
      note: recorded[`check:${check.id}`]?.note ?? null,
      recorded_at: recorded[`check:${check.id}`]?.recorded_at ?? null,
      recorded_by: recorded[`check:${check.id}`]?.recorded_by ?? null,
      checked_by: recorded[`check:${check.id}`]?.checked_by ?? null,
      model: recorded[`check:${check.id}`]?.model ?? null
    }));
    const target = await this.findScanTargetRecord(identity);
    const latestAll = report.latest_full_scan ? await this.repository.listRunReviewItems(report.latest_full_scan.id) : [];
    const latestItems = latestAll.filter((item) => (item.kind ?? "undecided") === "undecided");
    // Hints, not failures: counted so the reader knows they exist.
    report.hints = Object.fromEntries(["advisory", "keyboard"].map((kind) => {
      const items = latestAll.filter((item) => item.kind === kind);
      return [kind, { element_count: items.length, page_count: new Set(items.map((item) => item.pageUrl)).size }];
    }));
    // What a reviewer saw in the pictures: samples, kept apart from results.
    const packets = report.latest_full_scan ? await this.listReviewPackets(report.latest_full_scan.id) : { totals: packetTotals([]), packets: [] };
    report.review_packets = {
      totals: packets.totals,
      items: packets.packets.map(({ check_id, criteria, page_url, verdict, reason, model, recorded_by, not_captured }) => (
        { check_id, criteria, page_url, verdict, reason, model, recorded_by, not_captured }
      ))
    };
    report.reported_issues = (await this.repository.listReportedIssues(target.id)).map(mapReportedIssue);
    // Every rule the latest full scan could not decide, with or without a
    // result, then results for rules that scan no longer lists.
    const allReviews = await this.repository.listManualReviews(target.id);
    const undecidedReviews = allReviews.filter((review) => review.subject.startsWith("undecided:"));
    const elementReviews = allReviews.filter((review) => review.subject.startsWith("element:"));
    const ruleIds = [...new Set([
      ...latestItems.map((item) => item.ruleId),
      ...undecidedReviews.map((review) => review.subject.slice("undecided:".length))
    ])];
    report.undecided_reviews = ruleIds.map((ruleId) => {
      const review = undecidedReviews.find((item) => item.subject === `undecided:${ruleId}`) ?? null;
      const ruleItems = latestItems.filter((item) => item.ruleId === ruleId);
      const criteria = wcagFromRuleTags(ruleItems[0]?.ruleTags ?? []).criteria ?? [];
      return {
        rule_id: ruleId,
        criteria: criteria.map((criterion) => `${criterion.id} ${criterion.name ?? ""}`.trim()).join(", ") || ruleId,
        element_count: new Set(ruleItems.map(reviewItemKey)).size,
        page_count: new Set(ruleItems.map((item) => item.pageUrl)).size,
        result: review?.result ?? null, note: review?.note ?? null,
        recorded_at: review?.recordedAt ?? null, recorded_by: review?.recordedBy ?? null,
        checked_by: review?.checkedBy ?? null, model: review?.model ?? null,
        covered_count: review?.covers ? review.covers.length : null,
        recheck_count: review ? recheckCount(review, ruleItems) : null,
        element_results: elementResults(elementReviews, ruleId)
      };
    });
    // Elements a person found failing one by one: rule, page, selector.
    report.failing_elements = elementReviews
      .filter((review) => review.result === "fails")
      .map((review) => {
        const [ruleId, pageUrl, ...selector] = review.subject.slice("element:".length).split(" ");
        return { rule_id: ruleId, page_url: pageUrl, selector: selector.join(" "), note: review.note, recorded_at: review.recordedAt, recorded_by: review.recordedBy, checked_by: review.checkedBy ?? "person", model: review.model ?? null };
      });
    report.documents = report.documents.map((document) => ({
      ...document,
      result: recorded[`document:${document.url}`]?.result ?? null,
      recorded_by: recorded[`document:${document.url}`]?.recorded_by ?? null,
      checked_by: recorded[`document:${document.url}`]?.checked_by ?? null,
      model: recorded[`document:${document.url}`]?.model ?? null
    }));
    // How many recorded results an agent made, with no person confirming them.
    const withResult = allReviews.filter((review) => review.result);
    report.review_sources = { total: withResult.length, agent: withResult.filter((review) => review.checkedBy === "agent").length };
    return { report, findings, verification, statusChanges, waiverNotes };
  }

  async cancelScanRun(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    const run = await this.repository.getScanRun(scanRunId);
    if (!run) {
      throw new ApiError(404, "not_found", "scan run not found");
    }
    if (run.run.state !== "queued" && run.run.state !== "running") {
      throw new ApiError(409, "conflict", `a ${run.run.state} scan run cannot be cancelled`);
    }
    await this.repository.cancelScanRun(scanRunId);
    return { run: mapScanRun(await this.repository.getScanRun(scanRunId)) };
  }

  // Deleting removes evidence: it needs a name, it is logged for the report,
  // and the latest full scan, which the report rests on, cannot be deleted.
  async deleteScanRun(scanRunId, deletedBy) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }

    const run = await this.repository.getScanRun(scanRunId);
    if (!run) {
      throw new ApiError(404, "not_found", "scan run not found");
    }

    if (run.run.state === "queued" || run.run.state === "running") {
      throw new ApiError(409, "conflict", "active scan runs cannot be deleted");
    }
    if (!isPersonName(deletedBy)) {
      throw new ApiError(400, "bad_request", "deleting a run needs deleted_by: the name of who is deleting it, as a first and last name or an email");
    }
    if ((await this.latestFullScanId(run.scanTarget)) === scanRunId) {
      throw new ApiError(409, "conflict", "this is the site's latest full scan, which the compliance report rests on; run a new full scan before deleting it");
    }

    await this.repository.deleteScanRun(scanRunId, { deletedBy: deletedBy.trim().slice(0, 120), deletedAt: this.now().toISOString() });
  }

  async getScanTarget(scanTarget) {
    const normalized = normalizeScanTargetIdentity(scanTarget);
    const result = await this.repository.getScanTarget({
      siteKey: normalized.site_key,
      environment: normalized.environment,
      branch: normalized.branch
    });

    if (!result) {
      throw new ApiError(404, "not_found", "scan target not found");
    }

    return {
      scan_target: mapScanTarget(result)
    };
  }

  async listRunFindings(scanRunId, query) {
    const page = parsePositiveInteger(query.page, 1, null, "page");
    const pageSize = parsePositiveInteger(query.page_size, 50, 200, "page_size");
    const repeats = optionalEnum(query.repeats, ["collapse", "all"], "repeats") ?? "all";
    const all = await this.listAllRunFindings(scanRunId, query);
    const items = repeats === "collapse" ? collapseRepeats(all) : all;
    const paged = paginate(items, page, pageSize);

    return {
      items: paged.items,
      page,
      page_size: pageSize,
      total: paged.total
    };
  }

  async listRunHvtGroups(scanRunId, query) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }

    const run = await this.repository.getScanRun(scanRunId);
    if (!run) {
      throw new ApiError(404, "not_found", "scan run not found");
    }

    const page = parsePositiveInteger(query.page, 1, null, "page");
    const pageSize = parsePositiveInteger(query.page_size, 50, 200, "page_size");
    const groupLevel = optionalEnum(
      query.group_level,
      hvtGroupLevels,
      "group_level"
    ) ?? "section_cluster";

    const runFindings = await this.repository.listRunFindings(scanRunId);
    const findingInstances = (await this.repository.listFindingInstancesByFindingIds(
      runFindings.map((record) => record.finding.id)
    )).filter((instance) => instance.scanRunId === scanRunId);
    const groups = buildHvtGroups({
      runFindings,
      findingInstances,
      groupLevel
    });
    const paged = paginate(groups, page, pageSize);

    return {
      scan_run_id: scanRunId,
      compliance_profile: mapComplianceProfile(run.run.complianceProfile ?? getDefaultComplianceProfile()),
      group_level: groupLevel,
      items: paged.items.map(mapHvtGroup),
      page,
      page_size: pageSize,
      total: paged.total
    };
  }

  async listAllRunFindings(scanRunId, query = {}) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }

    const run = await this.repository.getScanRun(scanRunId);
    if (!run) {
      throw new ApiError(404, "not_found", "scan run not found");
    }

    await this.repository.expireIgnoredFindings(this.now().toISOString());

    const sortBy = query.sort_by ?? "severity";
    const sortOrder = query.sort_order === "asc" ? "asc" : "desc";
    const diffStatus = optionalEnum(query.diff_status, findingDiffStatuses, "diff_status");

    const currentFindings = await this.repository.listRunFindings(scanRunId);
    const resolvedFindings = await this.repository.listRunResolvedFindings(scanRunId);
    const storedDiff = resolvedFindings.length > 0
      || currentFindings.some((record) => record.latestInstance.diffStatus != null);
    if (storedDiff) {
      // The worker recorded what this run found new, persistent and resolved.
      return [
        ...currentFindings.map((record) => mapFinding(record, record.latestInstance.diffStatus ?? "persistent")),
        ...resolvedFindings.map((record) => mapFinding(record, "resolved"))
      ]
        .filter((mapped) => (!diffStatus || mapped.diff_status === diffStatus) && ensureFindingMatchesFilters(mapped, query))
        .sort((left, right) => compareFindings(left, right, sortBy, sortOrder));
    }

    // Runs recorded before the worker stored its diff: compare with the
    // previous completed run.
    const previousRun = await this.repository.getPreviousCompletedRun(run.run);
    let previousFindings = previousRun
      ? await this.repository.listRunFindings(previousRun.run.id)
      : [];

    // For page/path rescans, restrict the diff to only pages that were actually
    // rescanned. Without this, every finding on unscanned pages would appear as
    // "resolved" since it wasn't detected in the partial rescan.
    if (run.run.mode !== "full") {
      const scannedUrls = new Set(
        currentFindings.map((record) => record.latestInstance.normalizedUrl)
      );
      if (scannedUrls.size > 0) {
        previousFindings = previousFindings.filter(
          (record) => scannedUrls.has(record.latestInstance.normalizedUrl)
        );
      } else {
        // Rescan found zero findings — no previous findings to compare against.
        previousFindings = [];
      }
    }

    const currentById = new Map(currentFindings.map((record) => [record.finding.id, record]));
    const previousById = new Map(previousFindings.map((record) => [record.finding.id, record]));
    const findingIds = new Set([...currentById.keys(), ...previousById.keys()]);

    const items = [];
    for (const findingId of findingIds) {
      const currentRecord = currentById.get(findingId);
      const previousRecord = previousById.get(findingId);
      const resolvedDiffStatus = currentRecord && previousRecord
        ? "persistent"
        : currentRecord
          ? "new"
          : "resolved";
      const selectedRecord = currentRecord ?? previousRecord;
      const mapped = mapFinding(selectedRecord, resolvedDiffStatus);

      if (diffStatus && mapped.diff_status !== diffStatus) {
        continue;
      }
      if (!ensureFindingMatchesFilters(mapped, query)) {
        continue;
      }

      items.push(mapped);
    }

    return items.sort((left, right) => compareFindings(left, right, sortBy, sortOrder));
  }

  async listFindings(query) {
    const page = parsePositiveInteger(query.page, 1, null, "page");
    const pageSize = parsePositiveInteger(query.page_size, 50, 200, "page_size");
    const mapped = await this.listAllFindings(query);
    const paged = paginate(mapped, page, pageSize);

    return {
      items: paged.items,
      page,
      page_size: pageSize,
      total: paged.total
    };
  }

  async listAllFindings(query = {}) {
    await this.repository.expireIgnoredFindings(this.now().toISOString());

    const sortBy = query.sort_by ?? "severity";
    const sortOrder = query.sort_order === "asc" ? "asc" : "desc";

    const findings = await this.repository.listFindings({
      siteKey: query.site_key,
      environment: query.environment,
      branch: query.branch
    });

    const mapped = findings
      .map((record) => mapFinding(record))
      .filter((finding) => ensureFindingMatchesFilters(finding, query))
      .sort((left, right) => compareFindings(left, right, sortBy, sortOrder));

    return mapped;
  }

  // Before-and-after pictures of a finding's problem, oldest first.
  async getFindingEvidence(findingId) {
    const finding = await this.repository.getFinding(findingId);
    if (!finding) {
      throw new ApiError(404, "not_found", "finding not found");
    }
    const rows = await this.repository.listFindingEvidence?.(findingId) ?? [];
    return rows.map((row) => ({
      id: row.id,
      scan_run_id: row.scan_run_id,
      state: row.state,
      page_url: row.page_url,
      selector: row.selector,
      has_image: row.has_image,
      width: row.width,
      height: row.height,
      image_url: row.has_image ? `/evidence/${row.id}.jpg` : null
    }));
  }

  // Problems a run no longer found, each with its picture from before and
  // the run's own picture of the same place, for a reviewer to compare.
  async listRunEvidencePairs(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    const rows = await this.repository.listRunEvidencePairs?.(scanRunId) ?? [];
    const image = (id, has) => (id && has ? `/evidence/${id}.jpg` : null);
    return rows.map((row) => ({
      finding_id: row.finding_id,
      rule_id: row.rule_id,
      page_url: row.page_url,
      selector: row.selector,
      cause_key: row.cause_key,
      before: row.before_id ? { id: row.before_id, scan_run_id: row.before_run_id, state: "present", image_url: image(row.before_id, row.before_has_image) } : null,
      after: { id: row.after_id, state: row.after_state, image_url: image(row.after_id, row.after_has_image) }
    }));
  }

  async listReviewPackets(scanRunId) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    const packets = (await this.repository.listReviewPackets(scanRunId)).map(mapReviewPacket);
    return { scan_run_id: scanRunId, totals: packetTotals(packets), packets };
  }

  // The next packet to judge, with its question. Each is given at most
  // twice, so the calls are bounded by twice the number of packets.
  async nextReviewPacket(scanRunId, { retry_unclear: retryUnclear = false } = {}) {
    if (!isUuid(scanRunId)) {
      throw new ApiError(400, "bad_request", "scanRunId must be a UUID");
    }
    if (!await this.repository.getScanRun(scanRunId)) {
      throw new ApiError(404, "not_found", "scan run not found");
    }
    if (retryUnclear === true) {
      await this.repository.retryUnclearPackets(scanRunId);
    }
    const id = await this.repository.takeReviewPacket(scanRunId, { maxGiven: 2, givenUp: GIVEN_UP });
    const { totals, packets } = await this.listReviewPackets(scanRunId);
    return { packet: packets.find((packet) => packet.id === id) ?? null, totals };
  }

  async judgeReviewPacket(id, body) {
    if (!isUuid(id) || !isObject(body)) {
      throw new ApiError(400, "bad_request", "a verdict needs the packet's id and a JSON object");
    }
    if (!["problem", "no_problem_seen", "unclear"].includes(body.verdict)) {
      throw new ApiError(400, "bad_request", "verdict must be problem, no_problem_seen or unclear");
    }
    const text = (value, max) => (typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null);
    const reason = text(body.reason, 1000);
    if (reason == null) {
      throw new ApiError(400, "bad_request", "a verdict needs a reason: what you saw, and which rows or pictures");
    }
    const runId = await this.repository.judgeReviewPacket(id, {
      givenUp: GIVEN_UP, verdict: body.verdict, reason, model: text(body.model, 120), recordedBy: text(body.recorded_by, 120), judgedAt: this.now().toISOString()
    });
    if (runId == null) {
      throw new ApiError(409, "conflict", "this packet already has a verdict, has no pictures, or does not exist; ask for the next one");
    }
    const { totals, packets } = await this.listReviewPackets(runId);
    return { packet: packets.find((packet) => packet.id === id), totals };
  }

  async getPacketImage(imageId) {
    return (await this.repository.getPacketImage(imageId)) ?? null;
  }

  async getEvidenceImage(evidenceId) {
    return (await this.repository.getEvidenceImage?.(evidenceId)) ?? null;
  }

  async getFinding(findingId) {
    if (!isUuid(findingId)) {
      throw new ApiError(400, "bad_request", "findingId must be a UUID");
    }

    await this.repository.expireIgnoredFindings(this.now().toISOString());

    const finding = await this.repository.getFinding(findingId);
    if (!finding) {
      throw new ApiError(404, "not_found", "finding not found");
    }

    const statusEvents = await this.repository.listStatusEvents(findingId);
    const mapped = mapFinding(finding);
    mapped.verification = verificationFrom(mapped.status, statusEvents);

    return {
      finding: mapped,
      status_history: statusEvents.map(mapStatusEvent)
    };
  }

  async updateFindingStatus(findingId, body, options = {}) {
    if (!isUuid(findingId)) {
      throw new ApiError(400, "bad_request", "findingId must be a UUID");
    }
    if (!isObject(body)) {
      throw new ApiError(400, "bad_request", "request body must be a JSON object");
    }

    await this.repository.expireIgnoredFindings(this.now().toISOString());

    const existing = await this.repository.getFinding(findingId);
    if (!existing) {
      throw new ApiError(404, "not_found", "finding not found");
    }

    const status = requiredEnum(body.status, findingStatuses, "status");
    // Every change is a claim someone answers for: any one can undo another's.
    if (!isPersonName(options.changedBy)) {
      throw new ApiError(400, "bad_request",
        `marking a finding ${status.replaceAll("_", " ")} needs changed_by: the name of who decided, as a first and last name or an email`);
    }
    const note = body.note ?? null;
    if (note !== null && (typeof note !== "string" || note.length > 4000)) {
      throw new ApiError(400, "bad_request", "note must be a string up to 4000 characters");
    }

    const ignoreExpiresAt = parseDateTime(body.ignore_expires_at, "ignore_expires_at");
    if (status === "ignored") {
      if (!note || note.trim() === "") {
        throw new ApiError(400, "bad_request", "ignored status requires note");
      }
      if (note.trim().length < 15) {
        throw new ApiError(400, "bad_request", "an ignore reason needs at least 15 characters: the report prints it as the reason for the decision");
      }
      // A false positive is permanent: the tool is wrong. Anything else is
      // accepted for now, until a date.
      if (body.false_positive === true) {
        if (ignoreExpiresAt) {
          throw new ApiError(400, "bad_request", "a false positive has no ignore_expires_at");
        }
      } else if (!ignoreExpiresAt) {
        throw new ApiError(400, "bad_request", "ignored status requires ignore_expires_at, or false_positive: true");
      } else if (ignoreExpiresAt <= this.now().toISOString()) {
        throw new ApiError(400, "bad_request", "ignore_expires_at must be in the future");
      }
    }

    const updated = await this.repository.applyFindingStatusUpdate({
      id: randomUUID(),
      findingId,
      previousStatus: existing.finding.status,
      status,
      note,
      ignoreExpiresAt: status === "ignored" ? ignoreExpiresAt : null,
      changedBy: options.changedBy ?? "api",
      changedAt: this.now().toISOString()
    });

    return {
      finding: mapFinding(updated),
      status_history: (await this.repository.listStatusEvents(findingId)).map(mapStatusEvent)
    };
  }
}
