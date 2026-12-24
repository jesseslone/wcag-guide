import { plainFailure } from "/plain-failure.js";
import { paceSentence } from "/pace-sentence.js";
import { progressChart } from "/progress-chart.js";

const findingStatuses = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved (fixed)" },
  { value: "ignored", label: "Ignored" }
];

// Where a group's fix most likely lives, in words.
const fixSurfaceText = {
  shared_component: "Likely a shared component: fix it once where the component is defined, and every page that uses it is fixed.",
  shared_css_token: "Likely a shared style: a color or CSS variable used across pages.",
  shared_template: "Likely the page template that every page is built from.",
  content_specific: "Likely this page's own content, edited where the page is written."
};
const findingSeverities = [
  { value: "critical", label: "Critical" },
  { value: "serious", label: "Serious" },
  { value: "moderate", label: "Moderate" },
  { value: "minor", label: "Minor" }
];
// How each finding changed since the scan before.
const findingDiffStatuses = [
  { value: "new", label: "New" },
  { value: "persistent", label: "Still there" },
  { value: "resolved", label: "Fixed" }
];

const emptyRunFindingFilters = Object.freeze({
  status: "",
  severity: "",
  rule_id: "",
  path_prefix: "",
  diff_status: "",
  repeats: "collapse"
});

// Everything the run view holds about one run. Replaced when the person
// opens a different run, so nothing typed or chosen on one run leaks to the next.
function freshRunDetail(hvtGroupLevel = "component_cluster") {
  return {
  loading: false,
  error: "",
  run: null,
  findingsLoading: false,
  findingsError: "",
  findings: [],
  hvtGroupsLoading: false,
  hvtGroupsError: "",
  hvtGroups: [],
  selectedHvtGroupId: null,
  hvtGroupLevel,
  findingsTotal: 0,
  findingsPage: 1,
  findingsPageSize: 50,
  // Applied filters drive what is loaded; draftFilters hold what the
  // person has typed but not applied.
  filters: { ...emptyRunFindingFilters },
  draftFilters: { ...emptyRunFindingFilters },
  rescanError: "",
  rescanSubmitting: "",
  rescanForms: {
    full: { reason: "" },
    path: { path_prefix: "", reason: "" },
    page: { page_url: "", reason: "" }
  }
};
}

const defaultNewScan = Object.freeze({
  site_key: "",
  environment: "production",
  rescan_every_days: "7",
  branch: "main",
  base_url: "",
  compliance_profile_id: "",
  reason: "",
  max_pages: 250,
  max_depth: 4,
  concurrency: 4,
  retries: 1,
  path_allowlist: "",
  path_denylist: "",
  seed_urls: "",
  dark_mode: "",
  check_pdfs_off: "",
  review_packets: ""
});

const state = {
  route: parseRoute(),
  runs: {
    loading: false,
    error: "",
    items: [],
    total: 0,
    page: 1,
    pageSize: 25,
    filters: { site_key: "", environment: "", branch: "" },
    draftFilters: { site_key: "", environment: "", branch: "" }
  },
  runDetail: freshRunDetail(),
  complianceProfiles: {
    loading: false,
    error: "",
    items: [],
    defaultProfileId: ""
  },
  findingDetail: {
    loading: false,
    error: "",
    item: null,
    statusHistory: [],
    evidence: [],
    submitting: false,
    submitError: "",
    form: {
      status: "open",
      note: "",
      ignore_kind: "accepted",
      accepted_until: ""
    }
  },
  portfolio: { loading: false, error: "", data: null },
  activeRuns: [],
  // Rescans launched here that have finished, kept until dismissed so the
  // person sees what each one found.
  rescanResults: [],
  reviewDrafts: {},
  // No accounts: each person names themself once, in this browser.
  yourName: (() => { try { return localStorage.getItem("wcag-guide-name") ?? ""; } catch { return ""; } })(),
  modal: {
    kind: "",
    submitting: false,
    error: "",
    deleteRun: null,
    isRescan: false,
    newScan: { ...defaultNewScan }
  }
};

let pollHandle = null;
let lastAlignedSelectionKey = "";

function parseRoute() {
  const rawHash = window.location.hash.replace(/^#/, "") || "/runs";
  const url = new URL(rawHash.startsWith("/") ? `http://local${rawHash}` : `http://local/${rawHash}`);
  const parts = url.pathname.split("/").filter(Boolean);

  if (parts[0] === "runs" && parts[1]) {
    return {
      view: "run-detail",
      runId: parts[1],
      findingId: url.searchParams.get("finding")
    };
  }

  return {
    view: "runs",
    findingId: null
  };
}

function setRoute(route) {
  window.location.hash = route;
}

async function apiFetch(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {})
    }
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message = payload?.error?.message ?? `Request failed with status ${response.status}`;
    const error = new Error(message);
    error.code = payload?.error?.code ?? null;
    error.details = payload?.error ?? null;
    throw error;
  }

  return payload;
}

function qs(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).then(() => {
    // brief visual feedback handled via CSS animation
  }).catch(() => {
    // fallback: select-all in a temp textarea
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  });
}

