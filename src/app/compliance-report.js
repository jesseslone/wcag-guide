// One site's standing against ADA Title II (WCAG 2.1 Level A and AA): what
// is open, fixed and waived, by success criterion, from the latest full scan.
// Built from API-shaped findings and runs; rendered as JSON, CSV or HTML.

import { plainFailure } from "../shared/plain-failure.js";
import { paceSentence } from "../shared/pace-sentence.js";
import { progressChart, progressPoints } from "../shared/progress-chart.js";

export const titleIiDeadlines = Object.freeze([
  { applies_to: "State and local governments serving 50,000 people or more", date: "2027-04-26" },
  { applies_to: "Smaller governments and special districts", date: "2028-04-26" }
]);

const statuses = ["open", "in_progress", "resolved", "ignored"];
const severities = ["critical", "serious", "moderate", "minor"];

function emptyCounts() {
  return Object.fromEntries(statuses.map((status) => [status, 0]));
}

function compareCriteria(left, right) {
  if (left.id == null) return 1;
  if (right.id == null) return -1;
  const a = left.id.split(".").map(Number);
  const b = right.id.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

// findings: API findings with rule_metadata.wcag. waiverNotes: finding id ->
// the note recorded when it was ignored.
// verification: finding id -> "confirmed" | "claimed", for resolved findings.
export function buildComplianceReport({
  scanTarget, findings, runs, waiverNotes = new Map(), waiverDeciders = new Map(), waiverDates = new Map(), verification = new Map(), now = new Date(), timeZone = defaultTimeZone()
}) {
  const completedFull = runs
    .filter((run) => run.mode === "full" && run.state === "completed" && run.completed_at)
    .sort((left, right) => new Date(right.completed_at) - new Date(left.completed_at));
  const latestFull = completedFull[0] ?? null;
  // With no earlier full scan, "new" means "found", not "appeared".
  const firstFullScan = completedFull.length === 1;

  const totals = emptyCounts();
  const openBySeverity = Object.fromEntries(severities.map((severity) => [severity, 0]));
  const criteria = new Map();

  for (const finding of findings) {
    totals[finding.status] += 1;
    if (finding.status === "open") {
      openBySeverity[finding.severity] += 1;
    }
    const wcag = finding.rule_metadata?.wcag;
    const matched = wcag?.criteria?.length ? wcag.criteria : [{ id: null, name: "Not mapped to a WCAG criterion", level: null }];
    for (const criterion of matched) {
      const key = criterion.id ?? "unmapped";
      if (!criteria.has(key)) {
        criteria.set(key, {
          id: criterion.id,
          name: criterion.name,
          level: criterion.level,
          title_ii_required: criterion.id == null ? false : Boolean(wcag?.title_ii_required),
          ...emptyCounts()
        });
      }
      criteria.get(key)[finding.status] += 1;
    }
  }

  const unresolved = findings.filter((finding) => finding.status === "open" || finding.status === "in_progress");
  const resolved = findings.filter((finding) => finding.status === "resolved");

  return {
    generated_at: now.toISOString(),
    time_zone: timeZone,
    summary: {
      open_required: unresolved.filter((finding) => finding.rule_metadata?.wcag?.title_ii_required).length,
      open_total: unresolved.length,
      resolved_confirmed: resolved.filter((finding) => verification.get(finding.id) === "confirmed").length,
      resolved_claimed: resolved.filter((finding) => verification.get(finding.id) !== "confirmed").length,
      days_left: daysUntil(titleIiDeadlines[0].date, now, timeZone),
      pace: estimatePace({ runs, openNow: unresolved.length, now, timeZone }),
      open_required_not_started: unresolved.filter((finding) => finding.status === "open" && finding.rule_metadata?.wcag?.title_ii_required).length,
      open_required_in_progress: unresolved.filter((finding) => finding.status === "in_progress" && finding.rule_metadata?.wcag?.title_ii_required).length,
      first_full_scan: firstFullScan,
      previous_full_scan_at: completedFull[1]?.completed_at ?? null,
      new_since_previous: firstFullScan ? null : latestFull?.summary.new_count ?? null,
      fixed_since_previous: firstFullScan ? null : latestFull?.summary.resolved_count ?? null
    },
    not_checked: latestFull ? {
      pages_failed: latestFull.outcome?.pages_failed ?? [],
      pages_skipped_by_robots: latestFull.outcome?.pages_skipped_by_robots ?? []
    } : null,
    broken_links: latestFull?.outcome?.broken_links ?? [],
    progress: progressPoints(runs),
    scan_target: scanTarget,
    standard: "WCAG 2.1 Level A and AA (ADA Title II)",
    deadlines: titleIiDeadlines,
    latest_full_scan: latestFull && {
      id: latestFull.id,
      started_at: latestFull.started_at ?? null,
      completed_at: latestFull.completed_at,
      pages_scanned: latestFull.summary.pages_scanned,
      page_limit: latestFull.scan_options?.max_pages ?? null,
      page_limit_reached: Boolean(latestFull.outcome?.page_limit_reached),
      engine: latestFull.scanner_context?.engine ?? null,
      engine_version: latestFull.scanner_context?.engine_version ?? null,
      browser_version: latestFull.scanner_context?.browser_version ?? null,
      compliance_profile: latestFull.compliance_profile?.label ?? null
    },
    totals,
    open_by_severity: openBySeverity,
    criteria: [...criteria.values()].sort(compareCriteria),
    waivers: findings
      .filter((finding) => finding.status === "ignored")
      .map((finding) => ({
        finding_id: finding.id,
        rule_id: finding.rule_id,
        page_url: finding.latest_instance?.page_url ?? null,
        note: waiverNotes.get(finding.id) ?? null,
        decided_by: waiverDeciders.get(finding.id) ?? null,
        decided_at: waiverDates.get(finding.id) ?? null,
        severity: finding.severity,
        criteria: (finding.rule_metadata?.wcag?.criteria ?? []).map((criterion) => `${criterion.id} ${criterion.name}`),
        kind: finding.ignore_expires_at ? "accepted" : "false_positive",
        expires_at: finding.ignore_expires_at
      })),
    limits: "Automated checks find a minority of WCAG failures. Keyboard use, focus order, captions, the quality of text alternatives and error handling need a review, by a person or by an agent driving a browser."
  };
}

// The zone dates are shown in. Set REPORT_TIMEZONE; the default is the
// server's own.
export function defaultTimeZone() {
  return process.env.REPORT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// Today's date where the reader is, as YYYY-MM-DD.
function localDate(value, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function daysUntil(isoDate, now, timeZone = "UTC") {
  const today = Date.parse(`${localDate(now, timeZone)}T00:00:00Z`);
  return Math.round((Date.parse(`${isoDate}T00:00:00Z`) - today) / 86400000);
}

const roundTenth = (value) => Math.round(value * 10) / 10;
const dayMs = 86400000;

// How fast the finding count fell between full scans in the last 90 days, and
// when the open findings would be gone at that rate.
export function estimatePace({ runs, openNow, now = new Date(), deadline = titleIiDeadlines[0].date, timeZone = "UTC" }) {
  if (openNow === 0) {
    return { status: "done" };
  }
  const full = runs
    .filter((run) => run.mode === "full" && run.state === "completed" && run.completed_at)
    .sort((left, right) => Date.parse(left.completed_at) - Date.parse(right.completed_at));
  const latest = full.at(-1);
  const baseline = latest && full.find((run) => Date.parse(run.completed_at) >= Date.parse(latest.completed_at) - 90 * dayMs);
  const spanDays = latest ? (Date.parse(latest.completed_at) - Date.parse(baseline.completed_at)) / dayMs : 0;
  if (spanDays < 7) {
    return { status: "too_soon" };
  }
  const perWeek = (baseline.summary.findings_total - latest.summary.findings_total) / (spanDays / 7);
  const weeksLeft = Math.max(daysUntil(deadline, now, timeZone), 1) / 7;
  const neededPerWeek = roundTenth(openNow / weeksLeft);
  if (perWeek <= 0) {
    return { status: "not_falling", since: baseline.completed_at, needed_per_week: neededPerWeek };
  }
  const finish = new Date(Date.parse(latest.completed_at) + (openNow / perWeek) * 7 * dayMs);
  const finishBy = finish.toISOString().slice(0, 10);
  return {
    status: "estimated",
    since: baseline.completed_at,
    fixed_per_week: roundTenth(perWeek),
    finish_by: finishBy,
    on_track: finishBy <= deadline,
    needed_per_week: neededPerWeek
  };
}

// Every site in one table: coverage, what Title II still requires, and the
// days left before each deadline.
export function buildPortfolio({ sites, now = new Date(), timeZone = defaultTimeZone() }) {
  const rows = sites.map(({ scanTarget, findings, runs }) => {
      const report = buildComplianceReport({ scanTarget, findings, runs, now, timeZone });
      const open = findings.filter((finding) => finding.status === "open" || finding.status === "in_progress");
      const scan = report.latest_full_scan;
      const every = scanTarget.rescan_every_days ?? null;
      const ageDays = scan ? Math.floor((now - new Date(scan.completed_at)) / 86400000) : null;
      return {
        scan_target: scanTarget,
        last_full_scan: scan && {
          id: scan.id,
          completed_at: scan.completed_at,
          pages_scanned: scan.pages_scanned,
          page_limit_reached: scan.page_limit_reached,
          age_days: ageDays,
          // Older than its schedule, or than a month when it has none.
          stale: ageDays > (every ?? 30),
          first_full_scan: report.summary.first_full_scan,
          fixed_since_previous: report.summary.fixed_since_previous,
          new_since_previous: report.summary.new_since_previous
        },
        next_rescan_at: every && scan?.started_at
          ? new Date(new Date(scan.started_at).getTime() + every * 86400000).toISOString()
          : every ? now.toISOString() : null,
        // Open here means not yet resolved or waived, in progress included.
        open_total: open.length,
        open_required: open.filter((finding) => finding.rule_metadata?.wcag?.title_ii_required).length,
        open_by_severity: Object.fromEntries(severities.map((severity) => [
          severity,
          open.filter((finding) => finding.severity === severity).length
        ])),
        resolved_total: report.totals.resolved,
        pace: report.summary.pace,
        progress: report.progress
      };
    });
  const sum = (pick) => rows.reduce((total, row) => total + pick(row), 0);
  return {
    generated_at: now.toISOString(),
    deadlines: titleIiDeadlines.map((deadline) => ({ ...deadline, days_left: daysUntil(deadline.date, now, timeZone) })),
    sites: rows,
    totals: {
      sites: rows.length,
      open_total: sum((row) => row.open_total),
      open_required: sum((row) => row.open_required),
      open_by_severity: Object.fromEntries(severities.map((severity) => [severity, sum((row) => row.open_by_severity[severity])])),
      resolved_total: sum((row) => row.resolved_total)
    }
  };
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function renderComplianceReportCsv(report) {
  const rows = [["criterion", "name", "level", "required_for_title_ii", ...statuses]];
  for (const row of report.criteria) {
    rows.push([row.id ?? "", row.name, row.level ?? "", row.title_ii_required ? "yes" : "no", ...statuses.map((status) => row[status])]);
  }
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatDate(value, timeZone) {
  return value
    ? new Date(value).toLocaleDateString("en-US", { timeZone, month: "long", day: "numeric", year: "numeric" })
    : "None";
}

// "March 12, 2026, 10:00 AM CDT": when a report was made, to the minute.
function formatDateTime(value, timeZone) {
  const when = new Date(value);
  const day = formatDate(value, timeZone);
  const time = when.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `${day}, ${time}`;
}

// Tells two printouts apart: the scan the report rests on, and when it was made.
function reportId(report) {
  const stamp = new Date(report.generated_at).toISOString().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
  return `${(report.latest_full_scan?.id ?? "noscan").slice(0, 8)}-${stamp}`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

// One row per finding, for pasting into a tracker.
// "2026-03-12 09:00" in the report's time zone: a spreadsheet sorts it.
function localStamp(value, timeZone) {
  if (!value) {
    return "";
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function renderFindingsCsv(findings, verification = new Map(), { siteKey = "", timeZone = defaultTimeZone(), statusChanges = new Map(), reasons = new Map() } = {}) {
  const rows = [["site", "criteria", "required_for_title_ii", "rule", "severity", "status", "status_changed_by", "status_changed_on",
    "fix_confirmed_by_scan", "ignored_as", "ignored_until", "ignore_reason", "page", "selector", "last_seen", "scan_run_id"]];
  for (const finding of findings) {
    const wcag = finding.rule_metadata?.wcag;
    rows.push([
      siteKey,
      (wcag?.criteria ?? []).map((criterion) => `${criterion.id} ${criterion.name}`).join("; "),
      wcag?.title_ii_required ? "yes" : "no",
      finding.rule_id,
      finding.severity,
      finding.status,
      statusChanges.get(finding.id)?.by ?? "",
      localStamp(statusChanges.get(finding.id)?.at, timeZone),
      finding.status === "resolved" ? (verification.get(finding.id) === "confirmed" ? "yes" : "no") : "",
      finding.ignore_kind === "false_positive" ? "false positive" : finding.ignore_kind ?? "",
      finding.ignore_kind === "accepted" ? localDate(finding.ignore_expires_at, timeZone) : "",
      finding.status === "ignored" ? reasons.get(finding.id) ?? "" : "",
      finding.latest_instance?.page_url ?? "",
      finding.latest_instance?.selector ?? "",
      localStamp(finding.latest_instance?.detected_at, timeZone),
      finding.latest_instance?.scan_run_id ?? ""
    ]);
  }
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

// Runs recorded before the worker reported its real browser stored the
// Playwright version here; only a four-part version is Chromium's.
function chromiumVersion(version) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(version ?? "") ? version : null;
}

const resultLabels = { passes: "Passes", fails: "Fails", not_applicable: "Not applicable" };

function resultLabel(item, none) {
  const label = resultLabels[item.result] ?? none;
  return item.result && item.checked_by === "agent" ? `${label} (agent, not confirmed)` : label;
}

// What veraPDF found for a document, in a few words.
export function machineCheckLabel(check) {
  if (!check) return "None";
  if (check.state === "passed") return "veraPDF: passes PDF/UA-1";
  if (check.state === "failed") {
    return `veraPDF: ${check.failed_rules} PDF/UA-1 ${check.failed_rules === 1 ? "rule fails" : "rules fail"}`;
  }
  return check.note ?? "Not machine-checked";
}

function manualChecksSentence(checks, undecided = [], documents = []) {
  const failing = checks.filter((check) => check.result === "fails");
  const unchecked = checks.filter((check) => !check.result).length;
  const parts = [];
  if (failing.length > 0) {
    parts.push(`${failing.length} fails (${failing.map((check) => check.title).join(", ")})`);
  }
  const passing = checks.filter((check) => check.result === "passes" || check.result === "not_applicable").length;
  if (passing > 0) {
    parts.push(`${passing} passes or does not apply`);
  }
  parts.push(`${unchecked} not checked`);
  // What axe could not decide and the linked documents, not yet looked at.
  const openRules = undecided.filter((review) => !review.result && review.element_count > 0);
  const openDocuments = documents.filter((document) => !document.result).length;
  const more = [];
  if (openRules.length > 0) {
    const elements = openRules.reduce((sum, review) => sum + review.element_count, 0);
    more.push(`${plural(openRules.length, "rule", "rules")} axe could not decide (${plural(elements, "element", "elements")})`);
  }
  if (openDocuments > 0) {
    more.push(plural(openDocuments, "document", "documents"));
  }
  const recorded = checks.filter((check) => check.result);
  const byAgent = recorded.filter((check) => check.checked_by === "agent").length;
  const agents = byAgent === 0 ? "" : ` ${byAgent === recorded.length ? (byAgent === 1 ? "That one was" : `All ${byAgent} were`) : `${byAgent} of the ${recorded.length} ${byAgent === 1 ? "was" : "were"}`} recorded by an agent and not confirmed by a person.`;
  return `Manual checks: ${parts.join(", ")}.${agents}${more.length ? ` ${more.join(" and ")} not yet checked.` : ""}`;
}

// Every page the latest full scan checked, then those it could not.
function renderPagesAppendix(pages, notChecked) {
  const failed = notChecked?.pages_failed ?? [];
  const skipped = notChecked?.pages_skipped_by_robots ?? [];
  const reason = (failure) => {
    const plain = plainFailure(failure.error);
    if (plain) {
      const first = plain.split(". ")[0].replace(/\.$/, "");
      return `: ${first.charAt(0).toLowerCase()}${first.slice(1)}.`;
    }
    return failure.error ? `: ${failure.error}` : "";
  };
  return `<h2>Appendix: pages checked</h2>
${pages?.listed
  ? `<ol class="page-list">${pages.urls.map((url) => `<li>${escapeHtml(url)}</li>`).join("")}</ol>`
  : "<p>This scan did not keep its list of pages. Run a new full scan to list them.</p>"}
${failed.length ? `<h3>Pages that failed to load</h3>
<ul>${failed.map((failure) => `<li>${escapeHtml(failure.url)}${escapeHtml(reason(failure))}</li>`).join("")}</ul>` : ""}
${skipped.length ? `<h3>Pages skipped because robots.txt asked</h3>
<ul>${skipped.map((url) => `<li>${escapeHtml(typeof url === "string" ? url : url.url)}</li>`).join("")}</ul>` : ""}`;
}

// "Passes for the 3 elements listed then. Recheck: the latest full scan
// lists 1 more." Results recorded before coverage was kept say only the result.
function undecidedResult(review) {
  if (!review.result) {
    return `Not yet checked: ${plural(review.element_count, "element", "elements")} on ${plural(review.page_count, "page", "pages")}`;
  }
  const result = resultLabels[review.result];
  if (review.covered_count === null || review.covered_count === undefined) {
    return result;
  }
  const covered = `${result} for the ${review.covered_count} ${review.covered_count === 1 ? "element" : "elements"} listed then.`;
  return review.recheck_count > 0
    ? `${covered} Recheck: the latest full scan lists ${review.recheck_count} more.`
    : covered;
}

// "Checked one by one: 2 passed, 1 failed." Empty when none were.
function elementResultsSentence(results) {
  if (!results) {
    return "";
  }
  const parts = [
    results.passes ? `${results.passes} passed` : "",
    results.fails ? `${results.fails} failed` : "",
    results.not_applicable ? `${results.not_applicable} not applicable` : ""
  ].filter(Boolean);
  return parts.length ? `Checked one by one: ${parts.join(", ")}.` : "";
}

function renderFailingElements(elements, date) {
  if (!elements?.length) {
    return "";
  }
  return `<table>
  <caption>Elements found failing on review</caption>
  <thead><tr><th scope="col">Rule</th><th scope="col">Page</th><th scope="col">Element</th><th scope="col">Note</th><th scope="col">Recorded</th><th scope="col">By</th></tr></thead>
  <tbody>${elements.map((element) => `
        <tr>
          <th scope="row">${escapeHtml(element.rule_id)}</th>
          <td>${escapeHtml(element.page_url)}</td>
          <td class="mono">${escapeHtml(element.selector)}</td>
          <td>${escapeHtml(element.note ?? "")}</td>
          <td>${element.recorded_at ? escapeHtml(date(element.recorded_at)) : ""}</td>
          <td>${escapeHtml(reviewerLabel(element))}</td>
        </tr>`).join("")}</tbody>
</table>`;
}

function renderUndecided(reviews, date) {
  if (reviews.length === 0) {
    return "";
  }
  return `<table>
  <caption>Results axe could not decide, as reviewed (one result per rule, for the elements listed when it was recorded)</caption>
  <thead><tr><th scope="col">Criterion</th><th scope="col">Result</th><th scope="col">Note</th><th scope="col">Recorded</th><th scope="col">By</th></tr></thead>
  <tbody>${reviews.map((review) => `
        <tr>
          <th scope="row">${escapeHtml(review.criteria ?? review.rule_id)}</th>
          <td>${escapeHtml(undecidedResult(review))}${elementResultsSentence(review.element_results) ? ` ${escapeHtml(elementResultsSentence(review.element_results))}` : ""}</td>
          <td>${escapeHtml(review.note ?? "")}</td>
          <td>${review.recorded_at ? escapeHtml(date(review.recorded_at)) : ""}</td>
          <td>${escapeHtml(reviewerLabel(review))}</td>
        </tr>`).join("")}</tbody>
</table>`;
}

// Who made a review: a person's name, or the agent and model, for the person
// who ran it.
function reviewerLabel(item) {
  if (item.checked_by === "agent") {
    return `Agent${item.model ? ` (${item.model})` : ""}${item.recorded_by ? ` for ${item.recorded_by}` : ""}`;
  }
  return item.recorded_by ?? "";
}

function agentSentence(sources) {
  if (!sources?.agent) {
    return "";
  }
  return `<p>${sources.agent} of ${sources.total} recorded results came from an agent; no person has confirmed them.</p>`;
}

// An agent's look at pictures of sample pages. Never a result: it says what
// was looked at, and out of how many pages.
function renderReviewPackets(report) {
  const { totals, items = [] } = report.review_packets ?? {};
  const judged = items.filter((item) => item.verdict);
  if (judged.length === 0) {
    return "";
  }
  const verdicts = { problem: "Problem seen", no_problem_seen: "No problem seen", unclear: "Unclear" };
  const pages = report.pages_checked?.urls?.length;
  return `<h3>Pictures of sample pages, looked at by an agent</h3>
<p>The latest full scan took pictures on ${plural(totals.pages, "page", "pages")}${pages ? ` of the ${pages} it checked` : ""}, and an agent looked at them. This is a sample, not a result for the site, and does not count as one of the checks above. Problems seen here are not findings until someone confirms them.</p>
<table>
  <caption>What the agent saw</caption>
  <thead><tr><th scope="col">Check</th><th scope="col">Page</th><th scope="col">Seen</th><th scope="col">Detail</th><th scope="col">By</th></tr></thead>
  <tbody>${judged.map((item) => `
        <tr>
          <th scope="row">${escapeHtml(packetNames[item.check_id] ?? item.check_id)} (${escapeHtml(item.criteria.join(", "))})</th>
          <td>${escapeHtml(item.page_url)}</td>
          <td>${escapeHtml(verdicts[item.verdict])}</td>
          <td>${escapeHtml(item.reason ?? "")}</td>
          <td>${escapeHtml(reviewerLabel({ ...item, checked_by: "agent" }))}</td>
        </tr>`).join("")}</tbody>
</table>`;
}

const packetNames = { focus: "Focus when pressing Tab", reflow: "Page at 320 pixels wide", "alt-text": "Alt text", "screen-reader": "Read as a screen reader (simulated)" };

function renderManualChecks(checks, date, packets = []) {
  const problemPages = (id) => packets.filter((packet) => packet.check_id === id && packet.verdict === "problem").length;
  const recorded = checks.filter((check) => check.result).length;
  return `<p>${recorded} of ${checks.length} checks recorded. Automated rules cannot make these checks. A person records each one in the dashboard, or an agent records it over MCP; the By column says which.</p>
<table>
  <caption>Checks automated rules cannot make</caption>
  <thead><tr><th scope="col">Check</th><th scope="col">Criteria</th><th scope="col">Result</th><th scope="col">Note</th><th scope="col">Recorded</th><th scope="col">By</th></tr></thead>
  <tbody>${checks.map((check) => `
        <tr>
          <th scope="row">${escapeHtml(check.title)}</th>
          <td>${escapeHtml(check.criteria.join(", "))}</td>
          <td>${escapeHtml(resultLabel(check, "Not yet checked"))}${["passes", "not_applicable"].includes(check.result) && problemPages(check.id) > 0 ? ` But an agent saw a problem in the pictures of ${plural(problemPages(check.id), "sample page", "sample pages")}, listed below.` : ""}</td>
          <td>${escapeHtml(check.note ?? "")}</td>
          <td>${check.recorded_at ? escapeHtml(date(check.recorded_at)) : ""}</td>
          <td>${escapeHtml(reviewerLabel(check))}</td>
        </tr>`).join("")}</tbody>
</table>`;
}

// What was set aside, for the summary: an exception lowers the headline, so
// the headline says how many there are.
function setAsideSentence(waivers, deadline, date) {
  if (waivers.length === 0) {
    return "";
  }
  const falsePositives = waivers.filter((waiver) => waiver.kind === "false_positive").length;
  const accepted = waivers.filter((waiver) => waiver.kind === "accepted");
  const latest = accepted.map((waiver) => waiver.expires_at).sort().at(-1);
  const late = latest && latest.slice(0, 10) > deadline ? ", after the Title II deadline" : "";
  return `${plural(waivers.length, "finding is", "findings are")} set aside: ${falsePositives} marked not an issue, ${accepted.length} accepted until a date${latest ? ` (latest: ${date(latest)}${late})` : ""}. They are not counted above.`;
}

// Tables scroll inside their own labelled region on a narrow screen.
function scrollableTables(html) {
  return html.replace(/<table>([\s\S]*?)<\/table>/g, (table, inner) => {
    const label = (inner.match(/<caption>([\s\S]*?)<\/caption>/)?.[1] ?? "Table").replace(/<[^>]+>/g, "").split(/[.:]/)[0].trim();
    return `<div class="table-scroll" role="region" aria-label="${label}" tabindex="0">${table}</div>`;
  });
}

export function renderComplianceReportHtml(report, { preparedBy = null } = {}) {
  const zone = report.time_zone;
  const date = (value) => formatDate(value, zone);
  const paceDate = (value) => date(value.length === 10 ? `${value}T12:00:00Z` : value);
  // The site by its address, with the dashboard's short name beside it.
  const host = URL.parse(report.scan_target.base_url)?.hostname?.replace(/^www\./, "");
  const site = host && host !== report.scan_target.site_key
    ? `${host} (${report.scan_target.site_key})`
    : report.scan_target.site_key;
  const scan = report.latest_full_scan;
  const summary = report.summary;
  const identity = new URLSearchParams({
    site_key: report.scan_target.site_key,
    environment: report.scan_target.environment,
    branch: report.scan_target.branch
  });
  const formatLink = (format) => escapeHtml(`?${new URLSearchParams([...identity, ["format", format]])}`);
  const criteriaRows = report.criteria.map((row) => `
        <tr>
          <th scope="row">${escapeHtml(row.id ?? "None")}</th>
          <td>${escapeHtml(row.name)}</td>
          <td>${escapeHtml(row.level ?? "")}</td>
          <td>${row.title_ii_required ? "Yes" : "No"}</td>
          ${statuses.map((status) => `<td>${row[status]}</td>`).join("")}
        </tr>`).join("");
  const ignoredRows = report.waivers.map((waiver) => `
        <tr>
          <th scope="row">${escapeHtml(waiver.criteria?.length ? waiver.criteria.join("; ") : waiver.rule_id)}</th>
          <td>${escapeHtml(waiver.severity ?? "")}</td>
          <td>${escapeHtml(waiver.page_url ?? "")}</td>
          <td>${escapeHtml(waiver.kind === "false_positive" ? "Not an issue (false positive)" : `Accepted until ${date(waiver.expires_at)}`)}</td>
          <td>${escapeHtml(waiver.note ?? "No reason recorded")}</td>
          <td>${escapeHtml(waiver.decided_by ?? "Not recorded")}</td>
          <td>${waiver.decided_at ? escapeHtml(date(waiver.decided_at)) : ""}</td>
        </tr>`).join("");
  const notChecked = report.not_checked;
  const notCheckedCount = notChecked ? notChecked.pages_failed.length + notChecked.pages_skipped_by_robots.length : 0;

  const statusSentence = scan
    ? `${plural(summary.open_required, "finding that Title II requires is", "findings that Title II requires are")} not yet fixed (${summary.open_required_not_started} open, ${summary.open_required_in_progress} in progress), on the ${plural(scan.pages_scanned, "page", "pages")} checked.`
    : "No full scan has completed for this site, so there is nothing to report yet.";
  const coverageSentence = scan?.page_limit_reached
    ? `The scan stopped at its ${scan.page_limit}-page limit, so the rest of the site was not checked. These counts cover the checked pages only.`
    : "";

  return scrollableTables(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Accessibility compliance report: ${escapeHtml(site)}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; color: #1d1712; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.8rem; line-height: 1.2; }
  h2 { margin-top: 2rem; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0 2rem; }
  caption { text-align: left; font-weight: 600; margin-bottom: 0.4rem; }
  th, td { border: 1px solid #b9b2a8; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
  td { font-variant-numeric: tabular-nums; }
  thead th { background: #efe9df; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 0.25rem 1rem; }
  dt { font-weight: 600; }
  .summary { border: 2px solid #1d1712; padding: 0.75rem 1rem; margin: 1rem 0; }
  .summary p { margin: 0.3rem 0; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-bottom: 1rem; }
  .toolbar a, .toolbar button { font: inherit; color: #07433f; }
  th, td, dd, p { overflow-wrap: anywhere; }
  thead th { overflow-wrap: normal; }
  .table-scroll { overflow-x: auto; }
  @media (max-width: 40rem) { dl { grid-template-columns: 1fr; } }
  .signoff { margin-top: 3rem; }
  .prepared-by { display: inline-flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; }
  .mono { font-family: ui-monospace, Menlo, monospace; overflow-wrap: anywhere; }
  @media print { .toolbar { display: none; } body { margin: 0; } .table-scroll { overflow: visible; } }
</style>
</head>
<body>
<nav class="toolbar" aria-label="Report">
  <button type="button" onclick="window.print()">Print</button>
  <a href="${formatLink("csv")}">Criteria (CSV)</a>
  <a href="${formatLink("findings-csv")}">Every finding (CSV)</a>
  <a href="${formatLink("json")}">JSON</a>
  <a href="/dashboard">Back to the dashboard</a>
  ${preparedBy ? "" : `<form class="prepared-by" method="get" action="/reports/compliance">
    ${["site_key", "environment", "branch"].map((key) => `<input type="hidden" name="${key}" value="${escapeHtml(report.scan_target[key])}">`).join("")}
    <input type="hidden" name="format" value="html">
    <label for="prepared-by">Your name, printed as Prepared by</label>
    <input id="prepared-by" name="prepared_by" autocomplete="name" required minlength="5">
    <button type="submit">Add</button>
  </form>`}
</nav>
<main>
<h1>Accessibility compliance report: ${escapeHtml(site)}</h1>
<p>${escapeHtml(report.scan_target.base_url)} (${escapeHtml(report.scan_target.environment)} / ${escapeHtml(report.scan_target.branch)}). ${preparedBy ? `Prepared by ${escapeHtml(preparedBy)} on` : "Generated"} ${escapeHtml(formatDateTime(report.generated_at, zone))}. Report ID ${escapeHtml(reportId(report))}.</p>
<section class="summary" aria-labelledby="summary-title">
  <h2 id="summary-title">Summary</h2>
  <p><strong>${escapeHtml(statusSentence)}</strong></p>
  ${coverageSentence ? `<p><strong>${escapeHtml(coverageSentence)}</strong></p>` : ""}
  ${scan ? `<p>Last full scan ${escapeHtml(date(scan.completed_at))}. ${summary.first_full_scan
    ? "This is the site's first full scan."
    : `Since the scan before it${summary.previous_full_scan_at ? ` (${date(summary.previous_full_scan_at)})` : ""}: ${summary.fixed_since_previous ?? 0} fixed, ${summary.new_since_previous ?? 0} new.`}</p>` : ""}
  ${setAsideSentence(report.waivers, report.deadlines[0].date, date) ? `<p>${escapeHtml(setAsideSentence(report.waivers, report.deadlines[0].date, date))}</p>` : ""}
  <p>Fixed: ${summary.resolved_confirmed} confirmed by a scan, ${summary.resolved_claimed} marked fixed and not yet rescanned.</p>
  ${report.manual_checks ? `<p>${escapeHtml(manualChecksSentence(report.manual_checks, report.undecided_reviews ?? [], report.documents ?? []))}</p>` : ""}
  <p>${summary.days_left} days until ${escapeHtml(date(`${report.deadlines[0].date}T12:00:00Z`))}, the deadline for governments serving 50,000 people or more.${summary.pace && paceSentence(summary.pace, paceDate) ? ` ${escapeHtml(paceSentence(summary.pace, paceDate))}` : ""}</p>
${progressChart({ points: report.progress ?? [], deadline: report.deadlines[0].date, date: paceDate })}
</section>
<h2>Standard and deadlines</h2>
<p>${escapeHtml(report.standard)}. The scan may also check WCAG 2.2 criteria, which Title II does not require; those rows say No under "Required for Title II" and do not count toward the summary.</p>
<ul>${report.deadlines.map((deadline) => `<li>${escapeHtml(deadline.applies_to)}: ${escapeHtml(date(`${deadline.date}T12:00:00Z`))}</li>`).join("")}</ul>
<h2>Latest full scan</h2>
${scan ? `<dl>
  <dt>Completed</dt><dd>${escapeHtml(date(scan.completed_at))}</dd>
  <dt>Pages checked</dt><dd>${scan.pages_scanned}${scan.page_limit_reached ? `. <strong>The scan stopped at its ${scan.page_limit}-page limit, so the rest of the site was not checked.</strong> Counts below cover these pages only.` : ""}</dd>
  <dt>Pages that failed to load</dt><dd>${notCheckedCount === 0 ? "None" : `${plural(notChecked.pages_failed.length, "page", "pages")}${notChecked.pages_skipped_by_robots.length ? `; ${plural(notChecked.pages_skipped_by_robots.length, "more page was", "more pages were")} skipped because robots.txt asked` : ""}`}</dd>
  <dt>Broken links</dt><dd>${(report.broken_links ?? []).length === 0 ? "None found" : `${plural(report.broken_links.length, "link leads", "links lead")} to a page that no longer exists: ${report.broken_links.slice(0, 20).map((item) => escapeHtml(item.url)).join(", ")}${report.broken_links.length > 20 ? ", and more in the dashboard" : ""}. Title II does not require working links, but a missing page can hide content people need.`}</dd>
  <dt>Rules</dt><dd>${escapeHtml(scan.compliance_profile ?? "")}</dd>
  <dt>Engine</dt><dd>${escapeHtml(`${scan.engine ?? ""} ${scan.engine_version ?? ""}`.trim())}${chromiumVersion(scan.browser_version) ? `, Chromium ${escapeHtml(scan.browser_version)}` : ""}</dd>
</dl>` : "<p>No full scan has completed for this site.</p>"}
${(report.deleted_runs ?? []).length ? `<h3>Deleted scans</h3>
<ul>${report.deleted_runs.map((item) => `<li>${escapeHtml(`${item.mode === "full" ? "Full scan" : "Partial scan"} of ${date(item.completed_at ?? item.started_at)} deleted by ${item.deleted_by} on ${date(item.deleted_at)}.`)}</li>`).join("")}</ul>` : ""}
<h2>Findings</h2>
<dl>
  <dt>Open (not started)</dt><dd>${report.totals.open} (critical ${report.open_by_severity.critical}, serious ${report.open_by_severity.serious}, moderate ${report.open_by_severity.moderate}, minor ${report.open_by_severity.minor})</dd>
  <dt>In progress</dt><dd>${report.totals.in_progress}</dd>
  <dt>Resolved (fixed)</dt><dd>${report.totals.resolved} (${summary.resolved_confirmed} confirmed by a scan)</dd>
  <dt>Ignored</dt><dd>${report.totals.ignored}</dd>
</dl>
<table>
  <caption>Findings by WCAG success criterion. A finding that fails two criteria is counted under each, so a column can add up to more than the total above.</caption>
  <thead><tr><th scope="col">Criterion</th><th scope="col">Name</th><th scope="col">Level</th><th scope="col">Required for Title II</th><th scope="col">Open</th><th scope="col">In progress</th><th scope="col">Resolved</th><th scope="col">Ignored</th></tr></thead>
  <tbody>${criteriaRows}</tbody>
</table>
${(report.claimed_fixed ?? []).length ? `<table>
  <caption>Marked fixed by a person, not yet confirmed by a scan</caption>
  <thead><tr><th scope="col">Criterion</th><th scope="col">Page</th><th scope="col">Marked fixed by</th><th scope="col">On</th></tr></thead>
  <tbody>${report.claimed_fixed.map((item) => `
        <tr>
          <th scope="row">${escapeHtml(item.criteria.join(", ") || item.rule_id)}</th>
          <td>${escapeHtml(item.page_url ?? "")}</td>
          <td>${escapeHtml(item.marked_by ?? "")}</td>
          <td>${item.marked_at ? escapeHtml(date(item.marked_at)) : ""}</td>
        </tr>`).join("")}</tbody>
</table>` : ""}
<h2>Ignored findings</h2>
${report.waivers.length ? `<table>
  <caption>Findings marked ignored: false positives, and issues accepted until a date, when they reopen</caption>
  <thead><tr><th scope="col">Criterion</th><th scope="col">Severity</th><th scope="col">Page</th><th scope="col">Decision</th><th scope="col">Reason</th><th scope="col">Decided by</th><th scope="col">Decided on</th></tr></thead>
  <tbody>${ignoredRows}</tbody>
</table>` : "<p>No findings are ignored.</p>"}
<h2>Documents</h2>
${report.documents?.length ? `<p>The latest full scan found ${plural(report.documents.length, "linked document", "linked documents")}. Title II covers them, and each needs a review.${report.documents.some((document) => document.machine_check) ? " veraPDF checked PDFs against PDF/UA-1. Its failures are listed with the findings, on the PDF. veraPDF cannot judge reading order or alt text quality, so a PDF that passes still needs a review." : ""} Office files are not machine-checked.</p>
<table>
  <caption>Documents linked from the pages checked</caption>
  <thead><tr><th scope="col">Document</th><th scope="col">Type</th><th scope="col">Linked from</th><th scope="col">Machine check</th><th scope="col">Reviewed</th><th scope="col">By</th></tr></thead>
  <tbody>${report.documents.map((document) => `
        <tr>
          <th scope="row">${escapeHtml(document.url)}</th>
          <td>${escapeHtml(document.type.toUpperCase())}</td>
          <td>${document.linked_from.map(escapeHtml).join("<br>")}</td>
          <td>${escapeHtml(machineCheckLabel(document.machine_check))}</td>
          <td>${escapeHtml(resultLabel(document, "Not yet"))}</td>
          <td>${escapeHtml(reviewerLabel(document))}</td>
        </tr>`).join("")}</tbody>
</table>` : report.documents_collected === false
  ? "<p>This scan did not list linked documents. Run a new full scan to list them.</p>"
  : "<p>The latest full scan found no linked documents.</p>"}
<h2>Manual checks</h2>
${agentSentence(report.review_sources)}
${renderManualChecks(report.manual_checks ?? [], date, report.review_packets?.items)}
${renderReviewPackets(report)}
${renderUndecided(report.undecided_reviews ?? [], date)}
${renderFailingElements(report.failing_elements, date)}
${renderReportedIssues(report.reported_issues ?? [], date)}
${renderHints(report.hints)}
<h2>Limits of this report</h2>
<p>${escapeHtml(report.limits)}</p>
<p>Names are typed by each person and are not verified: the dashboard has no accounts.</p>
<section class="signoff" aria-labelledby="signoff-title">
  <h2 id="signoff-title">Review</h2>
  <p>Reviewed by ______________________________ &nbsp; Date ______________</p>
</section>
${scan ? renderPagesAppendix(report.pages_checked, notChecked) : ""}
</main>
</body>
</html>
`);
}

// Problems people and agents found that the scans did not.
function renderReportedIssues(issues, date) {
  if (issues.length === 0) {
    return "";
  }
  const status = { open: "Open", fixed: "Fixed", not_an_issue: "Not an issue" };
  return `<h3>Reported by people and agents</h3>
<p>Problems found by hand that the automated scans did not flag. Names are as typed.</p>
<table>
  <thead><tr><th scope="col">Criterion</th><th scope="col">Page</th><th scope="col">What is wrong</th><th scope="col">Reported</th><th scope="col">Status</th></tr></thead>
  <tbody>${issues.map((issue) => `
    <tr>
      <th scope="row">${escapeHtml(`${issue.criterion} ${issue.criterion_name ?? ""}`.trim())}</th>
      <td>${escapeHtml(issue.page_url)}${issue.selector ? `<br><code>${escapeHtml(issue.selector)}</code>` : ""}</td>
      <td>${escapeHtml(issue.description)}</td>
      <td>${escapeHtml(`${issue.reported_by}, ${date(issue.created_at)}`)}</td>
      <td>${escapeHtml(status[issue.status] ?? issue.status)}${issue.status !== "open" ? escapeHtml(`: ${issue.updated_by ?? ""}, ${date(issue.updated_at)}${issue.note ? `. ${issue.note}` : ""}`) : ""}</td>
    </tr>`).join("")}</tbody>
</table>`;
}

// Hints from the latest full scan: not counted as failures.
function renderHints(hints) {
  if (!hints) {
    return "";
  }
  const parts = [];
  if (hints.keyboard?.element_count) {
    parts.push(`the keyboard check flagged ${hints.keyboard.element_count} element(s) on ${hints.keyboard.page_count} page(s)`);
  }
  if (hints.advisory?.element_count) {
    parts.push(`best-practice rules flagged ${hints.advisory.element_count} element(s) on ${hints.advisory.page_count} page(s)`);
  }
  return parts.length === 0 ? "" : `<p>Hints, not counted as failures: in the latest full scan, ${escapeHtml(parts.join(", and "))}. They often point at a failure a person should review.</p>`;
}