function formatDateTime(value) {
  if (!value) {
    return "Not finished";
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) {
    return value;
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(parsed);
}

function renderBadge(value, kind = value) {
  return `<span class="pill ${escapeHtml(kind)}">${escapeHtml(String(value).replaceAll("_", " "))}</span>`;
}

function pathFromUrl(value) {
  try {
    return new URL(value).pathname;
  } catch {
    return value;
  }
}

// The hand-written guide for a rule; the generic one only when asked, for
// rules with no scanner help either.
function getFindingGuidance(ruleId, { generic = true } = {}) {
  const catalog = {
    "page-has-heading-one": {
      title: "Add a clear page-level H1",
      summary: "Each page should have one primary heading that identifies the page content.",
      whereToLook: "Check the page template or page-header component. The H1 is often missing because the visual title is rendered as a div or lower-level heading.",
      options: [
        "Promote the visible page title to an h1 element.",
        "Ensure there is only one primary page title, not multiple competing H1s.",
        "If the page title is injected by a layout component, fix it once in the template."
      ]
    },
    "heading-order": {
      title: "Fix heading hierarchy",
      summary: "Headings should step through the page structure in order so assistive technology can understand the outline.",
      whereToLook: "Review the content block or component around the reported selector. Look for skipped heading levels such as h1 to h3 or h2 to h4.",
      options: [
        "Use the next logical heading level instead of skipping.",
        "If styling is driving the wrong heading tag, keep the semantic heading and change the CSS instead.",
        "Check reusable card and section-heading components for repeated misuse."
      ]
    },
    "empty-heading": {
      title: "Remove or populate empty headings",
      summary: "A heading element exists, but it has no accessible text.",
      whereToLook: "Inspect the exact element matched by the selector. Empty headings often come from placeholder markup or hidden dynamic content that never renders.",
      options: [
        "Add meaningful heading text.",
        "Remove the empty heading if it is not needed.",
        "If content is injected dynamically, confirm it always renders before the heading is exposed."
      ]
    },
    "color-contrast": {
      title: "Increase text contrast",
      summary: "The foreground and background colors do not provide enough contrast for readable text.",
      whereToLook: "Inspect the CSS applied to the selector. This often comes from theme tokens, button styles, muted text, or links placed on colored cards.",
      options: [
        "Darken the text color, lighten the background, or both.",
        "Fix the shared CSS token if the problem appears on many pages.",
        "Recheck hover, focus, and disabled states, not just the default state."
      ]
    },
    "image-alt": {
      title: "Add alternative text to informative images",
      summary: "Images that convey meaning need an alt attribute that describes their purpose.",
      whereToLook: "Check the image component or CMS field used to render the image.",
      options: [
        "Add concise alt text that communicates the image’s function or content.",
        "Use empty alt text only for decorative images.",
        "If many images are affected, fix the template or content entry workflow."
      ]
    },
    label: {
      title: "Associate labels with form controls",
      summary: "Inputs need programmatic labels so screen readers can identify them.",
      whereToLook: "Inspect the form control and the surrounding label markup. Custom form components commonly lose the label association.",
      options: [
        "Use a label element tied to the input via for and id.",
        "Wrap the input inside the label if appropriate.",
        "For custom widgets, use the correct accessible name pattern and verify it in the rendered DOM."
      ]
    },
    "link-name": {
      title: "Give links an accessible name",
      summary: "Links need visible or programmatic text that explains where they go.",
      whereToLook: "Look for icon-only links, empty anchors, or links whose text is visually hidden incorrectly.",
      options: [
        "Add descriptive visible link text.",
        "Use aria-label only when there is no appropriate visible text option.",
        "If the issue comes from a shared icon-link component, fix it once there."
      ]
    },
    "button-name": {
      title: "Give buttons an accessible name",
      summary: "Buttons need text or another accessible naming mechanism so their purpose is announced.",
      whereToLook: "Inspect icon buttons, menu toggles, and custom controls rendered as buttons.",
      options: [
        "Add visible button text where possible.",
        "Use aria-label for icon-only buttons when visible text is not appropriate.",
        "Confirm the accessible name stays accurate across open/closed states."
      ]
    },
    "document-title": {
      title: "Set a meaningful document title",
      summary: "Each page should have a descriptive title element so users can identify it in browser tabs and assistive technology.",
      whereToLook: "Check the page template, router-level metadata, or CMS title mapping.",
      options: [
        "Set a unique, descriptive title for each page.",
        "Include the page topic before the site name where possible.",
        "Fix the layout or head-management utility if the issue spans many pages."
      ]
    },
    "duplicate-id": {
      title: "Remove duplicate IDs",
      summary: "IDs must be unique within the page so labels, scripts, and ARIA references point to the correct element.",
      whereToLook: "Inspect repeated widgets, form fields, or accordion components rendered from shared templates.",
      options: [
        "Generate unique IDs for repeated components.",
        "Avoid hard-coded IDs in reusable partials.",
        "If labels or aria-describedby rely on the ID, update those references too."
      ]
    },
    "aria-required-children": {
      title: "Add the required child roles",
      summary: "Some ARIA roles only work when specific child roles are present beneath them.",
      whereToLook: "Inspect custom widgets such as menus, tablists, lists, trees, or radiogroups.",
      options: [
        "Use native HTML controls when possible instead of custom ARIA widgets.",
        "If you must use ARIA, add the required child roles and verify the full pattern.",
        "Check keyboard behavior too; role fixes alone are not enough."
      ]
    },
    "aria-prohibited-attr": {
      title: "Remove unsupported ARIA attributes",
      summary: "The element has an ARIA attribute that is not allowed for that role or element.",
      whereToLook: "Review custom components that add ARIA generically across many element types.",
      options: [
        "Remove the prohibited ARIA attribute.",
        "Use the correct native element or role instead of patching semantics with extra ARIA.",
        "Audit shared component wrappers that may be applying the same invalid attribute repeatedly."
      ]
    },
    "html-has-lang": {
      title: "Set the page language",
      summary: "The root html element should declare the page language so screen readers use the correct pronunciation rules.",
      whereToLook: "Check the top-level document template or server-rendered layout.",
      options: [
        "Set lang on the html element, typically to en for English content.",
        "If the site supports multiple languages, ensure each page sets the correct value dynamically."
      ]
    },
    "landmark-unique": {
      title: "Make landmark labels unique",
      summary: "Landmarks with the same role should have distinct labels when there is more than one of them.",
      whereToLook: "Review repeated navigation, complementary, or region landmarks on the page.",
      options: [
        "Add unique accessible labels to repeated landmarks.",
        "Remove redundant landmarks that do not add navigation value."
      ]
    },
    "landmark-complementary-is-top-level": {
      title: "Keep complementary landmarks top-level",
      summary: "Complementary landmarks should not be deeply nested in a way that obscures the page structure.",
      whereToLook: "Inspect sidebar or aside regions placed inside nested containers or repeated cards.",
      options: [
        "Move the aside/complementary region to a more appropriate top-level section.",
        "If the content is not truly complementary landmark content, use a regular div or section instead."
      ]
    }
  };

  return catalog[ruleId] ?? (generic ? {
    title: "Review the rule and the affected element",
    summary: "This finding needs manual review in the context of the reported selector and page.",
    whereToLook: "Start with the selector and snippet shown below. Check the shared template or component that renders this pattern.",
    options: [
      "Inspect the affected element in the browser and compare it with the rule name.",
      "Check whether the issue comes from a shared component, layout, or CSS token.",
      "Verify the fix with a rescan of the page after making the change."
    ]
  } : null);
}

function renderField({
  form = "",
  required = false,
  label,
  name,
  value = "",
  type = "text",
  placeholder = "",
  options = null,
  includeEmpty = true
}) {
  const id = form ? `${form}-${name}` : name;
  if (type === "select") {
    const normalizedOptions = options.map((option) => typeof option === "string"
      ? { value: option, label: option.replaceAll("_", " ") }
      : option
    );
    return `
      <div class="field">
        <label for="${escapeHtml(id)}">${escapeHtml(label)}</label>
        <select id="${escapeHtml(id)}" name="${escapeHtml(name)}" ${required ? "required" : ""}>
          ${includeEmpty ? '<option value="">All</option>' : ""}
          ${normalizedOptions.map((option) => `
            <option value="${escapeHtml(option.value)}" ${value === option.value ? "selected" : ""}>${escapeHtml(option.label)}</option>
          `).join("")}
        </select>
      </div>
    `;
  }

  if (type === "textarea") {
    return `
      <div class="field">
        <label for="${escapeHtml(id)}">${escapeHtml(label)}</label>
        <textarea id="${escapeHtml(id)}" name="${escapeHtml(name)}" placeholder="${escapeHtml(placeholder)}" ${required ? "required" : ""}>${escapeHtml(value)}</textarea>
      </div>
    `;
  }

  return `
    <div class="field">
      <label for="${escapeHtml(id)}">${escapeHtml(label)}</label>
      <input
        id="${escapeHtml(id)}"
        name="${escapeHtml(name)}"
        type="${escapeHtml(type)}"
        value="${escapeHtml(value)}"
        placeholder="${escapeHtml(placeholder)}"
        ${required ? "required" : ""}
      >
    </div>
  `;
}

function getComplianceProfile(profileId) {
  return state.complianceProfiles.items.find((profile) => profile.id === profileId) ?? null;
}

function getSelectedModalComplianceProfile() {
  const selectedId = state.modal.newScan.compliance_profile_id || state.complianceProfiles.defaultProfileId;
  return getComplianceProfile(selectedId);
}

function renderTagPills(tags = []) {
  if (!Array.isArray(tags) || tags.length === 0) {
    return '<p class="hint">No tags published for this item.</p>';
  }

  return `
    <div class="tag-list">
      ${tags.map((tag) => `<span class="tag-chip">${escapeHtml(tag)}</span>`).join("")}
    </div>
  `;
}

function hasEnrichedGuidance(finding) {
  const metadata = finding.rule_metadata ?? {};
  return Boolean(
    metadata.rule_help ||
    metadata.rule_description ||
    metadata.rule_help_url ||
    (Array.isArray(metadata.rule_tags) && metadata.rule_tags.length > 0)
  );
}

function renderLoading(message) {
  return `<div class="loading">${escapeHtml(message)}</div>`;
}

// "Showing 51–100 of 120 findings" with previous/next buttons. list names the
// collection for the page-list action; noun names it for people.
function renderPager({ list, noun, page, pageSize, total }) {
  if (!total) {
    return "";
  }
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  return `
    <nav class="pager" aria-label="${escapeHtml(noun)} pages">
      <p class="pager-count">Showing ${first}–${last} of ${total} ${escapeHtml(noun)}</p>
      ${lastPage > 1 ? `
        <button class="button-secondary button-inline" type="button" data-action="page-list" data-list="${list}" data-page="${page - 1}" aria-label="Previous page of ${escapeHtml(noun)}" ${page <= 1 ? "disabled" : ""}>Previous</button>
        <button class="button-secondary button-inline" type="button" data-action="page-list" data-list="${list}" data-page="${page + 1}" aria-label="Next page of ${escapeHtml(noun)}" ${page >= lastPage ? "disabled" : ""}>Next</button>
      ` : ""}
    </nav>
  `;
}

// A finding's headline: the WCAG success criteria it fails, or the axe rule
// when the rule maps to none (best practices).
function findingTitle(finding) {
  const criteria = finding.rule_metadata?.wcag?.criteria ?? [];
  if (criteria.length === 0) {
    return finding.rule_id;
  }
  return criteria.map((criterion) => `${criterion.id} ${criterion.name ?? ""}`.trim()).join(", ");
}

// What the page rescan found, said from the scan, then the status the
// finding has now (the scan reopens a resolved one; others keep theirs).
function describeVerifyResult(finding, run, statusBefore) {
  if (run && run.state !== "completed") {
    return `The rescan did not finish, so it proves nothing. ${describeRescanResult(run)}`;
  }
  if (finding.status === "resolved") {
    return "The rescan did not find this issue.";
  }
  return statusBefore === "resolved" && finding.status === "open"
    ? "The rescan found this issue again, so it is open again."
    : `The rescan found this issue again. Its status stays ${statusLabel(finding.status)}.`;
}

function statusLabel(status) {
  return String(status ?? "none").replaceAll("_", " ");
}

// axe writes "Fix any of the following:" then indented lines. Keep the shape.
function renderFailureSummary(text) {
  const blocks = [];
  for (const line of String(text).split(/\n/).map((item) => item.trim()).filter(Boolean)) {
    if (/^Fix (any|all) of the following:?$/i.test(line)) {
      blocks.push({ heading: line, items: [] });
    } else if (blocks.length > 0) {
      blocks.at(-1).items.push(line);
    } else {
      blocks.push({ heading: null, items: [line] });
    }
  }
  return blocks.map((block) => `
    ${block.heading ? `<p><strong>${escapeHtml(block.heading)}</strong></p>` : ""}
    <ul>${block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
  `).join("");
}

// Whether a fix is claimed or confirmed, and any page rescan in flight.
function renderVerification(finding) {
  const parts = [];
  const verifying = state.findingDetail.verifying;
  if (verifying && verifying.findingId === finding.id) {
    const active = state.activeRuns.some((run) => run.id === verifying.runId);
    parts.push(active
      ? '<p class="callout">Rescanning this page. The result shows here when the scan finishes.</p>'
      : `<p class="callout">${describeVerifyResult(finding, state.rescanResults.find((run) => run.id === verifying.runId), verifying.statusBefore)}</p>`);
  }
  if (finding.status !== "resolved" && finding.latest_instance?.detected_at) {
    parts.push(`<p class="hint">Last found by a scan on ${escapeHtml(formatDateTime(finding.latest_instance.detected_at))}.</p>`);
  }
  if (finding.verification?.state === "confirmed") {
    const runLink = finding.verification.confirmed_by_run_id
      ? ` (<a href="#/runs/${escapeHtml(finding.verification.confirmed_by_run_id)}">see the scan</a>)`
      : "";
    parts.push(`<p class="hint"><strong>Confirmed fixed by a scan on ${escapeHtml(formatDateTime(finding.verification.confirmed_at))}</strong>${runLink}.</p>`);
  } else if (finding.verification?.state === "claimed") {
    parts.push('<p class="hint">Marked resolved. No scan has confirmed the fix yet. Rescan this page to check it.</p>');
  }
  return parts.join("");
}

function renderTitleIiNote(finding) {
  const wcag = finding.rule_metadata?.wcag;
  if (!wcag || wcag.title_ii_required) {
    return "";
  }
  return '<span class="pill pill-muted" title="Not required by WCAG 2.1 AA, the ADA Title II standard">Beyond Title II</span>';
}

// Text a person can copy with one click or keypress.
// Rows keep their copy button off the Tab order: the finding pane has the same
// one, so a keyboard user tabs once per row.
function renderCopyable(text, kind, extraClass = "", { tabStop = true } = {}) {
  return `<button type="button" class="copyable mono ${extraClass}" ${tabStop ? "" : 'tabindex="-1"'} data-copy="${escapeHtml(text)}" title="Copy ${kind}" aria-label="Copy ${kind}: ${escapeHtml(text.length > 80 ? `${text.slice(0, 80)}…` : text)}">${escapeHtml(text)}</button>`;
}

function renderEmpty(title, body) {
  return `
    <div class="empty-state">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(body)}</p>
    </div>
  `;
}

function renderError(title, body) {
  return `
    <div class="error-state">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(body)}</p>
    </div>
  `;
}

function splitLines(value) {
  return String(value ?? "")
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function renderNav() {
  return "";
}

function currentTheme() {
  return document.documentElement.getAttribute("data-theme") || "light";
}

function setTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("wcag-guide-theme", theme);
}

function renderThemeSwitcher() {
  const active = currentTheme();
  const themes = [
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
    { id: "code", label: "Code" }
  ];
  return `<div class="theme-switcher">${themes.map((t) =>
    `<button class="theme-btn${t.id === active ? " theme-btn--active" : ""}" data-action="set-theme" data-theme-choice="${t.id}" aria-pressed="${t.id === active}">${t.label}</button>`
  ).join("")}</div>`;
}

function renderHero() {
  const activeCount = state.activeRuns.filter((run) => run.state === "queued" || run.state === "running").length;

  return `
    <section class="hero">
      <div class="hero-copy">
        <div class="hero-copy-row">
          <h1>WCAG-Guide</h1>
        </div>
      </div>
      <div class="hero-panel">
        <div class="stats">
          ${activeCount > 0 ? `<div class="stat-card">
            <div class="stat-label">Active Runs</div>
            <div class="stat-value">${activeCount}</div>
          </div>` : ""}
          <div class="stat-card who">
            <div class="stat-label">Recording as</div>
            <button class="button-link who-button" type="button" data-action="change-name">${isPersonName(state.yourName) ? escapeHtml(state.yourName) : "Add your name"}</button>
          </div>
        </div>
        <div class="hero-actions">
          <button class="button-secondary" type="button" data-action="open-invite-modal">Invite</button>
          ${renderThemeSwitcher()}
        </div>
      </div>
    </section>
  `;
}

function formatDeadline(isoDate) {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const titleIiDeadline = "2027-04-26";

// An exception past the deadline, or with a one-word reason, is allowed but
// flagged: the report prints both.
function renderIgnoreWarnings(form) {
  const warnings = [];
  if ((form.ignore_kind || "accepted") === "accepted" && (form.accepted_until || "") > titleIiDeadline) {
    warnings.push(`That date is after the Title II deadline of ${formatDeadline(titleIiDeadline)}.`);
  }
  const reason = String(form.note ?? "").trim();
  if (reason && reason.length < 15) {
    warnings.push("A reason needs at least 15 characters: the report prints it as the reason for the decision.");
  }
  return warnings.map((text) => `<p class="hint warning-text">${escapeHtml(text)}</p>`).join("");
}

function reportHref(target) {
  const params = { site_key: target.site_key, environment: target.environment, branch: target.branch, format: "html" };
  if (isPersonName(state.yourName)) {
    params.prepared_by = state.yourName;
  }
  return `/reports/compliance?${new URLSearchParams(params)}`;
}

// One row per site: coverage and what Title II still requires, under the
// days left before the deadline.
function renderSitesPanel() {
  const { portfolio } = state;
  if (portfolio.error) {
    return renderError("Sites could not be loaded", portfolio.error);
  }
  if (!portfolio.data) {
    return "";
  }
  const [first] = portfolio.data.deadlines;
  const rows = portfolio.data.sites.map((site) => `
    <tr>
      <th scope="row">
        ${site.last_full_scan
          ? `<a href="#/runs/${escapeHtml(site.last_full_scan.id)}"><strong>${escapeHtml(site.scan_target.site_key)}</strong></a>`
          : `<strong>${escapeHtml(site.scan_target.site_key)}</strong>`}<br>
        <span class="subtle">${escapeHtml(site.scan_target.environment)} / ${escapeHtml(site.scan_target.branch)}</span>
      </th>
      <td>${site.last_full_scan ? `
        ${escapeHtml(formatAge(site.last_full_scan.age_days))}${site.last_full_scan.stale ? ' <span class="pill pill-warn">Out of date</span>' : ""}<br>
        <span class="subtle">${escapeHtml(formatDateTime(site.last_full_scan.completed_at))}, ${plural(site.last_full_scan.pages_scanned, "page", "pages")}${site.last_full_scan.page_limit_reached ? ", limit reached: rest of site not checked" : ""}</span>
      ` : '<span class="subtle">No full scan yet</span>'}</td>
      <td>${site.open_total}</td>
      <td>${site.open_required}</td>
      <td>${site.open_by_severity.critical}</td>
      <td>${site.open_by_severity.serious}</td>
      <td>${site.last_full_scan?.first_full_scan
        ? "First full scan"
        : site.last_full_scan?.fixed_since_previous != null
          ? `${site.last_full_scan.fixed_since_previous} fixed, ${site.last_full_scan.new_since_previous} new`
          : ""}${paceSentence(site.pace, paceDay) ? `<br><span class="subtle">${escapeHtml(paceSentence(site.pace, paceDay))}</span>` : ""}</td>
      <td>
        ${renderRescanSelect(site.scan_target)}
        ${state.portfolio.notice?.siteKey === site.scan_target.site_key ? `<p class="hint">${escapeHtml(state.portfolio.notice.text)}</p>` : ""}
        ${site.next_rescan_at && state.portfolio.notice?.siteKey !== site.scan_target.site_key ? `<p class="hint">Next scan ${escapeHtml(formatDateTime(site.next_rescan_at))}</p>` : ""}
      </td>
      <td><a href="${escapeHtml(reportHref(site.scan_target))}" target="_blank" rel="noopener">Report</a></td>
    </tr>
  `).join("");
  return `
    <section class="panel" aria-labelledby="sites-title">
      <div class="section-head">
        <h2 id="sites-title">Sites</h2>
        ${first ? `<p class="deadline"><strong>${first.days_left} days until ${escapeHtml(formatDeadline(first.date))}</strong>, the Title II deadline for governments serving 50,000 people or more.</p>` : ""}
      </div>
      <p class="hint">Not yet fixed counts open and in-progress findings. Critical and serious break that total down; "Required by Title II" is the part WCAG 2.1 A and AA requires.</p>
      ${portfolio.data.sites.length === 0 ? renderEmpty("No sites yet", "Add a site and start a scan.") : `
        <div class="table-shell"><div class="table-scroll" role="region" aria-label="Sites table" tabindex="0">
          <table>
            <thead>
              <tr>
                <th scope="col">Site</th>
                <th scope="col">Last full scan</th>
                <th scope="col">Not yet fixed</th>
                <th scope="col">Required by Title II</th>
                <th scope="col">Critical</th>
                <th scope="col">Serious</th>
                <th scope="col">Since the scan before</th>
                <th scope="col">Rescan</th>
                <th scope="col"><span class="visually-hidden">Compliance report</span></th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
            ${portfolio.data.totals && portfolio.data.sites.length > 1 ? `<tfoot><tr>
              <th scope="row">All ${portfolio.data.totals.sites} sites</th>
              <td></td>
              <td>${portfolio.data.totals.open_total}</td>
              <td>${portfolio.data.totals.open_required}</td>
              <td>${portfolio.data.totals.open_by_severity.critical}</td>
              <td>${portfolio.data.totals.open_by_severity.serious}</td>
              <td colspan="3">${portfolio.data.totals.resolved_total} fixed so far</td>
            </tr></tfoot>` : ""}
          </table>
        </div></div>
      `}
    </section>
  `;
}

const rescanChoices = [
  { days: "", label: "Off" },
  { days: "1", label: "Every day" },
  { days: "7", label: "Every week" },
  { days: "30", label: "Every 30 days" }
];

function renderRescanSelect(target) {
  const current = target.rescan_every_days == null ? "" : String(target.rescan_every_days);
  const choices = rescanChoices.some((choice) => choice.days === current)
    ? rescanChoices
    : [...rescanChoices, { days: current, label: `Every ${current} days` }];
  return `
    <select id="rescan-${escapeHtml([target.site_key, target.environment, target.branch].join("-").replace(/[^A-Za-z0-9_-]/g, "_"))}" data-action="set-rescan" aria-label="Rescan ${escapeHtml(target.site_key)}"
      data-site-key="${escapeHtml(target.site_key)}" data-environment="${escapeHtml(target.environment)}" data-branch="${escapeHtml(target.branch)}">
      ${choices.map((choice) => `<option value="${choice.days}" ${choice.days === current ? "selected" : ""}>${escapeHtml(choice.label)}</option>`).join("")}
    </select>
  `;
}

async function saveRescanSchedule(select) {
  const { siteKey, environment, branch } = select.dataset;
  const days = select.value === "" ? null : Number.parseInt(select.value, 10);
  try {
    await apiFetch("/scan-targets/schedule", {
      method: "PUT",
      body: JSON.stringify({ site_key: siteKey, environment, branch, rescan_every_days: days })
    });
    announce(days == null ? `${siteKey} will not be rescanned on a schedule.` : `${siteKey} will be rescanned every ${plural(days, "day", "days")}.`);
    await loadPortfolio();
    const site = state.portfolio.data?.sites.find((item) => item.scan_target.site_key === siteKey
      && item.scan_target.environment === environment && item.scan_target.branch === branch);
    state.portfolio.notice = {
      siteKey,
      text: days == null
        ? "Saved. No scheduled scans."
        : `Saved. Next scan ${site?.next_rescan_at ? formatDateTime(site.next_rescan_at) : "soon"}, then every ${plural(days, "day", "days")}.`
    };
  } catch (error) {
    // Show the schedule that is really saved, and say why.
    state.portfolio.notice = { siteKey, text: `Not saved: ${error.message}` };
    announce(`The schedule for ${siteKey} was not saved: ${error.message}`);
  }
  render();
}

// A scan's time on the reader's own calendar; a bare day as written.
function chartDay(value) {
  return value.length === 10
    ? formatDeadline(value)
    : new Date(value).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

function paceDay(value) {
  return formatDeadline(value.slice(0, 10));
}

function formatAge(days) {
  if (days == null) {
    return "";
  }
  return days === 0 ? "today" : `${plural(days, "day", "days")} ago`;
}

async function loadPortfolio() {
  try {
    state.portfolio.data = await apiFetch("/reports/portfolio");
    state.portfolio.error = "";
  } catch (error) {
    state.portfolio.error = error.message;
  }
  render();
}

// A name someone answers for: a first and last name, or an email. The
// server applies the same rule.
function isPersonName(value) {
  const name = String(value ?? "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name)) {
    return true;
  }
  // Two words of at least two letters: "Jo Li" and "Pat J Kim", not "Al B".
  const words = name.split(/\s+/).filter((word) => (word.match(/\p{L}/gu) ?? []).length >= 2);
  return words.length >= 2;
}

// Run a decision once we know who is making it. The first time, ask.
let pendingNamedAction = null;
let focusAfterRender = null;
// Where focus goes once a route change has rendered.
let focusAfterRoute = null;
function withName(action) {
  if (isPersonName(state.yourName)) {
    return action();
  }
  pendingNamedAction = action;
  openWhoModal();
  return undefined;
}

// Asks for the person's name, offering names already recorded on this server.
function openWhoModal() {
  state.modal.kind = "who";
  state.modal.error = "";
  render();
  apiFetch("/people").then(({ names }) => {
    state.knownPeople = names;
    // Fill the list in place: a re-render would cost what is being typed.
    const list = document.querySelector("#known-people");
    if (list) {
      list.innerHTML = names.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");
    }
  }).catch(() => {});
}

function saveYourName(name) {
  state.yourName = name.trim();
  try { localStorage.setItem("wcag-guide-name", state.yourName); } catch { /* private mode */ }
}

// Beside each decision: whose name it will carry.
function renderRecordingAs() {
  return isPersonName(state.yourName)
    ? `<p class="hint recording-as">Recording as ${escapeHtml(state.yourName)}. <button class="button-link" type="button" data-action="change-name">Not you?</button></p>`
    : '<p class="hint recording-as">You will be asked for your name: each decision records who made it.</p>';
}

// The site's latest full scan, from the Sites data, for a partial run.
function latestFullScanId(run) {
  const site = state.portfolio.data?.sites.find((item) => item.scan_target.site_key === run.scan_target.site_key
    && item.scan_target.environment === run.scan_target.environment && item.scan_target.branch === run.scan_target.branch);
  return site?.last_full_scan?.id ?? null;
}

function runModeLabel(run) {
  if (run.mode === "page") {
    return "Page rescan";
  }
  if (run.mode === "path") {
    return "Section rescan";
  }
  return "Full scan";
}

// One select value per site: its key, environment and branch.
function siteFilterValue(target) {
  return target.site_key ? [target.site_key, target.environment, target.branch].join("\n") : "";
}

function runDuration(run) {
  if (!run.completed_at) {
    return run.state === "queued" ? "Waiting to start" : run.state === "running" ? "Still running" : "";
  }
  const minutes = Math.round((Date.parse(run.completed_at) - Date.parse(run.started_at)) / 60000);
  if (minutes < 1) {
    return "Took under a minute";
  }
  if (minutes < 120) {
    return `Took ${plural(minutes, "minute", "minutes")}`;
  }
  return `Took ${plural(Math.round(minutes / 60), "hour", "hours")}`;
}

function renderRunsView() {
  const { runs } = state;
  const rows = runs.items.map((run) => `
    <tr class="interactive-row" data-action="open-run" data-run-id="${escapeHtml(run.id)}">
      <td>
        <a class="row-link" href="#/runs/${escapeHtml(run.id)}"><strong>${escapeHtml(run.scan_target.site_key)}</strong></a><br>
        <span class="subtle">${escapeHtml(run.scan_target.environment)} / ${escapeHtml(run.scan_target.branch)}</span>
      </td>
      <td>${renderBadge(run.mode)}</td>
      <td>${renderBadge(run.state)}${run.state === "failed" ? `<br><span class="subtle">${escapeHtml(plainFailure(run.outcome?.failure_reason).split(".")[0] || run.outcome?.failure_reason || "No reason recorded")}</span>` : ""}</td>
      <td>${escapeHtml(run.reason ?? "")}</td>
      <td>${formatDateTime(run.started_at)}<br><span class="subtle">${escapeHtml(runDuration(run))}</span></td>
      <td>${escapeHtml(String(run.summary.pages_scanned))}</td>
      <td>${escapeHtml(String(run.summary.findings_total))}</td>
    </tr>
  `).join("");

  return `
    ${renderSitesPanel()}
    <section class="panel">
      <div class="section-head">
        <h2 id="page-heading" tabindex="-1">Run List</h2>
        <button class="button-primary" type="button" data-action="open-new-scan-modal">Add site + start scan</button>
      </div>
      <form id="runs-filter-form" class="toolbar compact-toolbar">
        <div class="filter-grid">
          <div class="field">
            <label for="runs-filter-form-site">Site</label>
            <select id="runs-filter-form-site" name="site">
              <option value="">All sites</option>
              ${(state.portfolio.data?.sites ?? []).map(({ scan_target: target }) => {
                const value = siteFilterValue(target);
                return `<option value="${escapeHtml(value)}" ${value === siteFilterValue(runs.draftFilters) ? "selected" : ""}>${escapeHtml(`${target.site_key} (${target.environment} / ${target.branch})`)}</option>`;
              }).join("")}
            </select>
          </div>
        </div>
        <div class="actions">
          <button class="button-primary" type="submit">Show runs</button>
          <button class="button-secondary" type="button" data-action="refresh-runs">Refresh</button>
        </div>
      </form>
      ${runs.loading ? renderLoading("Loading runs") : ""}
      ${runs.error ? renderError("Run list failed", runs.error) : ""}
      ${!runs.loading && !runs.error && runs.items.length === 0 ? renderEmpty("No runs found", "Pick All sites, or add a site and start a scan.") : ""}
      ${runs.items.length > 0 ? `
        <div class="table-shell"><div class="table-scroll" role="region" aria-label="Run list table" tabindex="0">
          <table>
            <thead>
              <tr>
                <th>Target</th>
                <th>Mode</th>
                <th>State</th>
                <th>Reason</th>
                <th>When</th>
                <th>Pages</th>
                <th>Findings</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div></div>
      ` : ""}
      ${renderPager({ list: "runs", noun: "runs", page: state.runs.page, pageSize: state.runs.pageSize, total: state.runs.total })}
    </section>
  `;
}

function renderHvtGroupsPanel(run) {
  const { runDetail } = state;
  // Three or more one-off groups fold away below the ones that clear several
  // findings at once, which are the point of this panel.
  const manyAtOnce = runDetail.hvtGroups.filter((group) => group.finding_count > 1);
  const singles = runDetail.hvtGroups.filter((group) => group.finding_count <= 1);
  const oneOffs = manyAtOnce.length > 0 && singles.length >= 3 ? singles : [];
  const selectedGroup = runDetail.hvtGroups.find((group) => group.group_id === runDetail.selectedHvtGroupId)
    ?? runDetail.hvtGroups[0]
    ?? null;

  return `
    <div class="panel panel-stack-gap" id="groups-section" tabindex="-1">
      <div class="section-head">
        <div>
          <h3>Fix once, clear many</h3>
          <p class="hint">Findings that share a rule and an element. One fix, usually in a shared template, clears the whole group. Largest first.</p>
        </div>
        <form id="hvt-groups-form" class="actions hvt-toolbar">
          ${renderField({ form: "hvt-groups-form",
            label: "Group findings by",
            name: "group_level",
            value: runDetail.hvtGroupLevel,
            type: "select",
            options: [
              { value: "component_cluster", label: "Same element, whole site" },
              { value: "fix_surface_cluster", label: "Same element, per section" },
              { value: "section_cluster", label: "Same rule, per section" }
            ],
            includeEmpty: false
          })}
          <button class="button-secondary" type="submit">Refresh groups</button>
        </form>
      </div>
      ${runDetail.hvtGroupsLoading ? renderLoading("Loading remediation groups") : ""}
      ${runDetail.hvtGroupsError ? renderError("Remediation groups failed", runDetail.hvtGroupsError) : ""}
      ${!runDetail.hvtGroupsLoading && !runDetail.hvtGroupsError && runDetail.hvtGroups.length === 0 ? renderEmpty("No remediation groups yet", "This run does not have repeated clusters to summarize at the selected grouping level.") : ""}
      ${runDetail.hvtGroups.length > 0 ? `
        <div class="table-layout hvt-workspace">
          <div class="table-shell table-shell--hvt">
            <div class="table-scroll">
              <ul class="hvt-list" aria-label="Remediation groups">
                ${(oneOffs.length ? manyAtOnce : runDetail.hvtGroups).map((group) => renderHvtGroupItem(group, selectedGroup)).join("")}
              </ul>
              ${oneOffs.length ? `
                <details class="one-offs" data-open-key="one-offs"${oneOffs.some((group) => group.group_id === selectedGroup?.group_id) ? " open" : ""}>
                  <summary>${oneOffs.length} one-off findings, each on one page</summary>
                  <ul class="hvt-list" aria-label="One-off findings">
                    ${oneOffs.map((group) => renderHvtGroupItem(group, selectedGroup)).join("")}
                  </ul>
                </details>
              ` : ""}
            </div>
          </div>
          ${renderHvtGroupDetail(selectedGroup)}
        </div>
      ` : ""}
    </div>
  `;
}

// A group change leaves findings someone ignored as they are: an exception
// is that person's decision, changed one finding at a time.
// The findings a group change reaches. It leaves someone's decision to
// ignore a finding alone, and an Ignore leaves findings marked fixed alone.
function groupTargets(group, status = state.runDetail.groupForm?.status) {
  const ignored = new Set(group.ignored_finding_ids ?? []);
  const resolved = new Set(status === "ignored" ? group.resolved_finding_ids ?? [] : []);
  return group.finding_ids.filter((id) => !ignored.has(id) && !resolved.has(id));
}

function groupApplyLabel(group) {
  const ignored = (group.ignored_finding_ids ?? []).length;
  const resolved = state.runDetail.groupForm?.status === "ignored" ? (group.resolved_finding_ids ?? []).length : 0;
  const left = [ignored ? `${ignored} ignored` : "", resolved ? `${resolved} marked fixed` : ""].filter(Boolean);
  return `Apply to ${plural(groupTargets(group).length, "finding", "findings")}${left.length ? ` (${left.join(", ")} left as is)` : ""}`;
}

function renderHvtGroupItem(group, selectedGroup) {
  return `
    <li><button
      type="button"
      class="hvt-list-item ${selectedGroup?.group_id === group.group_id ? "selected" : ""}"
      data-action="open-hvt-group"
      data-group-id="${escapeHtml(group.group_id)}"
      aria-pressed="${selectedGroup?.group_id === group.group_id ? "true" : "false"}"
    >
      <div class="status-row">
        ${renderBadge(group.highest_severity, group.highest_severity)}
        ${renderTitleIiNote(group)}
      </div>
      <strong>${escapeHtml(findingTitle(group))}</strong>
      <span class="mono subtle">${escapeHtml(group.sample_selectors[0] ?? group.normalized_selector ?? "")}</span>
      ${group.path_prefix ? `<span class="subtle">In ${escapeHtml(group.path_prefix)}</span>` : ""}
      <span>${group.finding_count > 1 ? `Fix once: ${plural(group.finding_count, "finding", "findings")} on ${plural(group.affected_pages, "page", "pages")}` : "One finding on one page"}</span>
    </button></li>
  `;
}

function renderHvtGroupDetail(group) {
  if (!group) {
    return `
      <aside class="detail-shell detail-shell--empty">
        <p class="eyebrow">Group Detail</p>
        <h2>Choose a remediation group.</h2>
        <p>The selected group’s evidence and drill-in action stay pinned here while the group list scrolls independently.</p>
      </aside>
    `;
  }

  const pending = state.runDetail.groupConfirm?.groupId === group.group_id ? state.runDetail.groupConfirm : null;
  const groupForm = state.runDetail.groupForm ?? {};
  const notice = state.runDetail.groupNotice?.groupId === group.group_id ? state.runDetail.groupNotice.text : "";
  const now = Object.entries(group.status_counts ?? {})
    .map(([status, count]) => `${count} ${statusLabel(status)}`).join(", ");
  const helpText = group.rule_metadata?.rule_help;
  return `
    <aside class="detail-shell hvt-detail">
      <div class="status-row">
        ${renderBadge(group.highest_severity, group.highest_severity)}
      </div>
      <h2>${escapeHtml(findingTitle(group))}${helpText ? `: ${escapeHtml(helpText)}` : ""}</h2>
      <p>${plural(group.finding_count, "finding", "findings")} on ${plural(group.affected_pages, "page", "pages")}, ${group.path_prefix ? `in ${escapeHtml(group.path_prefix)}` : "the same element on each page"}. ${renderCopyable(group.sample_selectors?.[0] ?? group.normalized_selector, "selector")}</p>
      <div class="detail-meta">
        <p class="hint">Now: ${escapeHtml(now || "none")}</p>
        ${notice ? `<p id="group-notice" class="callout" tabindex="-1">${escapeHtml(notice)}${state.runDetail.groupUndo?.groupId === group.group_id
          ? ' <button class="button-secondary button-inline" type="button" data-action="undo-group-status">Undo</button>' : ""}</p>` : ""}
        <form id="group-status-form" class="actions" aria-label="Set status for this group" data-group-id="${escapeHtml(group.group_id)}">
          ${renderField({ form: "group-status-form",
            label: "Status",
            name: "status",
            value: groupForm.status,
            type: "select",
            options: [
              { value: "", label: "Change status…" },
              ...findingStatuses
            ],
            includeEmpty: false
          })}
          ${groupForm.status === "ignored" ? `
            ${renderField({ form: "group-status-form", label: "Why ignore it", name: "ignore_kind", value: groupForm.ignore_kind || "accepted", type: "select",
              options: [{ value: "accepted", label: "Accepted until a date" }, { value: "false_positive", label: "Not an issue (false positive)" }], includeEmpty: false })}
            ${(groupForm.ignore_kind || "accepted") === "accepted"
              ? renderField({ form: "group-status-form", label: "Accepted until", name: "accepted_until", value: groupForm.accepted_until || defaultAcceptedUntil(), type: "date", required: true })
              : ""}
            ${renderField({ form: "group-status-form", label: "Reason", name: "note", value: groupForm.note, required: true })}
            ${renderIgnoreWarnings(groupForm)}
          ` : ""}
          <button class="button-secondary" type="submit">${groupApplyLabel(group)}</button>
        </form>
        ${renderRecordingAs()}
        ${state.runDetail.groupError?.groupId === group.group_id ? `<p class="callout">${escapeHtml(state.runDetail.groupError.text)}</p>` : ""}
        <div class="actions">
          <button class="button-secondary" type="button" data-action="rescan-group">Rescan these ${plural(group.page_urls?.length ?? group.affected_pages, "page", "pages")}</button>
        </div>
        ${pending ? `
          <div class="callout">
            <p><strong>Mark ${plural(groupTargets(group).length, "finding", "findings")} fixed?</strong> They count as claimed, not confirmed, until a scan of their pages no longer finds them.</p>
            <div class="actions">
              <button class="button-primary" type="button" data-action="confirm-group-status">Yes, mark ${groupTargets(group).length} fixed</button>
              <button class="button-secondary" type="button" data-action="cancel-group-status">Cancel</button>
            </div>
          </div>
        ` : ""}
        ${group.likely_fix_surface || group.suggested_first_look ? `
          <div class="panel info-panel">
            <h3>Where to fix it</h3>
            ${fixSurfaceText[group.likely_fix_surface] ? `<p>${escapeHtml(fixSurfaceText[group.likely_fix_surface])}</p>` : ""}
            ${group.suggested_first_look ? `<p>${escapeHtml(group.suggested_first_look)}</p>` : ""}
          </div>
        ` : ""}
        ${group.representative_snippet ? `
          <div class="panel info-panel">
            <h3>Example code</h3>
            ${renderCopyable(group.representative_snippet, "snippet", "hvt-group-snippet")}
          </div>
        ` : ""}
        <div class="panel info-panel">
          <h3>Example pages</h3>
          ${group.sample_urls?.length ? `
            <ul class="guidance-list">
              ${group.sample_urls.map((url) => `<li class="mono hvt-group-url"><a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a></li>`).join("")}
            </ul>
          ` : '<p class="hint">No sample URLs published for this group.</p>'}
        </div>
      </div>
      <div class="actions">
        <button
          class="button-secondary"
          type="button"
          data-action="filter-to-hvt"
          data-rule-id="${escapeHtml(group.rule_id)}"
          data-path-prefix="${escapeHtml(group.path_prefix || "")}"
        >View related findings</button>
      </div>
    </aside>
  `;
}

// Where the site stands against the deadline, on every run page.
function renderSiteStanding(run) {
  const site = state.portfolio.data?.sites.find((item) => item.scan_target.site_key === run.scan_target.site_key
    && item.scan_target.environment === run.scan_target.environment && item.scan_target.branch === run.scan_target.branch);
  const days = Math.ceil((Date.parse(`${titleIiDeadline}T00:00:00`) - Date.now()) / 86400000);
  const open = site?.open_required;
  const chart = site?.progress ? progressChart({ points: site.progress, deadline: titleIiDeadline, date: chartDay }) : "";
  return `<p class="deadline">${open != null ? `<strong>${plural(open, "required problem", "required problems")} open on this site.</strong> ` : ""}${days > 0 ? `${days} days until ${escapeHtml(formatDeadline(titleIiDeadline))}, the Title II deadline.` : `The Title II deadline of ${escapeHtml(formatDeadline(titleIiDeadline))} has passed.`}</p>${chart ? `<details class="progress" data-open-key="progress"><summary>Progress toward the deadline</summary>${chart}</details>` : ""}`;
}

function renderRunDetailView() {
  const { runDetail } = state;
  const run = runDetail.run;
  const isActiveRun = run?.state === "queued" || run?.state === "running";
  const isEnded = run?.state === "failed" || run?.state === "cancelled";
  const profile = run?.compliance_profile;

  if (runDetail.loading && !run) {
    return renderLoading("Loading run detail");
  }

  if (runDetail.error) {
    return `
      ${renderError("This run could not be loaded", runDetail.error)}
      <div class="actions">
        <button class="button-secondary" type="button" data-action="goto" data-target="#/runs">Back to runs</button>
        <button class="button-primary" type="button" data-action="refresh-run-detail">Try again</button>
      </div>
    `;
  }

  if (!run) {
    return renderEmpty("Run not loaded", "Select a scan run from the list to inspect findings and launch rescans.");
  }

  const selectedId = state.route.findingId;
  const findingRows = runDetail.findings.map((finding) => `
    <tr
      class="${selectedId === finding.id ? "selected" : ""} interactive-row"
      data-finding-row="${escapeHtml(finding.id)}"
      data-action="open-finding"
      data-finding-id="${escapeHtml(finding.id)}"
    >
      <td>
        <a class="row-link" href="#/runs/${escapeHtml(runDetail.run?.id ?? "")}?finding=${encodeURIComponent(finding.id)}" ${selectedId === finding.id ? 'aria-current="true"' : ""}><strong>${escapeHtml(findingTitle(finding))}</strong></a>
        ${renderTitleIiNote(finding)}<br>
        <span class="subtle">${escapeHtml(finding.rule_metadata?.rule_help ?? finding.rule_id)}</span><br>
        <a class="subtle mono" tabindex="-1" href="${escapeHtml(finding.latest_instance.page_url || finding.latest_instance.normalized_url)}" target="_blank" rel="noreferrer" onclick="event.stopPropagation()" title="${escapeHtml(finding.latest_instance.normalized_url)}">${escapeHtml(pathFromUrl(finding.latest_instance.normalized_url))}</a>${finding.repeat_count > 1 ? ` <span class="pill">On ${escapeHtml(String(finding.repeat_count))} pages</span>` : ""}
      </td>
      <td>${renderBadge(finding.severity)}</td>
      <td>${renderBadge(finding.status)}</td>
      <td>${finding.diff_status ? renderBadge(finding.diff_status) : '<span class="subtle">n/a</span>'}</td>
      <td>${renderCopyable(finding.latest_instance.selector, "selector", "selector-clamp", { tabStop: false })}</td>
    </tr>
  `).join("");

  return `
    <section>
      <div class="breadcrumbs breadcrumbs--actions">
        <div class="breadcrumbs-main">
          <button class="button-secondary button-inline" type="button" data-action="goto" data-target="#/runs">Back to runs</button>
          <span>/</span>
          <span>${escapeHtml(run.scan_target.site_key)} · ${escapeHtml(runModeLabel(run))} · ${escapeHtml(formatDateTime(run.started_at))}</span>
        </div>
        <div class="breadcrumbs-actions">
          <button class="button-primary" type="button" data-action="open-new-scan-modal">Add site + start scan</button>
        </div>
      </div>

      <div class="panel">
        <div class="run-head">
          <div>
            <p class="eyebrow">${escapeHtml(runModeLabel(run))}</p>
            <h2 id="page-heading" tabindex="-1">${escapeHtml(run.scan_target.site_key)} / ${escapeHtml(run.scan_target.environment)} / ${escapeHtml(run.scan_target.branch)}</h2>
          </div>
          <div class="status-row">
            ${renderBadge(run.state)}
            ${renderBadge(run.mode)}
            ${renderLiveBrowser(run)}
            <a class="button-secondary" href="${escapeHtml(reportHref(run.scan_target))}" target="_blank" rel="noopener">Compliance report</a>
            ${run.state === "queued" || run.state === "running" ? `
              <button class="button-secondary" type="button" data-action="cancel-run" data-run-id="${escapeHtml(run.id)}" ${run.cancel_requested ? "disabled" : ""}>
                ${run.cancel_requested ? "Stopping after this page" : "Cancel scan"}
              </button>
            ` : ""}
          </div>
        </div>
        ${renderSiteStanding(run)}
        ${run.mode !== "full" && run.state === "completed" ? `<p><strong>This ${escapeHtml(runModeLabel(run).toLowerCase())} checked ${plural(run.summary.pages_scanned, "page", "pages")}: ${run.summary.persistent_count} still failing, ${run.summary.resolved_count} fixed, ${run.summary.new_count} new.</strong></p>` : ""}
        ${run.mode !== "full" && run.state === "completed" && (state.runDetail.pages ?? []).length ? `
          <details data-open-key="pages-checked" open>
            <summary>Pages checked</summary>
            <ul aria-label="Pages checked">${state.runDetail.pages.map((url) => `<li><a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a></li>`).join("")}</ul>
          </details>` : ""}
        ${run.mode !== "full" && !isEnded ? `<p class="hint">This ${escapeHtml(runModeLabel(run).toLowerCase())} checked only part of the site.${latestFullScanId(run)
          ? ` <a href="#/runs/${escapeHtml(latestFullScanId(run))}">Open the latest full scan</a> for the whole site.`
          : " For the whole site, open its name in the Sites panel on the home page."}</p>` : ""}
        ${renderAttention(run)}
        ${renderOutcome(run)}
        ${isActiveRun ? "" : isEnded ? `
          <div class="callout">
            ${run.state === "failed" && !run.outcome?.failure_reason ? "<p><strong>The scan failed.</strong> No reason was recorded for this failure.</p>" : ""}
            <p>This scan ${run.state === "failed" ? "failed" : "was cancelled"} after checking ${plural(run.summary.pages_scanned, "page", "pages")}. Nothing was marked new or resolved.</p>
            ${run.mode === "full"
              ? '<div class="actions"><button class="button-primary" type="button" data-action="open-rescan-modal">Try again</button></div>'
              : run.mode === "page"
                ? '<div class="actions"><button class="button-primary" type="button" data-action="retry-page-rescan">Rescan these pages again</button></div>'
                : "<p>To try again, use the rescan actions on the site's latest full scan.</p>"}
            ${runDetail.rescanError ? renderError("Rescan did not start", runDetail.rescanError) : ""}
          </div>
        ` : `
        <div class="summary-strip">
          <div class="summary-card"><strong>${escapeHtml(String(run.summary.pages_scanned))}</strong><span>Pages scanned</span></div>
          <div class="summary-card"><strong>${escapeHtml(String(run.summary.findings_total))}</strong><span>Total findings</span></div>
          <div class="summary-card"><strong>${escapeHtml(String(run.summary.new_count))}</strong><span>New</span></div>
          <div class="summary-card"><strong>${escapeHtml(String(run.summary.persistent_count))}</strong><span>Still there</span></div>
          <div class="summary-card"><strong>${escapeHtml(String(run.summary.resolved_count))}</strong><span>Resolved</span></div>
        </div>`}
        <div class="run-facts">
          <p class="hint">Base URL <span class="mono">${escapeHtml(run.scan_target.base_url)}</span></p>
          <p class="hint">Started ${escapeHtml(formatDateTime(run.started_at))}${run.completed_at ? ` | Finished ${escapeHtml(formatDateTime(run.completed_at))}` : ""}${run.reason ? ` | Reason ${escapeHtml(run.reason)}` : ""}</p>
          <details class="scan-settings" data-open-key="scan-settings">
            <summary>Scan settings</summary>
          ${profile ? `<p class="hint">Profile ${escapeHtml(profile.label)} ${escapeHtml(profile.version)} targeting ${escapeHtml(profile.standard_target)}</p>` : ""}
          <p class="hint mono">Config pages=${escapeHtml(String(run.scan_options?.max_pages ?? "-"))}, depth=${escapeHtml(String(run.scan_options?.max_depth ?? "-"))}, concurrency=${escapeHtml(String(run.scan_options?.concurrency ?? "-"))}, retries=${escapeHtml(String(run.scan_options?.retries ?? "-"))}${run.scan_options?.dark_mode === false ? ", dark mode skipped" : ""}${run.scan_options?.check_pdfs === false ? ", PDF checks skipped" : ""} | Runtime ${escapeHtml(run.scanner_context.engine)} ${escapeHtml(run.scanner_context.engine_version)} on ${escapeHtml(run.scanner_context.browser)} ${escapeHtml(run.scanner_context.browser_version)}</p>
          ${isActiveRun ? "" : latestFullScanId(run) === run.id
            ? '<p class="hint">The compliance report rests on this scan, so it cannot be deleted.</p>'
            : `<p><button class="button-danger button-inline" type="button" data-action="confirm-delete-run" data-run-id="${escapeHtml(run.id)}">Delete run</button></p>`}
          </details>
        </div>
        ${isActiveRun ? `
          <div class="progress-banner">
            <strong>${run.state === "queued" ? "Waiting to start." : "Scan in progress."}</strong>
            <span>${run.mode === "page"
              ? `Checked ${plural(run.summary.pages_scanned, "page", "pages")}.`
              : `Checked ${run.summary.pages_scanned} of up to ${plural(run.scan_options?.max_pages ?? run.summary.pages_scanned, "page", "pages")}.`} ${plural(run.summary.findings_total, "finding", "findings")} so far.</span>
            ${run.last_page_url ? `<span class="subtle">Last page checked: ${escapeHtml(run.last_page_url)}</span>` : ""}
            ${run.live_browser_url ? '<a href="#live-embed">Jump to the live view</a>' : ""}
          </div>
        ` : ""}
      </div>

      ${isEnded ? "" : isActiveRun ? `
        <p class="panel hint">Results appear here when the scan finishes. The live view of the scanner's browser is below.</p>
      ` : `
      ${run.mode === "full" ? `<nav class="jump-links" aria-label="On this page">
        <a href="#groups-section" data-jump>Fix once, clear many</a>
        <a href="#findings-section" data-jump>Findings</a>
        ${state.runDetail.review ? `<a href="#review-section" data-jump>Needs review</a>${problemsSeen(run.id) > 0 ? ` <a href="#pictures-title" data-jump>Pictures: ${plural(problemsSeen(run.id), "problem", "problems")} seen</a>` : ""}` : ""}
      </nav>` : ""}
      ${run.mode === "full" ? renderHvtGroupsPanel(run) : ""}

      <div class="panel panel-stack-gap" id="findings-section" tabindex="-1">
        <h3>Findings</h3>
        ${run.mode === "full" ? `<form id="run-findings-filter-form" class="toolbar compact-toolbar">
          <div class="filter-grid">
            ${renderField({ form: "run-findings-filter-form", label: "Severity", name: "severity", value: runDetail.draftFilters.severity, type: "select", options: findingSeverities })}
            ${renderField({ form: "run-findings-filter-form", label: "Status", name: "status", value: runDetail.draftFilters.status, type: "select", options: findingStatuses })}
            ${renderField({ form: "run-findings-filter-form", label: "Since last scan", name: "diff_status", value: runDetail.draftFilters.diff_status, type: "select", options: findingDiffStatuses })}
            ${renderField({ form: "run-findings-filter-form", label: "Rule", name: "rule_id", value: runDetail.draftFilters.rule_id, placeholder: "e.g. color-contrast" })}
            ${renderField({ form: "run-findings-filter-form", label: "Path prefix", name: "path_prefix", value: runDetail.draftFilters.path_prefix, placeholder: "e.g. /forms" })}
            ${renderField({ form: "run-findings-filter-form", label: "Repeated elements", name: "repeats", value: runDetail.draftFilters.repeats, type: "select", includeEmpty: false, options: [
              { value: "collapse", label: "One row, with a page count" },
              { value: "all", label: "One row per page" }
            ] })}
          </div>
          <div class="actions">
            <button class="button-primary" type="submit">Apply filters</button>
            <button class="button-secondary" type="button" data-action="refresh-run-detail">Refresh</button>
          </div>
        </form>` : ""}

        ${runDetail.findingsLoading ? renderLoading("Loading findings") : ""}
        ${runDetail.findingsError ? renderError("Findings failed", runDetail.findingsError) : ""}
        ${!runDetail.findingsLoading && !runDetail.findingsError && runDetail.findings.length === 0
          ? run.mode === "full"
            ? renderEmpty("No findings matched", "This run has no findings for the current filter set.")
            : renderEmpty("Nothing found", "This rescan found no issues on the pages it checked.")
          : ""}
        <div class="table-layout findings-workspace findings-workspace--run ${state.route.findingId ? "has-selection" : ""}">
          <div class="table-shell table-shell--findings">
            ${runDetail.findings.length > 0 ? `
              <div class="table-scroll">
                <table class="findings-table">
                  <thead>
                    <tr>
                      <th>Issue</th>
                      <th>Severity</th>
                      <th>Status</th>
                      <th>Diff</th>
                      <th>Selector</th>
                    </tr>
                  </thead>
                  <tbody>${findingRows}</tbody>
                </table>
              </div>
            ` : ""}
            ${renderPager({ list: "run-findings", noun: "findings", page: runDetail.findingsPage, pageSize: runDetail.findingsPageSize, total: runDetail.findingsTotal })}
          </div>
          ${renderFindingDetail()}
        </div>
      </div>

      ${run.mode === "full" ? renderReviewPanel() : ""}

      ${run.mode === "full" ? `<div class="panel panel-stack-gap">
        <h3>Rescan Actions</h3>
        <div class="rescan-grid">
          <div class="panel">
            <h3>Full target</h3>
            <p class="hint">Re-run a full scan with current options or adjust settings before launching.</p>
            <div class="actions">
              <button class="button-primary" type="button" data-action="open-rescan-modal">Launch full rescan</button>
            </div>
          </div>
          <form id="path-rescan-form" class="panel">
            <h3>Path prefix</h3>
            ${renderField({ form: "path-rescan-form", label: "Path prefix", name: "path_prefix", value: runDetail.rescanForms.path.path_prefix, placeholder: "e.g. /forms" })}
            ${renderField({ form: "path-rescan-form", label: "Reason", name: "path_reason", value: runDetail.rescanForms.path.reason, placeholder: "Focus follow-up for a section" })}
            <div class="actions">
              <button class="button-primary" type="submit" ${runDetail.rescanSubmitting === "path" ? "disabled" : ""}>${runDetail.rescanSubmitting === "path" ? "Launching..." : "Launch path rescan"}</button>
            </div>
          </form>
          <form id="page-rescan-form" class="panel">
            <h3>Single page</h3>
            ${renderField({ form: "page-rescan-form", label: "Page URL", name: "page_url", value: runDetail.rescanForms.page.page_url, placeholder: "https://example.gov/forms/contact" })}
            ${renderField({ form: "page-rescan-form", label: "Reason", name: "page_reason", value: runDetail.rescanForms.page.reason, placeholder: "Verify remediation on one page" })}
            <div class="actions">
              <button class="button-primary" type="submit" ${runDetail.rescanSubmitting === "page" ? "disabled" : ""}>${runDetail.rescanSubmitting === "page" ? "Launching..." : "Launch page rescan"}</button>
            </div>
          </form>
        </div>
        ${runDetail.rescanError ? renderError("Rescan launch failed", runDetail.rescanError) : ""}
        ${renderRescanProgress()}
      </div>` : renderRescanProgress()}
      `}
    </section>
  `;
}

// Attended scans: link to the worker's live browser, and say why a scan is
// paused when it is waiting for a person.
function renderLiveBrowser(run) {
  if (!run?.live_browser_url) {
    return "";
  }
  return `<a class="button-secondary" href="${escapeHtml(run.live_browser_url)}" target="_blank" rel="noopener">Live browser</a>`;
}

// The embedded live view sits outside #app so re-renders do not reload it.
function syncLiveEmbed() {
  const section = document.querySelector("#live-embed");
  if (!section) {
    return;
  }
  const run = state.route.view === "run-detail" ? state.runDetail.run : null;
  const url = run?.live_browser_url ?? null;
  const frame = section.querySelector("iframe");
  section.hidden = url == null;
  if (url == null) {
    frame.removeAttribute("src");
  } else if (frame.getAttribute("src") !== url) {
    frame.setAttribute("src", url);
  }
}

function renderAttention(run) {
  if (!run?.attention) {
    return "";
  }
  return `<p class="attention-banner">${escapeHtml(run.attention)}${run.live_browser_url ? ' <a href="#live-embed">Jump to the live view</a>' : ""}</p>`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

// Why a run failed or stopped, and the pages it could not check. Findings on
// those pages were not rechecked by this run.
function renderOutcome(run) {
  const outcome = run?.outcome;
  if (!outcome) {
    return "";
  }
  const parts = [];
  if (outcome.failure_reason) {
    const plain = plainFailure(outcome.failure_reason);
    parts.push(`<p><strong>The scan failed.</strong> ${plain ? `${escapeHtml(plain)} ` : ""}<span class="subtle">${escapeHtml(outcome.failure_reason)}</span></p>`);
  }
  if (outcome.stop_reason) {
    parts.push(`<p><strong>The scan stopped early.</strong> ${escapeHtml(outcome.stop_reason)}</p>`);
  } else if (outcome.page_limit_reached) {
    parts.push("<p><strong>The scan stopped at its page limit.</strong> It checked as many pages as allowed, so parts of the site were probably not checked. Raise the page limit and rescan to cover them.</p>");
  }
  if (outcome.pages_failed.length > 0) {
    parts.push(`
      <details data-open-key="pages-failed">
        <summary>${plural(outcome.pages_failed.length, "page could not be checked", "pages could not be checked")}. Findings on them were not rechecked.</summary>
        <ul>${outcome.pages_failed.map((item) => `<li>${escapeHtml(item.url)}: ${escapeHtml(item.error)}</li>`).join("")}</ul>
      </details>
    `);
  }
  const missingStyles = outcome.pages_missing_styles ?? [];
  if (missingStyles.length > 0) {
    parts.push(`
      <details data-open-key="pages-missing-styles" open>
        <summary>${plural(missingStyles.length, "page loaded without some of its stylesheets", "pages loaded without some of their stylesheets")}, so colour contrast results there are not reliable.</summary>
        <p>The scanner's browser could not load these files. Check that the site's CSS loads from the address you scanned.</p>
        <ul>${missingStyles.map((item) => `<li>${escapeHtml(item.url)}: ${escapeHtml(item.stylesheets.join(", "))}</li>`).join("")}</ul>
      </details>
    `);
  }
  const brokenLinks = outcome.broken_links ?? [];
  if (brokenLinks.length > 0) {
    parts.push(`
      <details data-open-key="broken-links">
        <summary>${plural(brokenLinks.length, "broken link", "broken links")}: pages the site links to that no longer exist.</summary>
        <p>Fix each link on the pages listed, or redirect the old address to its new home.</p>
        <ul>${brokenLinks.map((item) => `<li>${escapeHtml(item.url)} (${item.status === 410 ? "gone" : "not found"})${item.linked_from.length > 0 ? `<br><span class="subtle">Linked from ${item.linked_from.map(escapeHtml).join(", ")}</span>` : ""}</li>`).join("")}</ul>
      </details>
    `);
  }
  const lostText = outcome.pages_lost_text ?? [];
  if (lostText.length > 0) {
    parts.push(`
      <details data-open-key="pages-lost-text" open>
        <summary>${plural(lostText.length, "page no longer shows text it showed at the last scan", "pages no longer show text they showed at the last scan")}. Check that a fix did not hide it.</summary>
        <ul>${lostText.map((item) => `<li>${escapeHtml(item.url)}<ul>${item.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul></li>`).join("")}</ul>
      </details>
    `);
  }
  if (outcome.sitemap_urls > 0) {
    parts.push(`<p>${plural(outcome.sitemap_urls, "page was", "pages were")} queued from the site's sitemap, so pages nothing links to were checked too.</p>`);
  }
  if (outcome.pages_skipped_by_robots.length > 0) {
    parts.push(`
      <details data-open-key="pages-robots">
        <summary>${plural(outcome.pages_skipped_by_robots.length, "page skipped by robots.txt", "pages skipped by robots.txt")}</summary>
        <ul>${outcome.pages_skipped_by_robots.map((url) => `<li>${escapeHtml(url)}</li>`).join("")}</ul>
      </details>
    `);
  }
  return parts.length > 0 ? `<section class="run-outcome" aria-label="Scan coverage">${parts.join("")}</section>` : "";
}

function renderRescanResults() {
  if (state.rescanResults.length === 0) {
    return "";
  }
  return `
    <div class="progress-list">
      ${state.rescanResults.map((run) => `
        <div class="progress-item rescan-result">
          <div class="status-row">
            ${renderBadge(run.state)}
            ${renderBadge(run.mode)}
            <button class="button-secondary" type="button" data-action="open-run" data-run-id="${escapeHtml(run.id)}">Open run</button>
            <button class="button-secondary button-inline" type="button" data-action="dismiss-rescan" data-run-id="${escapeHtml(run.id)}">Dismiss</button>
          </div>
          <p>${escapeHtml(describeRescanResult(run))}</p>
        </div>
      `).join("")}
    </div>
  `;
}

const reviewResults = [
  { value: "", label: "Not checked" },
  { value: "passes", label: "Passes" },
  { value: "fails", label: "Fails" },
  { value: "not_applicable", label: "Not applicable" }
];

// A person's result for something axe cannot check, saved per site, with a
// note (required when it fails). "Not checked" clears it.
function renderReviewSelect(subject, label) {
  const recorded = state.runDetail.review?.recorded?.[subject];
  // What the person chose but could not save yet wins over what is saved.
  const draft = state.reviewDrafts?.[subject];
  const shown = draft ?? { result: recorded?.result ?? "", note: recorded?.note ?? "" };
  const id = `review-${subject.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const ageDays = recorded ? Math.floor((Date.now() - Date.parse(recorded.recorded_at)) / 86400000) : 0;
  const notice = state.runDetail.reviewRowNotice?.subject === subject ? state.runDetail.reviewRowNotice : null;
  const noteInvalid = notice?.field === "note";
  const recheck = subject.startsWith("undecided:") && recorded
    ? state.runDetail.review?.items?.find((group) => `undecided:${group.rule_id}` === subject)?.recheck_count ?? 0
    : 0;
  return `
    <form class="review-form" aria-label="${escapeHtml(label)}" data-subject="${escapeHtml(subject)}" data-label="${escapeHtml(label)}" data-form-key="${escapeHtml(id)}">
      <label for="${escapeHtml(id)}-result">Result</label>
      <select id="${escapeHtml(id)}-result" name="result">
        ${reviewResults.map((choice) => `<option value="${choice.value}" ${choice.value === (shown.result ?? "") ? "selected" : ""}>${choice.label}</option>`).join("")}
      </select>
      <label for="${escapeHtml(id)}-note">Note</label>
      <textarea id="${escapeHtml(id)}-note" name="note" rows="${Math.min(8, Math.max(1, Math.ceil(String(shown.note ?? "").length / 70)))}" placeholder="What you checked, and what fails"${noteInvalid ? ` aria-invalid="true" aria-describedby="${escapeHtml(id)}-notice"` : ""}>${escapeHtml(shown.note ?? "")}</textarea>
      <button id="${escapeHtml(id)}-save" class="button-secondary button-inline" type="submit"${recorded?.checked_by === "agent" ? ` aria-describedby="${escapeHtml(id)}-agent"` : ""}>${recorded?.checked_by === "agent" ? "Confirm as me" : "Save"}</button>
      ${recorded?.checked_by === "agent" ? `<p class="hint" id="${escapeHtml(id)}-agent">An agent recorded this. Check it on the page, change it if it is wrong, then confirm. It is then recorded under your name.</p>` : ""}
      ${notice ? `<p id="${escapeHtml(id)}-notice" class="${notice.error ? "field-error" : "review-saved"}"${notice.error ? ' role="alert"' : ""}>${escapeHtml(notice.text)}</p>` : ""}
      ${recorded ? `<span class="subtle">Recorded ${escapeHtml(formatDateTime(recorded.recorded_at))}${recorded.checked_by === "agent" ? ` by an agent${recorded.model ? ` (${escapeHtml(recorded.model)})` : ""}${recorded.recorded_by ? ` for ${escapeHtml(recorded.recorded_by)}` : ""}, not yet confirmed by a person` : recorded.recorded_by ? ` by ${escapeHtml(recorded.recorded_by)}` : ""}${ageDays > 180 ? ". Over six months old: check again" : ""}</span>` : ""}
      ${recorded?.covered_count !== undefined ? `<span class="subtle">Covers the ${plural(recorded.covered_count, "element", "elements")} listed when it was recorded.</span>` : ""}
      ${recheck > 0 ? `<p class="warning-text">${plural(recheck, "element is", "elements are")} new since then: check ${recheck === 1 ? "it" : "them"} and save again.</p>` : ""}
    </form>
  `;
}

async function saveManualReview(form) {
  const run = state.runDetail.run;
  const { subject, label } = form.dataset;
  if (!run) {
    return;
  }
  const data = new FormData(form);
  // Keep what was entered while the name is asked for.
  state.reviewDrafts[subject] = { result: data.get("result") ?? "", note: String(data.get("note") ?? "") };
  const key = form.dataset.formKey;
  const passesUndecided = subject.startsWith("undecided:") && data.get("result") === "passes";
  if ((data.get("result") === "fails" || passesUndecided) && !String(data.get("note") ?? "").trim()) {
    const text = passesUndecided ? "Add a note saying what you checked." : "Add a note saying what fails.";
    state.runDetail.reviewRowNotice = { subject, text, error: true, field: "note" };
    focusAfterRender = `#${CSS.escape(key)}-note`;
    render();
    return;
  }
  await withName(() => sendManualReview(run, subject, label, data, key));
}

async function sendManualReview(run, subject, label, data, key) {
  const result = data.get("result") || null;
  const choice = reviewResults.find((item) => item.value === (result ?? ""));
  try {
    await apiFetch("/scan-targets/manual-reviews", {
      method: "PUT",
      body: JSON.stringify({
        site_key: run.scan_target.site_key, environment: run.scan_target.environment, branch: run.scan_target.branch,
        subject, result, note: String(data.get("note") ?? "").trim() || undefined,
        recorded_by: state.yourName || undefined, checked_by: "person",
        // An undecided result covers the elements this run lists.
        scan_run_id: subject.startsWith("undecided:") ? run.id : undefined
      })
    });
    const text = result ? `Saved: ${label} ${choice.label.toLowerCase()}.` : `Cleared: ${label} is not checked.`;
    state.runDetail.reviewRowNotice = { subject, text, error: false };
    delete state.reviewDrafts[subject];
    state.runDetail.review = await apiFetch(`/scan-runs/${run.id}/review-items`);
  } catch (error) {
    state.reviewDrafts[subject] = { result: result ?? "", note: String(data.get("note") ?? "") };
    state.runDetail.reviewRowNotice = { subject, text: `Not saved: ${error.message}`, error: true };
  }
  announce(state.runDetail.reviewRowNotice.text);
  focusAfterRender = `#${CSS.escape(key)}-save`;
  render();
}

async function sendReportedIssue(data) {
  const run = state.runDetail.run;
  try {
    await apiFetch("/scan-targets/reported-issues", {
      method: "POST",
      body: JSON.stringify({
        site_key: run.scan_target.site_key, environment: run.scan_target.environment, branch: run.scan_target.branch,
        page_url: String(data.get("page_url") ?? "").trim(), criterion: String(data.get("criterion") ?? "").trim(),
        selector: String(data.get("selector") ?? "").trim() || undefined,
        description: String(data.get("description") ?? "").trim(), reported_by: state.yourName
      })
    });
    state.runDetail.review = await apiFetch(`/scan-runs/${run.id}/review-items`);
    announce("Reported. It is listed under Reported by people and agents.");
  } catch (error) {
    announce(`Not reported: ${error.message}`);
  }
  render();
}

// What veraPDF found for a PDF. Office files have no machine check.
function renderMachineCheck(check) {
  if (!check) {
    return "";
  }
  if (check.state === "passed") {
    return `<span class="pill pill-muted">veraPDF: passes PDF/UA-1</span><span class="subtle">${escapeHtml(check.note ?? "")}</span>`;
  }
  if (check.state === "failed") {
    return `<span class="pill">veraPDF: ${plural(check.failed_rules, "rule fails", "rules fail")}</span><span class="subtle">Listed with the findings, on this PDF.</span>`;
  }
  return `<span class="subtle">${escapeHtml(check.note ?? "Not machine-checked.")}</span>`;
}

// Pictures the scan took for the manual checks, and what an agent saw.
function renderPackets(runId) {
  const { totals, packets } = state.packets?.runId === runId ? state.packets : {};
  if (!packets?.length) {
    return "";
  }
  const names = { focus: "Focus when pressing Tab", reflow: "Page at 320 pixels wide", "alt-text": "Alt text", "screen-reader": "Read as a screen reader (simulated)" };
  const seen = { problem: "Problem seen", no_problem_seen: "No problem seen", unclear: "Unclear" };
  const looked = totals.packets - totals.left - totals.not_captured;
  const order = { problem: 0, unclear: 1 };
  const rank = (packet) => order[packet.verdict] ?? (packet.verdict == null && !packet.not_captured ? 2 : 3);
  const sorted = [...packets].sort((left, right) => rank(left) - rank(right));
  return `
      <h4 id="pictures-title" tabindex="-1">Pictures for the manual checks</h4>
      <p class="hint">${plural(totals.packets - totals.not_captured, "set", "sets")} of pictures from ${plural(totals.pages, "sample page", "sample pages")}. ${looked === 0 ? "No agent has looked at them yet." : `An agent has looked at ${looked}${totals.left > 0 ? `, and ${totals.left} ${totals.left === 1 ? "is" : "are"} left` : ""}. What it saw is not a result for the site: check a problem on the page before you report it.`}</p>
      ${totals.left > 0 ? `<p>Ask your AI agent to review this run's pictures, or run this from the wcag-guide folder:</p>
      <p>${renderCopyable(`npx wguide review --manual --run ${runId} --by "${isPersonName(state.yourName) ? state.yourName.replace(/["$`\\]/g, "") : "Your Name"}"`, "command")}</p>` : ""}
      <ul class="review-list">${sorted.map((packet) => {
        const name = names[packet.check_id] ?? packet.check_id;
        const page = pathFromUrl(packet.page_url);
        return `
        <li>
          <details data-open-key="packet-${escapeHtml(packet.id)}">
            <summary>${escapeHtml(name)} (${escapeHtml(packet.criteria.join(", "))}), ${escapeHtml(page)}: ${packet.not_captured ? "no pictures" : seen[packet.verdict] ?? "not looked at yet"}</summary>
            ${packet.not_captured ? `<p>${escapeHtml(packet.not_captured)}</p>` : ""}
            ${packet.reason ? `<p>${escapeHtml(packet.reason)} <span class="subtle">Agent${packet.model ? ` (${escapeHtml(packet.model)})` : ""}</span></p>` : ""}
            ${packet.verdict === "problem" ? `<button class="button-secondary button-inline" type="button" data-action="report-seen" data-packet-id="${escapeHtml(packet.id)}" aria-label="Report this problem: ${escapeHtml(name)}, ${escapeHtml(page)}">Report this problem</button>` : ""}
            ${renderSpoken(packet.facts, `${name}, ${page}`)}
            <div class="packet-pictures">${packet.image_urls.map((url, index) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener"><img src="${escapeHtml(url)}" loading="lazy" alt="${escapeHtml(name)}, ${escapeHtml(page)}, picture ${index + 1} of ${packet.image_urls.length}, full size in a new tab"></a>`).join("")}</div>
          </details>
        </li>`;
      }).join("")}</ul>`;
}

// The transcript of a simulated screen reader. The box scrolls, so it takes
// keyboard focus and has a name.
function renderSpoken(facts, label) {
  if (!facts?.read?.length) {
    return "";
  }
  const also = (items, text) => (items?.length ? `<p>${text}: ${items.map(escapeHtml).join("; ")}.</p>` : "");
  return `
            <p class="hint">What a simulated screen reader says, from the top of the page down. VoiceOver, NVDA and others can differ.${facts.read_to_the_end ? "" : " This is only the first part of the page."}</p>
            <div class="packet-spoken" role="region" tabindex="0" aria-label="What a screen reader would say: ${escapeHtml(label)}">${facts.read.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}</div>
            ${also(facts.shown_but_hidden_from_screen_readers, "On the page but hidden from screen readers")}
            ${also(facts.this_check_cannot_read, "Not read by this check")}`;
}

function problemsSeen(runId) {
  return state.packets?.runId === runId ? state.packets.totals?.problem ?? 0 : 0;
}

// Fills in the report form from what an agent saw. The person still reads
// it, adds to it and sends it.
function startReport(packetId) {
  const packet = state.packets?.packets?.find((item) => item.id === packetId);
  const form = document.querySelector("#report-issue-form");
  if (!packet || !form) {
    return;
  }
  form.closest("details").open = true;
  form.elements.page_url.value = packet.page_url;
  form.elements.criterion.value = packet.criteria[0] ?? "";
  form.elements.description.value = packet.reason ?? "";
  form.elements.description.focus();
  announce("The report form is filled in from what the agent saw. Check it on the page before you send it.");
}

// PDFs and Office files linked from the pages checked. Axe cannot read them;
// veraPDF checks PDFs when it is running. A person still reviews each one.
function renderDocuments(documents) {
  if (documents.length === 0) {
    return "";
  }
  return `
    <h4>Documents</h4>
    <details data-open-key="documents">
      <summary>${plural(documents.length, "linked document", "linked documents")}, not checked by axe${documents.some((document) => document.machine_check) ? "; PDFs checked by veraPDF" : ""}</summary>
      <ul class="review-list">
        ${documents.map((document) => `
          <li>
            <a href="${escapeHtml(document.url)}" target="_blank" rel="noreferrer">${escapeHtml(pathFromUrl(document.url))}</a>
            <span class="pill pill-muted">${escapeHtml(document.type.toUpperCase())}</span>
            <span class="subtle">linked from ${document.linked_from.map((url) => escapeHtml(pathFromUrl(url))).join(", ")}</span>
            ${renderMachineCheck(document.machine_check)}
            ${renderReviewSelect(`document:${document.url}`, pathFromUrl(document.url))}
          </li>
        `).join("")}
      </ul>
    </details>
  `;
}

// What axe could not decide on this run, and what only a person can check.
// Every element axe could not decide for one rule. Each can get its own
// result, apart from the rule's; the first five show, the rest fold away.
// Plain words for the keyboard check and axe's best-practice rules: what is
// wrong, and why it matters to someone using the page.
const hintTitles = {
  "keyboard-unreachable": ["Looks clickable, but the keyboard cannot reach it", "Someone who cannot use a mouse cannot use this control at all. Make it a button or a link. (WCAG 2.1.1)"],
  "focus-not-visible": ["No visible focus when reached with Tab", "Keyboard users cannot see where they are on the page. Give it an outline or other visible change on focus. (WCAG 2.4.7)"],
  "heading-order": ["Heading levels skip", "Screen reader users move by headings; a jump from level 2 to 4 suggests missing content."],
  "page-has-heading-one": ["The page has no main heading", "A level-1 heading tells screen reader users what the page is about."],
  "landmark-one-main": ["The page has no main region", "Screen reader users jump straight to the main content using this region."],
  "landmark-main-is-top-level": ["The main region sits inside another region", "Nested regions confuse the page outline screen readers announce."],
  "landmark-no-duplicate-main": ["The page has more than one main region", "There should be one place a 'skip to main content' jump lands."],
  "landmark-unique": ["Two regions have the same name", "Screen reader users cannot tell them apart in the list of regions."],
  "landmark-complementary-is-top-level": ["A sidebar region sits inside another region", "Nested regions confuse the page outline screen readers announce."],
  "region": ["Content outside any region", "Screen reader users who move by region skip this content."],
  "skip-link": ["A skip link points nowhere", "The 'skip to content' link must land on something on the page."],
  "empty-heading": ["A heading with no text", "Screen readers announce an empty heading, which is confusing."],
  "tabindex": ["A positive tabindex", "It changes the Tab order away from the reading order."],
  "image-redundant-alt": ["Alt text repeats nearby text", "Screen readers read the same words twice."]
};

function renderUndecidedElements(group, title) {
  const elements = group.elements ?? group.examples;
  const isHint = (group.kind ?? "undecided") !== "undecided";
  const item = (element) => {
    const name = `${pathFromUrl(element.page_url)} ${element.selector}`;
    const recorded = element.subject ? state.runDetail.review?.recorded?.[element.subject] : null;
    const result = recorded ? reviewResults.find((choice) => choice.value === recorded.result)?.label : "";
    return `
      <li>
        <a href="${escapeHtml(element.page_url)}" target="_blank" rel="noreferrer">${escapeHtml(pathFromUrl(element.page_url))}</a>
        ${renderCopyable(element.selector, "selector")}
        <span class="subtle">${escapeHtml(element.message)}</span>
        ${element.subject && !isHint ? `<details data-open-key="${escapeHtml(element.subject)}">
          <summary>Result for ${escapeHtml(name)}${result ? `: ${escapeHtml(result)}` : ""}</summary>
          ${renderReviewSelect(element.subject, `${title}: ${name}`)}
        </details>` : ""}
      </li>`;
  };
  const shown = elements.slice(0, 5).map(item).join("");
  const rest = elements.slice(5);
  return `
    ${isHint ? "" : '<p class="hint">The result above is for the rule. An element that differs can get its own result below.</p>'}
    <ul>${shown}</ul>
    ${rest.length ? `<details data-open-key="all-${escapeHtml(group.rule_id)}">
      <summary>${plural(rest.length, "more element", "more elements")}</summary>
      <ul>${rest.map(item).join("")}</ul>
    </details>` : ""}`;
}

function renderReviewPanel() {
  const review = state.runDetail.review;
  if (!review) {
    return "";
  }
  const renderGroups = (kind) => review.items.filter((group) => (group.kind ?? "undecided") === kind).map((group) => {
    const criteria = group.wcag?.criteria ?? [];
    const plain = kind !== "undecided" ? hintTitles[group.rule_id] : null;
    const title = plain ? plain[0] : criteria.length > 0
      ? criteria.map((criterion) => `${criterion.id} ${criterion.name ?? ""}`.trim()).join(", ")
      : group.rule_id;
    return `
      <li>
        <details data-open-key="undecided-${escapeHtml(group.rule_id)}">
          <summary>${escapeHtml(title)}: ${plural(group.count, "element", "elements")} on ${plural(group.page_count, "page", "pages")}</summary>
          <p>${escapeHtml(plain ? plain[1] : group.rule_help)}</p>
          ${kind === "undecided" ? `<div class="review-result">${renderReviewSelect(`undecided:${group.rule_id}`, title)}</div>` : ""}
          ${renderUndecidedElements(group, title)}
        </details>
      </li>
    `;
  }).join("");
  const groups = renderGroups("undecided");
  const advisory = renderGroups("advisory");
  const keyboard = renderGroups("keyboard");
  const reported = review.reported_issues ?? [];
  return `
    <section class="panel panel-stack-gap" id="review-section" tabindex="-1" aria-labelledby="review-title">
      <h3 id="review-title">Needs review</h3>
      <p class="hint">Automated rules catch some WCAG failures, not all. Below are elements axe could not judge on its own, then checks automated rules cannot make. Neither counts as a finding. A person can record results here, or an agent with a browser can record them over MCP. Record what you find: results are kept for the site and printed in its compliance report.</p>
      ${renderRecordingAs()}
      ${review.collected === false
        ? '<p class="hint">This scan did not record what axe could not decide or which documents the pages link to. Run a new full scan to see them.</p>'
        : `${groups ? `<h4>Axe could not decide</h4><ul class="review-list">${groups}</ul>` : '<p class="hint">Axe decided every element it checked on this run.</p>'}
      ${keyboard ? `<h4>Keyboard check</h4><p class="hint">The scan pressed Tab through each page. Each group below is one kind of problem, listed page by page. They are strong hints, not certainties: check each on the page. Both are WCAG failures when confirmed.</p><ul class="review-list">${keyboard}</ul>` : ""}
      ${advisory ? `<h4>Best practice</h4><p class="hint">Not WCAG failures on their own, but each makes the page harder to use with a screen reader, and they often point at a failure.</p><ul class="review-list">${advisory}</ul>` : ""}
      ${renderDocuments(state.runDetail.documents ?? [])}`}
      ${renderPackets(state.runDetail.run.id)}
      <h4>Reported by people and agents</h4>
      <p class="hint">Problems found by hand that the scan did not flag. They are printed in the compliance report.</p>
      ${reported.length > 0 ? `<ul class="review-list">${reported.map((issue) => `
        <li>
          <strong>${escapeHtml(issue.criterion)} ${escapeHtml(issue.criterion_name ?? "")}</strong> ${renderBadge(issue.status)}
          on <a href="${escapeHtml(issue.page_url)}" target="_blank" rel="noopener">${escapeHtml(pathFromUrl(issue.page_url))}</a>${issue.selector ? ` <code>${escapeHtml(issue.selector)}</code>` : ""}
          <p>${escapeHtml(issue.description)} <span class="subtle">Reported by ${escapeHtml(issue.reported_by)}.</span></p>
          ${issue.note ? `<p class="hint">${escapeHtml(issue.note)} (${escapeHtml(issue.updated_by ?? "")})</p>` : ""}
          ${issue.status === "open" ? `<button class="button-secondary button-inline" type="button" data-action="reported-fixed" data-issue-id="${escapeHtml(issue.id)}">Mark fixed</button>` : ""}
        </li>`).join("")}</ul>` : ""}
      <details data-open-key="report-issue">
        <summary>Report a problem the scan missed</summary>
        <form id="report-issue-form" class="stack-form">
          <label for="report-page">Page address</label>
          <input id="report-page" name="page_url" type="url" required value="${escapeHtml(state.runDetail.run?.scan_target?.base_url ?? "")}">
          <label for="report-criterion">WCAG criterion number <span class="subtle">(for example 2.1.1)</span></label>
          <input id="report-criterion" name="criterion" required pattern="[1-4]\\.[0-9]+\\.[0-9]+" inputmode="decimal">
          <label for="report-selector">Element <span class="subtle">(a CSS selector, optional)</span></label>
          <input id="report-selector" name="selector">
          <label for="report-description">What is wrong, and how you found it</label>
          <textarea id="report-description" name="description" required minlength="10" rows="3"></textarea>
          <button type="submit">Report it</button>
        </form>
      </details>
      <h4>Check by hand on each page template</h4>
      <ul class="review-list">
        ${review.manual_checks.map((check) => `
          <li>
            <strong>${escapeHtml(check.title)}</strong> (${escapeHtml(check.criteria.join(", "))}): ${escapeHtml(check.how)}
            <div class="review-result">${renderReviewSelect(`check:${check.id}`, check.title)}</div>
          </li>
        `).join("")}
      </ul>
    </section>
  `;
}

function renderRescanProgress() {
  if (state.activeRuns.length === 0) {
    return renderRescanResults() || '<p class="hint">No rescans are currently running. Launch a page, path, or full rescan to watch progress here.</p>';
  }

  return `
    ${renderRescanResults()}
    <div class="progress-list" style="margin-top: 16px;">
      ${state.activeRuns.map((run) => `
        <div class="progress-item">
          <div class="status-row">
            ${renderBadge(run.state)}
            ${renderBadge(run.mode)}
            <button class="button-secondary" data-action="open-run" data-run-id="${escapeHtml(run.id)}">Open run</button>
            ${renderLiveBrowser(run)}
          </div>
          ${renderAttention(run)}
          <p><span class="mono">${escapeHtml(run.id)}</span></p>
          <p>${escapeHtml(run.scan_target.site_key)} / ${escapeHtml(run.scan_target.environment)} / ${escapeHtml(run.scan_target.branch)}</p>
          <p>Pages: ${escapeHtml(String(run.summary.pages_scanned))} | Findings: ${escapeHtml(String(run.summary.findings_total))}</p>
        </div>
      `).join("")}
    </div>
  `;
}

// How many pages share the open finding's row, from the list it was opened from.
function repeatCount(finding) {
  return state.runDetail.findings.find((item) => item.id === finding.id)?.repeat_count ?? 1;
}

// Pictures the scans took of this problem, oldest first, so a person can
// check a fix by eye.
function renderEvidence(shots) {
  if (!shots || shots.length === 0) {
    return "";
  }
  const items = shots.map((shot) => {
    const where = `${escapeHtml(shot.page_url)} (<a href="#/runs/${escapeHtml(shot.scan_run_id)}">the scan</a>)`;
    if (shot.state === "absent") {
      return `<li><p>The element is no longer on the page.</p><p class="subtle">${where}</p></li>`;
    }
    if (!shot.image_url) {
      return `<li><p>Found, but no picture was taken.</p><p class="subtle">${where}</p></li>`;
    }
    return `<li><img src="${escapeHtml(shot.image_url)}" alt="As found by the scan: ${escapeHtml(shot.selector)}" loading="lazy" ${shot.width ? `width="${shot.width}" height="${shot.height}"` : ""}><p class="subtle">${where}</p></li>`;
  });
  // Until a scan stops finding it, there is no "after" to show.
  if (!shots.some((shot) => shot.state === "absent")) {
    items.push('<li class="evidence-pending"><p>No after picture yet. One is taken when a scan no longer finds this problem.</p></li>');
  }
  return `
    <section class="evidence" aria-labelledby="evidence-heading">
      <h3 id="evidence-heading">Before and after</h3>
      <p class="subtle">The pink box marks the element the scan flagged.</p>
      <ol>${items.join("")}</ol>
    </section>
  `;
}

function renderFindingDetail() {
  const { findingDetail } = state;

  if (findingDetail.loading) {
    return `<aside class="detail-shell">${renderLoading("Loading finding detail")}</aside>`;
  }

  if (findingDetail.error) {
    return `<aside class="detail-shell">${renderError("Finding detail failed", findingDetail.error)}</aside>`;
  }

  if (!findingDetail.item) {
    return `
      <aside class="detail-shell detail-shell--empty" id="finding-detail-pane">
        <p class="eyebrow">Finding Detail</p>
        <h2>Choose a finding to inspect it.</h2>
        <p>Selection keeps the evidence, status controls, and history pinned here while the list scrolls independently.</p>
      </aside>
    `;
  }

  const finding = findingDetail.item.finding;
  const history = findingDetail.statusHistory;
  const requireIgnoreFields = findingDetail.form.status === "ignored";
  const metadata = finding.rule_metadata ?? {};
  const hasMetadata = hasEnrichedGuidance(finding);
  const guidance = getFindingGuidance(finding.rule_id, { generic: !hasMetadata });

  return `
    <aside class="detail-shell" id="finding-detail-pane" tabindex="0" aria-label="Finding detail">
      ${state.route.view === "run-detail" ? '<button class="button-secondary button-inline phone-only" type="button" data-action="back-to-findings">Back to findings</button>' : ""}
      <div class="status-row">
        ${renderBadge(finding.severity)}
        ${renderBadge(finding.status)}
        ${finding.diff_status ? renderBadge(finding.diff_status) : ""}
      </div>
      <h2 id="finding-heading" tabindex="-1">${escapeHtml(findingTitle(finding))}</h2>
      <p class="subtle">${escapeHtml(finding.rule_id)} ${renderTitleIiNote(finding)}</p>
      ${repeatCount(finding) > 1 ? `<div class="callout">
        <p>This element fails the same way on ${escapeHtml(String(repeatCount(finding)))} pages. A status set here changes this page only; to change them all, use Fix once, clear many.</p>
        <div class="actions"><button class="button-secondary" type="button" data-action="show-repeats" data-rule-id="${escapeHtml(finding.rule_id)}">Show every page</button></div>
      </div>` : ""}
      ${renderVerification(finding)}
      ${renderEvidence(findingDetail.evidence)}
      <form id="status-update-form" class="status-log">
        <h3>Status Update</h3>
        <div class="filter-grid">
          ${renderField({ form: "status-update-form", label: "Status", name: "status", value: findingDetail.form.status, type: "select", options: findingStatuses, includeEmpty: false })}
          ${requireIgnoreFields ? renderField({ form: "status-update-form",
            label: "Why ignore it",
            name: "ignore_kind",
            value: findingDetail.form.ignore_kind || "accepted",
            type: "select",
            options: [
              { value: "accepted", label: "Accepted until a date" },
              { value: "false_positive", label: "Not an issue (false positive)" }
            ],
            includeEmpty: false
          }) : ""}
          ${requireIgnoreFields && (findingDetail.form.ignore_kind || "accepted") === "accepted"
            ? renderField({ form: "status-update-form", label: "Accepted until", name: "accepted_until", value: findingDetail.form.accepted_until || defaultAcceptedUntil(), type: "date", required: true })
            : ""}
        </div>
        ${renderField({ form: "status-update-form", label: "Note", name: "note", value: findingDetail.form.note, type: "textarea", placeholder: "What changed, who owns it, or why it is being ignored.", required: requireIgnoreFields })}
        ${requireIgnoreFields ? renderIgnoreWarnings(findingDetail.form) : ""}
        ${requireIgnoreFields ? `<p class="hint">${(findingDetail.form.ignore_kind || "accepted") === "accepted"
          ? "Say why it is accepted. On that date the finding reopens, so the decision is made again."
          : "Say why the scanner is wrong. A false positive stays ignored and is listed as such in the report."}</p>` : ""}
        ${findingDetail.form.status === "resolved" ? '<p class="hint">Resolved says the fix is in. The next scan of this page checks it, and reopens the finding if the issue is still there.</p>' : ""}
        ${findingDetail.submitError ? renderError("Status update failed", findingDetail.submitError) : ""}
        ${renderRecordingAs()}
        <div class="actions">
          <button class="button-primary" type="submit" ${findingDetail.submitting ? "disabled" : ""}>${findingDetail.submitting ? "Saving..." : "Update status"}</button>
          <button class="button-secondary" type="button" data-action="verify-page" data-page-url="${escapeHtml(finding.latest_instance.page_url)}">Rescan this page now</button>
        </div>
      </form>

      <div class="detail-meta">
        <div class="meta-grid">
          <dl class="meta-item">
            <dt>Page</dt>
            <dd class="mono"><a href="${escapeHtml(finding.latest_instance.page_url || finding.latest_instance.normalized_url)}" target="_blank" rel="noreferrer">${escapeHtml(finding.latest_instance.normalized_url)}</a></dd>
          </dl>
          <dl class="meta-item">
            <dt>Selector</dt>
            <dd>${renderCopyable(finding.latest_instance.selector, "selector")}</dd>
          </dl>
          <dl class="meta-item">
            <dt>Detected</dt>
            <dd>${formatDateTime(finding.latest_instance.detected_at)}</dd>
          </dl>
          ${finding.status === "ignored" ? `<dl class="meta-item">
            <dt>Ignored until</dt>
            <dd>${finding.ignore_kind === "false_positive" ? "Always: not an issue" : finding.ignore_expires_at ? formatDateTime(finding.ignore_expires_at) : "No date"}</dd>
          </dl>` : ""}
        </div>
        <div class="panel">
          <h3>Snippet</h3>
          ${finding.latest_instance.snippet ? renderCopyable(finding.latest_instance.snippet, "snippet") : '<p class="subtle">No snippet captured.</p>'}
        </div>
      </div>

      ${finding.latest_instance.failure_summary ? `
        <div class="panel info-panel">
          <h3>What is wrong</h3>
          ${renderFailureSummary(finding.latest_instance.failure_summary)}
        </div>
      ` : ""}

      ${guidance ? `
        <details class="guidance-shell" open>
          <summary>How to fix</summary>
          <div class="guidance-body">
            <h3>${escapeHtml(guidance.title)}</h3>
            <p>${escapeHtml(guidance.summary)}</p>
            <p><strong>Where to look:</strong> ${escapeHtml(guidance.whereToLook)}</p>
            <ul class="guidance-list">
              ${guidance.options.map((option) => `<li>${escapeHtml(option)}</li>`).join("")}
            </ul>
          </div>
        </details>
      ` : ""}

      ${hasMetadata ? `
        <div class="panel info-panel">
          <h3>${escapeHtml(metadata.rule_help || "Rule Guidance")}</h3>
          <p>${escapeHtml(metadata.rule_description || "Scanner metadata is partial for this rule, but this run includes enriched rule context.")}</p>
          ${metadata.rule_help_url ? `<p><a href="${escapeHtml(metadata.rule_help_url)}" target="_blank" rel="noreferrer">Open scanner help</a></p>` : ""}
          <details data-open-key="finding-tags"><summary>Standards references</summary>${renderTagPills(metadata.rule_tags)}</details>
        </div>
      ` : ""}


      <div class="status-log">
        <h3>Status History</h3>
        ${history.length === 0 ? '<p class="hint">No status changes recorded yet for this finding.</p>' : `
          <div class="status-timeline">
            ${history.map((event) => `
              <div class="timeline-item">
                <div class="status-row">
                  ${renderBadge(event.new_status)}
                  <span class="subtle">${escapeHtml(event.changed_by)}</span>
                </div>
                <p>${event.previous_status === event.new_status
                  ? `Still ${escapeHtml(statusLabel(event.new_status))}`
                  : `${escapeHtml(statusLabel(event.previous_status))} to ${escapeHtml(statusLabel(event.new_status))}`}, ${escapeHtml(formatDateTime(event.changed_at))}</p>
                ${event.note ? `<p>${escapeHtml(event.note)}</p>` : ""}
                ${event.ignore_expires_at ? `<p>Ignore expires ${escapeHtml(formatDateTime(event.ignore_expires_at))}</p>` : ""}
              </div>
            `).join("")}
          </div>
        `}
      </div>
    </aside>
  `;
}

function renderModal() {
  const { modal } = state;
  if (!modal.kind) {
    return "";
  }

  if (modal.kind === "who") {
    return `
      <div class="modal-backdrop" data-modal-backdrop="true">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="who-title" data-modal-panel>
          <div class="modal-head">
            <div>
              <h2 id="who-title">Who is making this change?</h2>
            </div>
            <button class="button-secondary button-inline" type="button" data-action="close-modal">Close</button>
          </div>
          <form id="who-form">
            <p class="hint">Your name is saved in this browser and recorded with each decision you make: statuses, exceptions and manual checks. The compliance report prints it.</p>
            <div class="field">
              <label for="who-name">Your name</label>
              <input id="who-name" name="name" type="text" autocomplete="name" list="known-people" maxlength="120" required value="${escapeHtml(state.yourName)}" aria-describedby="who-help${modal.error ? " who-error" : ""}">
              <datalist id="known-people">${(state.knownPeople ?? []).map((name) => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist>
              <p id="who-help" class="hint">A first and last name, or an email. Names already used here are offered as you type.</p>
              ${modal.error ? `<p id="who-error" class="field-error" role="alert">${escapeHtml(modal.error)}</p>` : ""}
            </div>
            <div class="actions modal-actions">
              <button class="button-secondary" type="button" data-action="close-modal">Cancel</button>
              <button class="button-primary" type="submit">Continue</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (modal.kind === "invite") {
    const invite = modal.invite;
    return `
      <div class="modal-backdrop" data-modal-backdrop="true">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="invite-title" data-modal-panel>
          <div class="modal-head">
            <div>
              <p class="eyebrow">Invite</p>
              <h2 id="invite-title">Invite someone to watch and help</h2>
            </div>
            <button class="button-secondary button-inline" type="button" data-action="close-modal">Close</button>
          </div>
          <p class="hint">Send the link, or the PIN for them to enter on the join page. Anyone who joins can start scans, change findings, and control the live browser. Both expire in 24 hours.</p>
          ${modal.error ? renderError("Could not create an invite", modal.error) : ""}
          ${invite?.warning ? `<p class="callout warning" role="alert">${escapeHtml(invite.warning)}</p>` : ""}
          ${invite ? `
            <div class="field">
              <label for="invite-link">Invite link</label>
              <input id="invite-link" type="text" readonly value="${escapeHtml(invite.link)}">
            </div>
            <div class="field">
              <label for="invite-pin">PIN</label>
              <input id="invite-pin" type="text" readonly class="mono" value="${escapeHtml(invite.pin)}">
            </div>
            <div class="actions modal-actions">
              <button class="button-primary" type="button" data-action="copy-invite">Copy invite message</button>
            </div>
            <p class="hint" role="status">${escapeHtml(modal.copied ? "Copied. Paste it into Teams or email." : "")}</p>
          ` : '<p class="hint" role="status">Creating invite...</p>'}
        </div>
      </div>
    `;
  }

  if (modal.kind === "delete-run" && modal.deleteRun) {
    const run = modal.deleteRun;
    return `
      <div class="modal-backdrop" data-modal-backdrop="true">
        <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="delete-run-title" data-modal-panel>
          <div class="modal-head">
            <div>
              <p class="eyebrow">Delete run</p>
              <h2 id="delete-run-title">Remove this scan run?</h2>
            </div>
            <button class="button-secondary button-inline" type="button" data-action="close-modal">Close</button>
          </div>
          <p class="hint">This permanently removes the run and what it found on each page. The compliance report will list this deletion, by ${escapeHtml(state.yourName)}.</p>
          <div class="meta-grid">
            <dl class="meta-item">
              <dt>Target</dt>
              <dd>${escapeHtml(run.scan_target.site_key)} / ${escapeHtml(run.scan_target.environment)} / ${escapeHtml(run.scan_target.branch)}</dd>
            </dl>
            <dl class="meta-item">
              <dt>Run</dt>
              <dd class="mono">${escapeHtml(run.id)}</dd>
            </dl>
            <dl class="meta-item">
              <dt>State</dt>
              <dd>${escapeHtml(run.state)}</dd>
            </dl>
            <dl class="meta-item">
              <dt>Started</dt>
              <dd>${escapeHtml(formatDateTime(run.started_at))}</dd>
            </dl>
          </div>
          ${modal.error ? renderError("Delete failed", modal.error) : ""}
          <div class="actions modal-actions">
            <button class="button-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="button-danger" type="button" data-action="delete-run" data-run-id="${escapeHtml(run.id)}" ${modal.submitting ? "disabled" : ""}>${modal.submitting ? "Deleting..." : "Delete run"}</button>
          </div>
        </div>
      </div>
    `;
  }

  const form = modal.newScan;
  const isRescan = modal.isRescan;
  const profileOptions = state.complianceProfiles.items.map((profile) => ({
    value: profile.id,
    label: profile.label
  }));
  const selectedProfile = getSelectedModalComplianceProfile();
  return `
    <div class="modal-backdrop" data-modal-backdrop="true">
      <div class="modal-panel modal-panel--wide" role="dialog" aria-modal="true" aria-labelledby="new-scan-title" data-modal-panel>
        <div class="modal-head">
          <div>
            <p class="eyebrow">${isRescan ? "Full Rescan" : "Add Site"}</p>
            <h2 id="new-scan-title">${isRescan ? "Launch a full rescan" : "Add a site and start a scan"}</h2>
          </div>
          <button class="button-secondary button-inline" type="button" data-action="close-modal">Close</button>
        </div>
        <p class="hint">${isRescan ? "Review or adjust scan options, then launch a full rescan of the site." : "Enter the site's address. The first full scan starts at once; everything else has a working default."}</p>
        <form id="new-scan-form" class="toolbar">
          <div class="new-site-main">
            ${renderField({ form: "new-scan-form", label: "Website address", name: "base_url", value: form.base_url, type: "url", placeholder: "https://www.example.gov/", required: true })}
            ${renderField({ form: "new-scan-form", label: "Name", name: "site_key", value: form.site_key, placeholder: siteNameFromUrl(form.base_url) || "Taken from the address" })}
            ${isRescan ? "" : renderField({ form: "new-scan-form", label: "Rescan", name: "rescan_every_days", value: form.rescan_every_days, type: "select", options: rescanChoices.map((choice) => ({ value: choice.days, label: choice.label })), includeEmpty: false })}
          </div>
          ${siteCollision(form) ? `<p class="hint">A site named ${escapeHtml(siteCollision(form))} already exists. Starting this scan updates its address.</p>` : ""}
          ${siteWithSameHost(form) ? `<p class="callout">${escapeHtml(siteNameFromUrl(form.base_url))} is already in the list as ${escapeHtml(siteWithSameHost(form))}. To scan it again, open that site and use Launch full rescan, so its history stays in one place.</p>` : ""}
          <details class="advanced">
            <summary>Advanced</summary>
          <div class="filter-grid">
            ${renderField({ form: "new-scan-form", label: "Environment", name: "environment", value: form.environment, placeholder: "production" })}
            ${renderField({ form: "new-scan-form", label: "Branch", name: "branch", value: form.branch, placeholder: "main" })}
            ${renderField({ form: "new-scan-form", label: "Compliance profile", name: "compliance_profile_id", value: form.compliance_profile_id || state.complianceProfiles.defaultProfileId, type: "select", options: profileOptions, includeEmpty: false })}
            ${renderField({ form: "new-scan-form", label: "Reason", name: "reason", value: form.reason, placeholder: isRescan ? "Check fixes since the last scan" : "First scan of the site" })}
            ${renderField({ form: "new-scan-form", label: "Max pages", name: "max_pages", value: form.max_pages, type: "number" })}
            ${renderField({ form: "new-scan-form", label: "Max depth", name: "max_depth", value: form.max_depth, type: "number" })}
            ${renderField({ form: "new-scan-form", label: "Retries", name: "retries", value: form.retries, type: "number" })}
          </div>
          <div class="check-group">
            <div class="field field-check">
              <input id="new-scan-form-dark_mode" name="dark_mode" type="checkbox" ${form.dark_mode ? "checked" : ""} aria-describedby="new-scan-form-dark_mode-hint">
              <label for="new-scan-form-dark_mode">Skip dark mode</label>
              <p class="hint" id="new-scan-form-dark_mode-hint">Pages that change when the device is set to dark are checked again in dark. Tick this to skip that and save time.</p>
            </div>
            <div class="field field-check">
              <input id="new-scan-form-check_pdfs_off" name="check_pdfs_off" type="checkbox" ${form.check_pdfs_off ? "checked" : ""} aria-describedby="new-scan-form-check_pdfs_off-hint">
              <label for="new-scan-form-check_pdfs_off">Skip PDF checks</label>
              <p class="hint" id="new-scan-form-check_pdfs_off-hint">A full scan checks linked PDFs with veraPDF. Tick this to skip them; they stay on the list for review.</p>
            </div>
            <div class="field field-check">
              <input id="new-scan-form-review_packets" name="review_packets" type="checkbox" ${form.review_packets ? "checked" : ""} aria-describedby="new-scan-form-review_packets-hint new-scan-form-review_packets-privacy">
              <label for="new-scan-form-review_packets">Take pictures for the manual checks</label>
              <p class="hint" id="new-scan-form-review_packets-hint">For an AI agent to look at afterwards. On up to 3 pages: each Tab press, the page as wide as a phone, images beside their alt text, and what a screen reader would say.</p>
              <p class="hint" id="new-scan-form-review_packets-privacy"><strong>The pictures are saved with the scan and sent to the AI model your agent uses. Leave this off if pages show private information.</strong></p>
            </div>
          </div>
          ${selectedProfile ? `
            <div class="panel info-panel">
              <h3>${escapeHtml(selectedProfile.label)}</h3>
              <p>Targets ${escapeHtml(selectedProfile.standard_target)} using profile version ${escapeHtml(selectedProfile.version)}.</p>
              ${renderTagPills(selectedProfile.axe_tags)}
            </div>
          ` : ""}
          ${state.complianceProfiles.loading ? '<p class="hint">Loading compliance profiles.</p>' : ""}
          ${state.complianceProfiles.error ? `<p class="hint">Profile catalog unavailable: ${escapeHtml(state.complianceProfiles.error)}. The API default will be used.</p>` : ""}
          <div class="filter-grid modal-text-grid">
            ${renderField({ form: "new-scan-form", label: "Path allowlist", name: "path_allowlist", value: form.path_allowlist, type: "textarea", placeholder: "/docs, one path per line" })}
            ${renderField({ form: "new-scan-form", label: "Path denylist", name: "path_denylist", value: form.path_denylist, type: "textarea", placeholder: "/search, one path per line" })}
            ${renderField({ form: "new-scan-form", label: "Seed URLs", name: "seed_urls", value: form.seed_urls, type: "textarea", placeholder: "https://docs.example.gov/, one URL per line" })}
          </div>
          </details>
          ${modal.error ? renderError("Scan launch failed", modal.error) : ""}
          ${modal.sameSite ? `
            <div class="callout warning" role="alert">
              <p><strong>${escapeHtml(modal.sameSite.site_key)} / ${escapeHtml(modal.sameSite.environment)} / ${escapeHtml(modal.sameSite.branch)}</strong> already scans ${escapeHtml(modal.sameSite.base_url)}. Scanning it there keeps its history, so fixed problems show as fixed rather than everything showing as new.</p>
              <div class="status-row">
                <button type="button" data-action="use-existing-site">Scan ${escapeHtml(modal.sameSite.site_key)}</button>
                <button type="button" class="button-secondary" data-action="new-site-anyway">Start a separate history</button>
              </div>
            </div>` : ""}
          <div class="actions modal-actions">
            <button class="button-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="button-primary" type="submit" ${modal.submitting ? "disabled" : ""}>${modal.submitting ? "Launching..." : isRescan ? "Start scan" : "Add site + start scan"}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

// A key that finds the same control again after the page is re-rendered.
function focusKey(element) {
  if (!element || element === document.body || !document.querySelector("#app")?.contains(element)) {
    return null;
  }
  if (element.id) {
    return `#${CSS.escape(element.id)}`;
  }
  // A form's submit button, found again by its form.
  if (element.type === "submit" && element.form?.id) {
    return `#${CSS.escape(element.form.id)} [type="submit"]`;
  }
  const attributes = ["data-action", "data-run-id", "data-finding-id", "data-group-id", "data-list", "data-page", "data-theme", "href", "data-copy"]
    .filter((name) => element.hasAttribute(name))
    .map((name) => `[${name}="${CSS.escape(element.getAttribute(name))}"]`);
  return attributes.length > 0 ? `${element.tagName.toLowerCase()}${attributes.join("")}` : null;
}

let renderedModalKind = "";
let modalOpenerKey = null;
let renderedRouteKey = null;
let headingFocusPending = false;
let announcedErrors = new Set();

function announce(message) {
  const announcer = document.querySelector("#announcer");
  if (!announcer) {
    return;
  }
  announcer.textContent = "";
  // A fresh text node after a tick makes repeat messages announce again.
  setTimeout(() => {
    announcer.textContent = message;
  }, 50);
}

function pageTitle() {
  if (state.route.view === "run-detail") {
    const run = state.runDetail.run;
    return run ? `${run.scan_target.site_key} scan run · WCAG-Guide` : "Scan run · WCAG-Guide";
  }
  return "Runs · WCAG-Guide";
}

// Re-renders the whole app, then puts focus back where the person had it:
// the same control (with its caret), the dialog that just opened, the
// control that opened a dialog that just closed, or the heading of a page
// they just navigated to.
function render() {
  const app = document.querySelector("#app");
  const content = state.route.view === "run-detail" ? renderRunDetailView() : renderRunsView();

  const active = document.activeElement;
  const activeKey = focusKey(active);
  // Disclosures a person opened stay open across re-renders.
  const openKeys = new Set([...app.querySelectorAll("details[data-open-key]")]
    .filter((node) => node.open).map((node) => node.dataset.openKey));
  const caret = active && typeof active.selectionStart === "number"
    ? [active.selectionStart, active.selectionEnd]
    : null;

  app.innerHTML = `
    <div class="shell" ${state.modal.kind ? "inert" : ""}>
      <header>
        ${renderHero()}
        ${renderNav()}
      </header>
      <main id="main" tabindex="-1">
        ${content}
      </main>
    </div>
    ${renderModal()}
  `;
  for (const node of app.querySelectorAll("details[data-open-key]")) {
    if (openKeys.has(node.dataset.openKey)) {
      node.open = true;
    }
  }
  document.title = pageTitle();
  syncLiveEmbed();
  const routeKey = `${state.route.view}:${state.route.runId ?? ""}`;
  if (renderedRouteKey !== null && routeKey !== renderedRouteKey) {
    headingFocusPending = true;
  }
  const modalOpened = state.modal.kind && !renderedModalKind;
  const modalClosed = !state.modal.kind && renderedModalKind;
  if (modalOpened) {
    modalOpenerKey = activeKey;
  }
  renderedModalKind = state.modal.kind;
  renderedRouteKey = routeKey;

  if (modalOpened) {
    // A dialog with a form starts in its first field, not on Close.
    const panel = document.querySelector("[data-modal-panel]");
    (panel?.querySelector("form input:not([type=hidden]), form select, form textarea") ?? focusableIn(panel)[0])?.focus();
  } else if (modalClosed) {
    (modalOpenerKey && document.querySelector(modalOpenerKey))?.focus();
    modalOpenerKey = null;
  } else if (headingFocusPending && document.querySelector("#page-heading")) {
    // Wait for the new page's heading: the first render is often a loading state.
    document.querySelector("#page-heading").focus();
    headingFocusPending = false;
  } else if (activeKey) {
    const restored = document.querySelector(activeKey);
    if (restored) {
      restored.focus({ preventScroll: true });
      if (caret && typeof restored.setSelectionRange === "function") {
        try {
          restored.setSelectionRange(caret[0], caret[1]);
        } catch {
          // Some input types do not support a caret.
        }
      }
    }
  }
  // An action that re-rendered the page names where focus belongs after.
  // Wait for the element: the first render after an action can be partial.
  if (focusAfterRender && !state.modal.kind) {
    const target = document.querySelector(focusAfterRender);
    if (target) {
      focusAfterRender = null;
      target.focus();
    }
  }

  // Announce an error once, when it first appears, not on every re-render.
  const errors = new Set([...document.querySelectorAll("#app .error-state, #app .attention-banner")]
    .map((node) => node.textContent.replace(/\s+/g, " ").trim()));
  const fresh = [...errors].filter((text) => !announcedErrors.has(text));
  if (fresh.length > 0) {
    announce(fresh.join(" "));
  }
  announcedErrors = errors;

  syncSelectedFindingIntoView();
}

function focusableIn(container) {
  if (!container) {
    return [];
  }
  return [...container.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )].filter((element) => element.offsetParent !== null || element === document.activeElement);
}

function syncSelectedFindingIntoView() {
  const selectionKey = `${state.route.view}:${state.route.runId ?? ""}:${state.route.findingId ?? ""}:${state.runDetail.findings.length}`;
  if (!state.route.findingId || selectionKey === lastAlignedSelectionKey) {
    return;
  }

  lastAlignedSelectionKey = selectionKey;

  const row = document.querySelector(`[data-finding-row="${state.route.findingId}"]`);
  const scrollParent = row?.closest(".table-scroll");
  if (row && scrollParent) {
    const rowCenter = row.offsetTop + row.offsetHeight / 2;
    const targetScrollTop = rowCenter - scrollParent.clientHeight / 2;
    const maxScrollTop = scrollParent.scrollHeight - scrollParent.clientHeight;
    scrollParent.scrollTop = Math.max(0, Math.min(targetScrollTop, maxScrollTop));
  }

  const detailPane = document.querySelector("#finding-detail-pane");
  if (detailPane) {
    detailPane.scrollTop = 0;
  }
}

function readFormData(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  // An unticked box is missing from FormData; say so, or it stays ticked.
  for (const box of form.querySelectorAll('input[type="checkbox"][name]')) {
    data[box.name] = box.checked ? "on" : "";
  }
  return data;
}

function syncFindingFormFromDetail(payload) {
  state.findingDetail.form = {
    status: payload.finding.status,
    note: "",
    ignore_kind: payload.finding.ignore_kind ?? "accepted",
    accepted_until: payload.finding.ignore_expires_at ? localDateValue(new Date(payload.finding.ignore_expires_at)) : ""
  };
}

function localDateValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Accepted issues come back after 90 days unless someone picks a date.
function defaultAcceptedUntil() {
  return localDateValue(new Date(Date.now() + 90 * 86400000));
}

// What the API needs to ignore a finding: a false positive, or an expiry at
// the end of the chosen day.
function ignoreFields(form) {
  if (form.status !== "ignored") {
    return {};
  }
  if ((form.ignore_kind || "accepted") === "false_positive") {
    return { false_positive: true };
  }
  return { ignore_expires_at: new Date(`${form.accepted_until || defaultAcceptedUntil()}T23:59:59`).toISOString() };
}

function openDeleteRunModal(runId) {
  const run = state.runDetail.run?.id === runId
    ? state.runDetail.run
    : state.runs.items.find((item) => item.id === runId) ?? state.activeRuns.find((item) => item.id === runId);

  if (!run) {
    return;
  }

  state.modal.kind = "delete-run";
  state.modal.error = "";
  state.modal.submitting = false;
  state.modal.deleteRun = run;
  render();
}

function openNewScanModal({ rescan = false } = {}) {
  // Only "Launch full rescan" starts from the run on screen; adding a site
  // starts empty, so one click cannot rescan whatever was viewed last.
  const currentRun = rescan ? state.runDetail.run : null;
  if (!currentRun && !state.modal.isRescan && state.modal.kind === "") {
    state.modal.newScan = { ...defaultNewScan, compliance_profile_id: state.complianceProfiles.defaultProfileId };
  }
  if (currentRun) {
    const opts = currentRun.scan_options ?? {};
    state.modal.newScan = {
      ...state.modal.newScan,
      site_key: currentRun.scan_target.site_key,
      environment: currentRun.scan_target.environment,
      branch: currentRun.scan_target.branch,
      base_url: currentRun.scan_target.base_url,
      compliance_profile_id: currentRun.compliance_profile?.id ?? state.modal.newScan.compliance_profile_id,
      max_pages: opts.max_pages ?? state.modal.newScan.max_pages,
      max_depth: opts.max_depth ?? state.modal.newScan.max_depth,
      concurrency: opts.concurrency ?? state.modal.newScan.concurrency,
      retries: opts.retries ?? state.modal.newScan.retries,
      dark_mode: opts.dark_mode === false ? "on" : "",
      check_pdfs_off: opts.check_pdfs === false ? "on" : "",
      review_packets: opts.review_packets === true ? "on" : "",
      path_allowlist: Array.isArray(opts.path_allowlist) ? opts.path_allowlist.join("\n") : state.modal.newScan.path_allowlist,
      path_denylist: Array.isArray(opts.path_denylist) ? opts.path_denylist.join("\n") : state.modal.newScan.path_denylist
    };
    if (rescan) {
      state.modal.newScan.reason = "";
    }
  }
  state.modal.isRescan = rescan;

  if (!state.modal.newScan.compliance_profile_id) {
    state.modal.newScan.compliance_profile_id = state.complianceProfiles.defaultProfileId;
  }
  if (state.complianceProfiles.items.length === 0 && !state.complianceProfiles.loading) {
    loadComplianceProfiles();
  }

  state.modal.kind = "new-scan";
  state.modal.error = "";
  state.modal.submitting = false;
  render();
}

function closeModal() {
  pendingNamedAction = null;
  state.modal.kind = "";
  state.modal.error = "";
  state.modal.submitting = false;
  state.modal.deleteRun = null;
  state.modal.isRescan = false;
  render();
}

function syncSelectedHvtGroup() {
  const visibleGroupIds = new Set(state.runDetail.hvtGroups.map((group) => group.group_id));
  if (state.runDetail.selectedHvtGroupId && visibleGroupIds.has(state.runDetail.selectedHvtGroupId)) {
    return;
  }

  state.runDetail.selectedHvtGroupId = state.runDetail.hvtGroups[0]?.group_id ?? null;
}

function describeRescanResult(run) {
  if (run.state === "failed") {
    return `The rescan failed. ${run.outcome?.failure_reason ?? ""}`.trim();
  }
  if (run.state === "cancelled") {
    return "The rescan was cancelled.";
  }
  const { persistent_count: persistent, resolved_count: resolved, new_count: added, pages_scanned: pages } = run.summary;
  return `${persistent} still failing, ${resolved} fixed, ${added} new on ${plural(pages, "page", "pages")}.`;
}

function trackRunProgress(run) {
  const isActive = run.state === "queued" || run.state === "running";
  const index = state.activeRuns.findIndex((item) => item.id === run.id);

  if (!isActive) {
    if (index >= 0) {
      state.activeRuns.splice(index, 1);
      if (run.id !== state.runDetail.run?.id) {
        state.rescanResults = [run, ...state.rescanResults.filter((item) => item.id !== run.id)].slice(0, 6);
        announce(`Rescan finished: ${describeRescanResult(run)}`);
        if (state.route.view === "run-detail") {
          // Finding statuses on this run may have changed.
          loadRunDetail({ background: true });
          const verifying = state.findingDetail.verifying;
          if (verifying?.runId === run.id && state.findingDetail.item?.finding.id === verifying.findingId) {
            loadFindingDetail(verifying.findingId);
          }
        }
      }
    }
    return;
  }

  if (index >= 0) {
    state.activeRuns[index] = run;
  } else {
    state.activeRuns.unshift(run);
  }

  state.activeRuns = state.activeRuns
    .filter((item, itemIndex, items) => itemIndex === items.findIndex((candidate) => candidate.id === item.id))
    .slice(0, 6);
}

async function deleteRun(runId) {
  state.modal.submitting = true;
  state.modal.error = "";
  render();

  try {
    await apiFetch(`/scan-runs/${runId}?deleted_by=${encodeURIComponent(state.yourName)}`, { method: "DELETE" });

    state.activeRuns = state.activeRuns.filter((run) => run.id !== runId);

    if (state.runDetail.run?.id === runId) {
      state.runDetail.run = null;
      state.runDetail.findings = [];
      state.findingDetail.item = null;
      state.findingDetail.statusHistory = [];
      closeModal();
      setRoute("#/runs");
      return;
    }

    closeModal();
    if (state.route.view === "runs") {
      await loadRuns();
    }
  } catch (error) {
    state.modal.error = error.message;
    state.modal.submitting = false;
    render();
  }
}

// A site's name, when none is given: its host, without "www.".
function siteNameFromUrl(value) {
  const parsed = URL.parse(value ?? "");
  return parsed ? parsed.hostname.replace(/^www\./, "") : "";
}

// An existing site at the same address under another name, if any.
function siteWithSameHost(form) {
  const host = siteNameFromUrl(form.base_url);
  if (state.modal.isRescan || !host) {
    return "";
  }
  const key = form.site_key.trim() || host;
  const match = state.portfolio.data?.sites.find((site) => siteNameFromUrl(site.scan_target.base_url) === host
    && site.scan_target.site_key !== key);
  return match?.scan_target.site_key ?? "";
}

// The name of an existing site this form would update, if any.
function siteCollision(form) {
  if (state.modal.isRescan) {
    return "";
  }
  const key = form.site_key.trim() || siteNameFromUrl(form.base_url);
  const environment = form.environment.trim() || "production";
  const branch = form.branch.trim() || "main";
  const match = state.portfolio.data?.sites.find((site) => site.scan_target.site_key === key
    && site.scan_target.environment === environment && site.scan_target.branch === branch);
  return match && match.scan_target.base_url !== form.base_url ? key : "";
}

async function submitNewScan({ newTarget = false } = {}) {
  state.modal.submitting = true;
  state.modal.error = "";
  state.modal.sameSite = null;
  render();

  const form = state.modal.newScan;
  const scanTarget = {
    site_key: form.site_key.trim() || siteNameFromUrl(form.base_url),
    environment: form.environment.trim() || "production",
    branch: form.branch.trim() || "main",
    base_url: form.base_url
  };

  try {
    const payload = await apiFetch("/scan-runs", {
      method: "POST",
      body: JSON.stringify({
        scan_target: scanTarget,
        new_target: newTarget || undefined,
        // Who started it goes in the reason, which the run keeps and shows.
        reason: [form.reason?.trim(), state.yourName ? `Started by ${state.yourName}.` : ""].filter(Boolean).join(" ") || undefined,
        compliance_profile_id: form.compliance_profile_id || undefined,
        seed_urls: splitLines(form.seed_urls),
        scan_options: {
          max_pages: Number.parseInt(form.max_pages, 10),
          max_depth: Number.parseInt(form.max_depth, 10),
          concurrency: Number.parseInt(form.concurrency, 10),
          retries: Number.parseInt(form.retries, 10),
          ...(form.dark_mode ? { dark_mode: false } : {}),
          ...(form.check_pdfs_off ? { check_pdfs: false } : {}),
          ...(form.review_packets ? { review_packets: true } : {}),
          path_allowlist: splitLines(form.path_allowlist),
          path_denylist: splitLines(form.path_denylist),
          query_param_allowlist: []
        }
      })
    });

    if (form.rescan_every_days) {
      await apiFetch("/scan-targets/schedule", {
        method: "PUT",
        body: JSON.stringify({
          site_key: scanTarget.site_key, environment: scanTarget.environment, branch: scanTarget.branch,
          rescan_every_days: Number.parseInt(form.rescan_every_days, 10)
        })
      });
    }
    trackRunProgress(payload.run);
    closeModal();
    setRoute(`#/runs/${payload.run.id}`);
  } catch (error) {
    if (error.code === "same_site") {
      state.modal.sameSite = error.details.existing;
    } else {
      state.modal.error = error.message;
    }
    state.modal.submitting = false;
    render();
  }
}

async function loadRuns({ background = false } = {}) {
  if (!background) {
    state.runs.loading = true;
    state.runs.error = "";
    render();
  }

  try {
    const payload = await apiFetch(`/scan-runs${qs({
      ...state.runs.filters,
      page: state.runs.page,
      page_size: state.runs.pageSize
    })}`);

    state.runs.items = payload.items;
    state.runs.total = payload.total;
    payload.items.forEach(trackRunProgress);
    state.runs.error = "";
  } catch (error) {
    state.runs.error = error.message;
  } finally {
    state.runs.loading = false;
    render();
  }
}

async function loadComplianceProfiles({ background = false } = {}) {
  if (!background) {
    state.complianceProfiles.loading = true;
    state.complianceProfiles.error = "";
    render();
  }

  try {
    const payload = await apiFetch("/compliance-profiles");
    state.complianceProfiles.items = payload.items;
    state.complianceProfiles.defaultProfileId = payload.default_profile_id;
    if (!state.modal.newScan.compliance_profile_id) {
      state.modal.newScan.compliance_profile_id = payload.default_profile_id;
    }
    state.complianceProfiles.error = "";
  } catch (error) {
    state.complianceProfiles.error = error.message;
  } finally {
    state.complianceProfiles.loading = false;
    render();
  }
}

async function loadRunDetail({ background = false } = {}) {
  const runId = state.route.runId;
  if (!runId) {
    return;
  }
  if (state.runDetail.forRunId !== runId) {
    state.runDetail = { ...freshRunDetail(state.runDetail.hvtGroupLevel), forRunId: runId };
  }
  let reroutedSelection = false;

  if (!background) {
    state.runDetail.loading = true;
    state.runDetail.error = "";
  }
  state.runDetail.findingsLoading = true;
  state.runDetail.findingsError = "";
  state.runDetail.hvtGroupsLoading = true;
  state.runDetail.hvtGroupsError = "";
  render();

  try {
    const [runPayload, findingsPayload, reviewPayload, documentsPayload, hvtPayload, pagesPayload] = await Promise.all([
      apiFetch(`/scan-runs/${runId}`),
      apiFetch(`/scan-runs/${runId}/findings${qs({
        ...state.runDetail.filters,
        page: state.runDetail.findingsPage,
        page_size: state.runDetail.findingsPageSize
      })}`),
      Promise.all([
        apiFetch(`/scan-runs/${runId}/review-items`).catch(() => null),
        apiFetch(`/scan-runs/${runId}/review-packets`).catch(() => null)
      ]).then(([review, pictures]) => { state.packets = { runId, ...pictures }; return review; }),
      apiFetch(`/scan-runs/${runId}/documents`).catch(() => null),
      apiFetch(`/scan-runs/${runId}/hvt-groups${qs({
        group_level: state.runDetail.hvtGroupLevel,
        page: 1,
        page_size: 200
      })}`).catch((error) => ({ __error: error })),
      apiFetch(`/scan-runs/${runId}/pages`).catch(() => null)
    ]);

    state.runDetail.run = runPayload.run;
    state.runDetail.review = reviewPayload;
    state.runDetail.documents = documentsPayload?.items ?? [];
    state.runDetail.pages = pagesPayload?.urls ?? [];
    state.runDetail.findings = findingsPayload.items;
    state.runDetail.findingsTotal = findingsPayload.total;
    state.runDetail.findingsError = "";
    if (hvtPayload?.__error) {
      state.runDetail.hvtGroups = [];
      state.runDetail.hvtGroupsError = hvtPayload.__error.message;
    } else {
      state.runDetail.hvtGroups = hvtPayload.items;
      state.runDetail.hvtGroupsError = "";
      syncSelectedHvtGroup();
    }
    trackRunProgress(runPayload.run);

    if (!state.runDetail.rescanForms.page.page_url && findingsPayload.items[0]?.latest_instance?.page_url) {
      state.runDetail.rescanForms.page.page_url = findingsPayload.items[0].latest_instance.page_url;
    }
    if (!state.runDetail.rescanForms.path.path_prefix) {
      try {
        state.runDetail.rescanForms.path.path_prefix = new URL(runPayload.run.scan_target.base_url).pathname || "/";
      } catch {
        state.runDetail.rescanForms.path.path_prefix = "/";
      }
    }

    const visibleFindingIds = new Set(findingsPayload.items.map((finding) => finding.id));
    // On a phone an open finding covers the list, so none opens by itself.
    const phone = window.matchMedia("(max-width: 700px)").matches;
    const nextSelectedFindingId = phone ? null : findingsPayload.items[0]?.id ?? null;

    if (state.route.findingId && !visibleFindingIds.has(state.route.findingId)) {
      reroutedSelection = true;
      if (nextSelectedFindingId) {
        setRoute(`#/runs/${runId}?finding=${encodeURIComponent(nextSelectedFindingId)}`);
      } else {
        setRoute(`#/runs/${runId}`);
      }
      return;
    }

    if (!state.route.findingId && nextSelectedFindingId) {
      reroutedSelection = true;
      setRoute(`#/runs/${runId}?finding=${encodeURIComponent(nextSelectedFindingId)}`);
      return;
    }
  } catch (error) {
    state.runDetail.error = error.message;
    state.runDetail.findingsError = error.message;
    state.runDetail.hvtGroupsError = error.message;
  } finally {
    state.runDetail.loading = false;
    state.runDetail.findingsLoading = false;
    state.runDetail.hvtGroupsLoading = false;
    if (!reroutedSelection) {
      render();
    }
  }
}

async function loadFindingDetail(findingId) {
  if (!findingId) {
    state.findingDetail.item = null;
    state.findingDetail.statusHistory = [];
    state.findingDetail.error = "";
    render();
    return;
  }

  state.findingDetail.loading = true;
  state.findingDetail.error = "";
  render();

  try {
    const [payload, evidence] = await Promise.all([
      apiFetch(`/findings/${findingId}`),
      apiFetch(`/findings/${findingId}/evidence`).catch(() => ({ shots: [] }))
    ]);
    state.findingDetail.item = payload;
    state.findingDetail.evidence = evidence.shots ?? [];
    state.findingDetail.statusHistory = payload.status_history;
    syncFindingFormFromDetail(payload);
    state.findingDetail.submitError = "";
    // Update the page rescan URL to match the selected finding's page.
    if (payload.finding?.latest_instance?.page_url) {
      state.runDetail.rescanForms.page.page_url = payload.finding.latest_instance.page_url;
    }
  } catch (error) {
    state.findingDetail.error = error.message;
  } finally {
    state.findingDetail.loading = false;
    render();
    // A finding a person opened takes focus, which also scrolls it into view
    // on a phone, where it renders below the list.
    if (state.findingDetail.focusOnLoad) {
      state.findingDetail.focusOnLoad = false;
      document.querySelector("#finding-heading")?.focus();
    }
  }
}

async function refreshActiveRuns() {
  const ids = new Set(state.activeRuns.map((run) => run.id));
  if (state.route.view === "run-detail" && state.runDetail.run?.id) {
    ids.add(state.runDetail.run.id);
  }

  await Promise.all(Array.from(ids).map(async (runId) => {
    try {
      const payload = await apiFetch(`/scan-runs/${runId}`);
      trackRunProgress(payload.run);
    } catch {
      return null;
    }
    return null;
  }));

  render();
}

async function launchRescan(mode) {
  const run = state.runDetail.run;
  if (!run) {
    return;
  }

  state.runDetail.rescanSubmitting = mode;
  state.runDetail.rescanError = "";
  render();

  const body = {
    scan_target: run.scan_target,
    compliance_profile_id: run.compliance_profile?.id,
    scan_options: run.scan_options ?? undefined
  };

  if (mode === "full") {
    body.reason = state.runDetail.rescanForms.full.reason || undefined;
  }

  if (mode === "path") {
    body.path_prefix = state.runDetail.rescanForms.path.path_prefix;
    body.reason = state.runDetail.rescanForms.path.reason || undefined;
  }

  if (mode === "page") {
    body.page_url = state.runDetail.rescanForms.page.page_url;
    body.reason = state.runDetail.rescanForms.page.reason || undefined;
  }

  const path = mode === "full" ? "/scan-runs" : mode === "path" ? "/scan-runs/rescan-path" : "/scan-runs/rescan-page";

  try {
    const payload = await apiFetch(path, {
      method: "POST",
      body: JSON.stringify(body)
    });

    trackRunProgress(payload.run);
    state.runDetail.rescanSubmitting = "";
    render();
    await refreshActiveRuns();
    return payload.run;
  } catch (error) {
    state.runDetail.rescanError = error.message;
    state.runDetail.rescanSubmitting = "";
    render();
  }
}

// One status for every finding in a remediation group, one request each.
async function submitGroupStatus({ groupId, status }) {
  const group = state.runDetail.hvtGroups.find((item) => item.group_id === groupId);
  state.runDetail.groupError = null;
  if (!group || !status) {
    return;
  }
  // Marking fixed is a claim about many pages: ask first.
  if (status === "resolved") {
    state.runDetail.groupConfirm = { groupId: group.group_id, status };
    focusAfterRender = '[data-action="confirm-group-status"]';
    render();
    return;
  }
  await applyGroupStatus(group, status);
}

async function applyGroupStatus(group, status) {
  state.runDetail.groupConfirm = null;
  state.runDetail.groupUndo = null;
  const label = `${findingTitle(group)} ${group.sample_selectors[0] ?? ""}`.trim();
  const form = { ...(state.runDetail.groupForm ?? {}), status };
  const note = status === "ignored" ? form.note : `Set for the group: ${label}`;
  const before = [];
  try {
    for (const findingId of groupTargets(group, status)) {
      const payload = await apiFetch(`/findings/${findingId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status, changed_by: state.yourName || "dashboard", note, ...ignoreFields(form) })
      });
      before.push({ findingId, history: payload.status_history });
    }
    state.runDetail.groupNotice = { groupId: group.group_id, text: `${plural(before.length, "finding", "findings")} marked ${status.replaceAll("_", " ")}.` };
    state.runDetail.groupUndo = { groupId: group.group_id, before };
    state.runDetail.groupForm = {};
  } catch (error) {
    state.runDetail.groupNotice = { groupId: group.group_id, text: `${plural(before.length, "finding was", "findings were")} saved before an error: ${error.message}` };
    state.runDetail.groupUndo = before.length ? { groupId: group.group_id, before } : null;
  }
  announce(state.runDetail.groupNotice.text);
  focusAfterRender = "#group-notice";
  await loadRunDetail({ background: true });
}

// Put each finding back as it was before the group change. An ignored one
// gets its earlier decision back: its reason, and its date if still ahead.
async function undoGroupStatus() {
  const undo = state.runDetail.groupUndo;
  if (!undo) {
    return;
  }
  state.runDetail.groupUndo = null;
  const restored = [];
  for (const { findingId, history } of undo.before) {
    const previous = history[0]?.previous_status;
    if (!previous) {
      continue;
    }
    const body = { status: previous, changed_by: state.yourName || "dashboard", note: "Undid a group change" };
    if (previous === "ignored") {
      const decision = history.slice(1).find((event) => event.new_status === "ignored");
      body.note = decision?.note ?? "Undid a group change";
      if (decision?.ignore_expires_at && Date.parse(decision.ignore_expires_at) > Date.now()) {
        body.ignore_expires_at = decision.ignore_expires_at;
      } else if (!decision?.ignore_expires_at) {
        body.false_positive = true;
      } else {
        continue;
      }
    }
    try {
      await apiFetch(`/findings/${findingId}/status`, { method: "PATCH", body: JSON.stringify(body) });
      restored.push(previous);
    } catch {
      // Left as the group change set it; the count below says so.
    }
  }
  const same = new Set(restored).size === 1 ? ` to ${statusLabel(restored[0])}` : "";
  const missed = undo.before.length - restored.length;
  state.runDetail.groupNotice = {
    groupId: undo.groupId,
    text: `Undone: ${plural(restored.length, "finding is", "findings are")} back${same}.${missed ? ` ${plural(missed, "finding", "findings")} could not be put back; open each to set it.` : ""}`
  };
  announce(state.runDetail.groupNotice.text);
  focusAfterRender = "#group-notice";
  await loadRunDetail({ background: true });
}

// A failed or cancelled page rescan, run again on the same pages: those it
// checked and those that failed to load.
async function retryPageRescan() {
  const run = state.runDetail.run;
  if (!run) {
    return;
  }
  const pages = [...new Set([...(state.runDetail.pages ?? []), ...(run.outcome?.pages_failed ?? []).map((page) => page.url)])].slice(0, 100);
  if (pages.length === 0) {
    state.runDetail.rescanError = "This rescan did not record which pages it was checking. Use Rescan this page now on a finding instead.";
    render();
    return;
  }
  try {
    const { run: created } = await apiFetch("/scan-runs/rescan-page", {
      method: "POST",
      body: JSON.stringify({
        scan_target: run.scan_target,
        compliance_profile_id: run.compliance_profile?.id,
        scan_options: run.scan_options ?? undefined,
        page_urls: pages,
        reason: run.reason ? `Again: ${run.reason}`.slice(0, 200) : "Rescan after a failed rescan"
      })
    });
    trackRunProgress(created);
    setRoute(`#/runs/${created.id}`);
  } catch (error) {
    state.runDetail.rescanError = error.message;
    render();
  }
}

// One page rescan of every page the group is on: the group's proof step.
async function rescanGroup() {
  const run = state.runDetail.run;
  const group = state.runDetail.hvtGroups.find((item) => item.group_id === (state.runDetail.selectedHvtGroupId ?? state.runDetail.hvtGroups[0]?.group_id));
  if (!run || !group) {
    return;
  }
  const pages = (group.page_urls?.length ? group.page_urls : group.sample_urls).slice(0, 100);
  try {
    const { run: created } = await apiFetch("/scan-runs/rescan-page", {
      method: "POST",
      body: JSON.stringify({
        scan_target: run.scan_target,
        compliance_profile_id: run.compliance_profile?.id,
        scan_options: run.scan_options ?? undefined,
        page_urls: pages,
        reason: `Check the fix for ${findingTitle(group)}`
      })
    });
    trackRunProgress(created);
    state.runDetail.groupNotice = { groupId: group.group_id, text: `Rescanning ${plural(pages.length, "page", "pages")}. Fixed findings are confirmed when it finishes.` };
    state.runDetail.groupUndo = null;
  } catch (error) {
    state.runDetail.groupNotice = { groupId: group.group_id, text: `The rescan did not start: ${error.message}` };
  }
  announce(state.runDetail.groupNotice.text);
  render();
}

async function submitStatusUpdate() {
  if (!state.findingDetail.item?.finding?.id) {
    return;
  }

  state.findingDetail.submitting = true;
  state.findingDetail.submitError = "";
  render();

  try {
    const payload = await apiFetch(`/findings/${state.findingDetail.item.finding.id}/status`, {
      method: "PATCH",
      body: JSON.stringify({
        status: state.findingDetail.form.status,
        note: state.findingDetail.form.note || undefined,
        changed_by: state.yourName || "dashboard",
        ...ignoreFields(state.findingDetail.form)
      })
    });

    state.findingDetail.item = payload;
    state.findingDetail.statusHistory = payload.status_history;
    syncFindingFormFromDetail(payload);
    announce(`Status saved: ${payload.finding.status.replaceAll("_", " ")}.`);

    if (state.route.view === "run-detail") {
      await loadRunDetail({ background: true });
    }
  } catch (error) {
    state.findingDetail.submitError = error.message;
  } finally {
    state.findingDetail.submitting = false;
    focusAfterRender = "#status-update-form button[type=submit]";
    render();
  }
}

function updateFormState(formId, values) {
  if (formId === "runs-filter-form") {
    const [site_key = "", environment = "", branch = ""] = (values.site ?? "").split("\n");
    state.runs.draftFilters = { site_key, environment, branch };
  }
  if (formId === "run-findings-filter-form") {
    state.runDetail.draftFilters = { ...state.runDetail.draftFilters, ...values };
  }
  if (formId === "hvt-groups-form") {
    state.runDetail.hvtGroupLevel = values.group_level ?? state.runDetail.hvtGroupLevel;
  }
  if (formId === "status-update-form") {
    state.findingDetail.form = { ...state.findingDetail.form, ...values };
  }
  if (formId === "group-status-form") {
    state.runDetail.groupForm = { ...(state.runDetail.groupForm ?? {}), ...values };
  }
  if (formId === "path-rescan-form") {
    state.runDetail.rescanForms.path = {
      ...state.runDetail.rescanForms.path,
      path_prefix: values.path_prefix ?? state.runDetail.rescanForms.path.path_prefix,
      reason: values.path_reason ?? state.runDetail.rescanForms.path.reason
    };
  }
  if (formId === "page-rescan-form") {
    state.runDetail.rescanForms.page = {
      ...state.runDetail.rescanForms.page,
      page_url: values.page_url ?? state.runDetail.rescanForms.page.page_url,
      reason: values.page_reason ?? state.runDetail.rescanForms.page.reason
    };
  }
  if (formId === "new-scan-form") {
    state.modal.newScan = {
      ...state.modal.newScan,
      ...values
    };
  }
}

async function onRouteChange() {
  focusAfterRender = focusAfterRoute;
  focusAfterRoute = null;
  state.route = parseRoute();
  render();

  if (state.route.view === "runs") {
    state.findingDetail.item = null;
    state.findingDetail.statusHistory = [];
    loadPortfolio();
    await loadRuns();
    return;
  }

  if (state.route.view === "run-detail") {
    if (!state.portfolio.data) {
      loadPortfolio();
    }
    await loadRunDetail();
    await loadFindingDetail(state.route.findingId);
  }
}

function attachEvents() {
  window.addEventListener("hashchange", onRouteChange);

  document.addEventListener("click", async (event) => {
    if (event.target instanceof HTMLElement && event.target.matches("[data-modal-backdrop='true']")) {
      closeModal();
      return;
    }

    const findingLink = event.target.closest?.('a.row-link[href*="?finding="]');
    if (findingLink) {
      // The finding already open: the hash does not change, so go to it here.
      if (findingLink.getAttribute("aria-current") === "true") {
        event.preventDefault();
        document.querySelector("#finding-heading")?.focus();
        return;
      }
      state.findingDetail.focusOnLoad = true;
    }

    // In-page jumps must not go through the hash router.
    const jump = event.target.closest?.('a[href="#live-embed"], a[data-jump]');
    if (jump) {
      event.preventDefault();
      const section = document.querySelector(jump.getAttribute("href"));
      section?.setAttribute("tabindex", "-1");
      section?.scrollIntoView({ block: "start" });
      section?.focus({ preventScroll: true });
      return;
    }

    const copyEl = event.target.closest(".copyable");
    if (copyEl && copyEl.dataset.copy) {
      event.stopPropagation();
      copyToClipboard(copyEl.dataset.copy);
      announce("Copied to the clipboard.");
      copyEl.classList.add("copied");
      setTimeout(() => copyEl.classList.remove("copied"), 1200);
      return;
    }

    if (event.target.closest("a.row-link")) {
      return;
    }

    if (event.target.closest("[data-action='skip-to-main']")) {
      event.preventDefault();
      document.querySelector("#main")?.focus();
      return;
    }

    const target = event.target.closest("[data-action]");
    if (!target) {
      return;
    }

    const action = target.dataset.action;
    if (action === "report-seen") {
      startReport(target.dataset.packetId);
      return;
    }

    if (action === "reported-fixed") {
      const id = target.dataset.issueId;
      await withName(async () => {
        try {
          await apiFetch(`/reported-issues/${id}`, { method: "PUT", body: JSON.stringify({ status: "fixed", updated_by: state.yourName }) });
          state.runDetail.review = await apiFetch(`/scan-runs/${state.runDetail.run.id}/review-items`);
          announce("Marked fixed.");
        } catch (error) {
          announce(`Not saved: ${error.message}`);
        }
        render();
      });
      return;
    }

    if (action === "use-existing-site" || action === "new-site-anyway") {
      if (action === "use-existing-site") {
        Object.assign(state.modal.newScan, {
          site_key: state.modal.sameSite.site_key, environment: state.modal.sameSite.environment,
          branch: state.modal.sameSite.branch, base_url: state.modal.sameSite.base_url
        });
      }
      await submitNewScan({ newTarget: action === "new-site-anyway" });
      return;
    }

    if (action === "open-invite-modal") {
      state.modal.kind = "invite";
      state.modal.invite = null;
      state.modal.copied = false;
      state.modal.error = "";
      render();
      try {
        state.modal.invite = await apiFetch("/invites", { method: "POST" });
      } catch (error) {
        state.modal.error = error.message;
      }
      render();
      return;
    }

    if (action === "copy-invite" && state.modal.invite) {
      const { link, pin } = state.modal.invite;
      await navigator.clipboard.writeText(
        `Join me in WCAG-Guide to watch a live accessibility scan: ${link}\nOr go to ${new URL("/join", link)} and enter PIN ${pin}. Expires in 24 hours.`
      ).catch(() => {});
      state.modal.copied = true;
      render();
      return;
    }

    if (action === "undo-group-status") {
      await withName(() => undoGroupStatus());
      return;
    }

    if (action === "change-name") {
      pendingNamedAction = null;
      openWhoModal();
      return;
    }

    if (action === "rescan-group") {
      await rescanGroup();
      return;
    }

    if (action === "confirm-group-status") {
      const pending = state.runDetail.groupConfirm;
      const group = state.runDetail.hvtGroups.find((item) => item.group_id === pending?.groupId);
      if (group) {
        await applyGroupStatus(group, pending.status);
      }
      return;
    }

    if (action === "cancel-group-status") {
      state.runDetail.groupConfirm = null;
      focusAfterRender = "#group-status-form button[type=submit]";
      render();
      return;
    }

    if (action === "set-theme") {
      setTheme(target.dataset.themeChoice);
      render();
      return;
    }

    if (action === "goto") {
      setRoute(target.dataset.target);
      return;
    }

    if (action === "dismiss-rescan") {
      state.rescanResults = state.rescanResults.filter((run) => run.id !== target.dataset.runId);
      render();
      return;
    }

    if (action === "cancel-run") {
      target.disabled = true;
      try {
        await apiFetch(`/scan-runs/${target.dataset.runId}/cancel`, { method: "POST" });
      } catch (error) {
        state.runDetail.error = error.message;
      }
      await loadRunDetail();
      return;
    }

    if (action === "page-list") {
      const nextPage = Number(target.dataset.page);
      if (target.dataset.list === "runs") {
        state.runs.page = nextPage;
        await loadRuns();
      } else if (target.dataset.list === "run-findings") {
        state.runDetail.findingsPage = nextPage;
        await loadRunDetail();
      }
      return;
    }

    if (action === "open-run") {
      setRoute(`#/runs/${target.dataset.runId}`);
      return;
    }

    if (action === "open-new-scan-modal") {
      openNewScanModal();
      return;
    }

    if (action === "open-rescan-modal") {
      openNewScanModal({ rescan: true });
      return;
    }

    if (action === "retry-page-rescan") {
      retryPageRescan();
      return;
    }

    if (action === "show-repeats") {
      state.runDetail.filters = { ...state.runDetail.filters, rule_id: target.dataset.ruleId, repeats: "all" };
      state.runDetail.draftFilters = { ...state.runDetail.filters };
      state.runDetail.findingsPage = 1;
      focusAfterRender = "#findings-section";
      await loadRunDetail();
      return;
    }

    if (action === "confirm-delete-run") {
      event.stopPropagation();
      const runId = target.dataset.runId;
      withName(() => openDeleteRunModal(runId));
      return;
    }

    if (action === "delete-run") {
      event.stopPropagation();
      deleteRun(target.dataset.runId);
      return;
    }

    if (action === "close-modal") {
      closeModal();
      return;
    }

    if (action === "back-to-findings") {
      const findingId = state.route.findingId;
      focusAfterRoute = `[data-finding-row="${CSS.escape(findingId)}"] .row-link`;
      setRoute(`#/runs/${state.route.runId}`);
      return;
    }

    if (action === "open-finding") {
      const findingId = target.dataset.findingId;
      state.findingDetail.focusOnLoad = true;
      setRoute(`#/runs/${state.route.runId}?finding=${encodeURIComponent(findingId)}`);
      return;
    }

    if (action === "refresh-runs") {
      loadRuns();
      return;
    }

    if (action === "refresh-run-detail") {
      loadRunDetail();
      return;
    }

    if (action === "filter-to-hvt") {
      state.runDetail.filters = {
        ...state.runDetail.filters,
        rule_id: target.dataset.ruleId ?? "",
        path_prefix: target.dataset.pathPrefix ?? ""
      };
      state.runDetail.draftFilters = { ...state.runDetail.filters };
      state.runDetail.findingsPage = 1;
      loadRunDetail();
      return;
    }

    if (action === "open-hvt-group") {
      state.runDetail.selectedHvtGroupId = target.dataset.groupId ?? null;
      render();
      return;
    }

    if (action === "stage-page-url") {
      state.runDetail.rescanForms.page.page_url = target.dataset.pageUrl;
      render();
    }

    if (action === "verify-page") {
      state.runDetail.rescanForms.page.page_url = target.dataset.pageUrl;
      state.runDetail.rescanForms.page.reason = "Verify a fix";
      const run = await launchRescan("page");
      if (run && state.findingDetail.item) {
        state.findingDetail.verifying = {
          findingId: state.findingDetail.item.finding.id, runId: run.id, statusBefore: state.findingDetail.item.finding.status
        };
        announce("Rescanning this page.");
        render();
      }
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.modal.kind) {
      closeModal();
      return;
    }

    if (event.key === "Tab" && state.modal.kind) {
      const focusable = focusableIn(document.querySelector("[data-modal-panel]"));
      if (focusable.length === 0) {
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!focusable.includes(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }

  });

  document.addEventListener("input", (event) => {
    const form = event.target.form;
    if (!form?.id) {
      return;
    }
    const warnings = () => form.id === "new-scan-form"
      ? `${siteCollision(state.modal.newScan)}|${siteWithSameHost(state.modal.newScan)}|${siteNameFromUrl(state.modal.newScan.base_url)}`
      : form.id === "status-update-form" ? renderIgnoreWarnings(state.findingDetail.form)
        : form.id === "group-status-form" ? renderIgnoreWarnings(state.runDetail.groupForm ?? {})
          : "";
    const before = warnings();
    updateFormState(form.id, readFormData(form));
    // Re-render only when the warnings or the name placeholder change.
    if (warnings() !== before) {
      render();
    }
  });

  document.addEventListener("change", (event) => {
    if (["status-update-form", "group-status-form"].includes(event.target.form?.id)
      && ["status", "ignore_kind"].includes(event.target.name)) {
      render();
    }
    if (event.target.dataset.action === "set-rescan") {
      saveRescanSchedule(event.target);
    }

  });

  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }

    event.preventDefault();
    if (form.id) {
      updateFormState(form.id, readFormData(form));
    }

    if (form.id === "runs-filter-form") {
      state.runs.filters = { ...state.runs.draftFilters };
      state.runs.page = 1;
      await loadRuns();
      return;
    }

    if (form.id === "run-findings-filter-form") {
      state.runDetail.filters = { ...state.runDetail.draftFilters };
      state.runDetail.findingsPage = 1;
      await loadRunDetail();
      return;
    }

    if (form.id === "hvt-groups-form") {
      await loadRunDetail();
      return;
    }

    if (form.id === "who-form") {
      const name = String(new FormData(form).get("name") ?? "");
      if (!isPersonName(name)) {
        state.modal.error = "Enter a first and last name, or an email.";
        render();
        document.querySelector("#who-name")?.focus();
        return;
      }
      saveYourName(name);
      const action = pendingNamedAction;
      closeModal();
      if (action) {
        await action();
      }
      return;
    }

    if (form.id === "status-update-form") {
      await withName(() => submitStatusUpdate());
      return;
    }

    if (form.classList.contains("review-form")) {
      await saveManualReview(form);
      return;
    }

    if (form.id === "group-status-form") {
      const values = { groupId: form.dataset.groupId, status: new FormData(form).get("status") };
      await withName(() => submitGroupStatus(values));
      return;
    }

    if (form.id === "path-rescan-form") {
      await launchRescan("path");
      return;
    }

    if (form.id === "page-rescan-form") {
      await launchRescan("page");
      return;
    }

    if (form.id === "new-scan-form") {
      await withName(() => submitNewScan());
    }

    if (form.id === "report-issue-form") {
      const data = new FormData(form);
      await withName(() => sendReportedIssue(data));
    }
  });
}

function startPolling() {
  if (pollHandle) {
    clearInterval(pollHandle);
  }

  pollHandle = window.setInterval(async () => {
    if (state.route.view === "runs") {
      const hasActiveRuns = state.runs.items.some((run) => run.state === "queued" || run.state === "running");
      if (hasActiveRuns) {
        await loadRuns({ background: true });
      }
    }

    if (state.route.view === "run-detail" && state.runDetail.run && (state.runDetail.run.state === "queued" || state.runDetail.run.state === "running")) {
      await loadRunDetail({ background: true });
    }

    if (state.activeRuns.length > 0) {
      await refreshActiveRuns();
    }
  }, 5000);
}

attachEvents();
render();
loadComplianceProfiles({ background: true });
onRouteChange();
startPolling();
