# Changelog

## 0.5.0 — 2026-12-24

### Added
- A screen reader check in the pictures for the manual checks. On each sample page the scan writes down what a simulated screen reader says, in order, beside pictures of the page. An agent judges it through `get_next_review_packet` like the others, and the dashboard shows the transcript. It uses Guidepup's virtual screen reader inside the page: no sound, and nothing runs on your machine.
- The agent guide says how to read a PDF's tags as text, and which list faults a veraPDF pass can hide.

### Fixed
- The MCP scan tools take `review_packets`, `dark_mode` and `check_pdfs`. They were documented but refused, so an agent could not start a scan with pictures for the manual checks itself.
- MCP results match their published schemas. Several tools returned fields the schemas did not list (`dashboard_url`, `rescan_every_days`, `wcag`), so an MCP client that checks results refused them.
- `trigger_full_scan` over MCP refuses an address another site already scans, as the dashboard does, and takes `new_target: true` to scan it anyway. Before, it started a second history without saying so, and refused `new_target`.
- `scripts/smoke/full-lifecycle.sh` sends the name a status change requires. It failed at its last step without one.

## 0.4.0 — 2026-12-22

### Fixed
- Eleven MCP calls always failed with "is not a function" against a running app: the compliance report, review items, recording a manual review, reporting and updating issues, pictures of a finding, the rescan schedule, and cancelling and deleting a run. They work now, and the MCP tests go through the app's real HTTP API.

### Breaking
- `PUT /scan-targets/manual-reviews` requires `checked_by`, `person` or `agent`, with a result. The MCP tool fills in `agent`.

### Added
- Pictures for the manual checks. With "Take pictures for the manual checks" ticked, or `scan_options.review_packets: true`, a scan photographs up to 3 pages, the first in each part of the site: focus on each Tab press, the page 320 pixels wide, and images beside their alt text. It presses Tab, never Enter, and blocks any request that would send something. The pictures are saved with the scan and go to the model your agent uses, so it is off by default.
- An agent judges those pictures in small pieces instead of driving a browser itself. `get_next_review_packet` hands out one question with its pictures, `record_packet_verdict` takes the answer, and each piece is given at most twice, so the work always ends and another agent can carry on. `wguide review --manual` does the same with a separate reviewer and prints one line per problem. A piece judged unclear can be tried once more.
- The report and the dashboard show what the agent saw as a look at sample pages, never as a result for the site.
- Each manual review records who made it: `checked_by` is `person` or `agent`, and an agent gives its `model`. The report and the dashboard say which, and the report counts agent results no person has confirmed.
- A review recorded as an agent's cannot replace or clear one recorded as a person's.
- On the run page, "Report this problem" fills in the report form from what an agent saw, and "Confirm as me" puts an agent's result under your name once you have checked it.
- The report's summary says how many manual checks an agent recorded, marks each "agent, not confirmed", and points out a pass that the pictures contradict.
- The agent guide has a method and a fixed limit for each manual check.

### Changed
- "Needs a person" is now "Needs review", and "Checks by a person" is now "Manual checks".
- `wguide review --reviewer claude` works without `--model`, and may read only the folder its pictures are in. A reviewer that hangs is stopped after 4 minutes.
- Database migrations 0027 and 0028. Existing reviews count as a person's. The app applies them at startup.

## 0.3.1 — 2026-12-22

### Added
- A "Skip PDF checks" box on the new-scan form, and `scan_options.check_pdfs: false` over the API and MCP. The PDFs stay on the list as not checked, with that reason.

### Fixed
- `./scripts/dev/up.sh` waited on port 8080 and printed the default addresses even when `APP_PORT` or `DEMO_SITE_PORT` set others. It now uses the ports it was started with.
- Containers no longer have fixed names, so a second copy can run on the same machine. Docker Compose names them by folder, for example `wcag-guide-app-1`.

## 0.3.0 — 2026-12-21

### Added
- Broken links: links on the site to pages that answer 404 or 410, with the pages that carry each link. Shown on the run, in the compliance report, and as `outcome.broken_links` over MCP.
- An "All sites" total under the Sites table.
- A progress chart: problems found by each full scan, with the pace needed to reach zero by the deadline. On the run page and in the compliance report, with a table view.
- PDF checks. A full scan downloads each linked PDF through the per-host pacing, and a veraPDF service checks it against PDF/UA-1. Each failed rule is one finding on the PDF, mapped to WCAG where one fits (tags 1.3.1, title 2.4.2, language 3.1.1, figure alt text 1.1.1). The findings go through the usual triage, status and report.
- Each linked document has `machine_check`: passed, failed with a rule count, or not checked with the reason. The dashboard, the compliance report and `list_review_items` show it. A person still checks every document.
- A `verapdf` service in Docker Compose (`verapdf/rest:v1.30.4`, amd64 and arm64). Settings: `VERAPDF_URL`, `PDF_CHECK_MAX_FILES` (50), `PDF_CHECK_MAX_MB` (25).
- The demo site serves an untagged PDF that fails and a tagged PDF that passes.

### Changed
- Database migration 0025 adds `machine_check` to `scan_run_documents`. The app applies it at startup.
- If veraPDF is not running, scans still finish. The PDFs stay on the manual list with a note.

## 0.2.0 — 2026-12-20

### Breaking
- Status changes, ignores, manual reviews and run deletions need a person's name (`changed_by`, `recorded_by`, `deleted_by`).
- An ignore needs a reason of at least 15 characters.
- A full scan of an address another target already uses answers 409 `same_site` unless the request sets `new_target: true`.
- Headless scans refuse public sites. Scan those in the attended (headed) browser.
- Database migrations 0012 to 0024. The app applies them itself at startup. If one fails, the app answers 503 `database_not_migrated` naming what to run, and the worker waits.

### Added
- Attended scans, now the default: a headed browser on a virtual display, watched and driven from the dashboard over noVNC.
- Sharing: an invite link or PIN for colleagues on the network (`up.sh --share`, port 8443).
- Local dev servers on the host scan as they look in your browser.
- Before and after pictures of each finding, with a marked outline, and a warning when a page stops showing text it used to show.
- `wguide review` and the `wcag-guide-visual-review` skill: a reviewer with no tools checks fixes by eye, a few at a time.
- Review items beyond failures: elements axe could not decide, best-practice advisories, and a keyboard check for unreachable controls and invisible focus.
- Dark-mode checking on sites that follow the device's colour setting (`scan_options.dark_mode` to force it on or off).
- Reported issues: people and agents can record problems the scan missed (`report_issue`, `update_reported_issue`).
- Compliance report in HTML and CSV: Prepared by, report ID, who marked what fixed, pages checked, manual checks still owed, and the pace toward the April 26, 2027 Title II deadline.
- MCP: a usage guide agents read first, `delete_scan_run`, `also_finding_ids` for one status on findings with the same cause. 22 tools in all.
- Polite crawling: backoff on 429 and 503, and a stop when a site keeps refusing.
- Full scans start from the site's sitemaps as well as its home page: those robots.txt names, or /sitemap.xml.

### Changed
- The Title II profile targets WCAG 2.1 AA with the April 26, 2027 deadline.
- Plainer wording across the dashboard; phone layout; keyboard shortcuts; focus returns after dialogs.

## 0.1.0 — 2026-03-15

Initial public release.

### Added
- WCAG 2.1 AA compliance scanning powered by axe-core
- Self-hosted web dashboard for scan results, remediation tracking, and triage
- Compliance profiles (Title II 2026 default)
- High-value target (HVT) grouping for prioritized remediation
- Finding status workflow: open, in_progress, resolved, ignored (with expiration)
- Full-site, path-prefix, and single-page rescan modes
- MCP server for AI agent integration (`wguide mcp` / `npx wcag-guide mcp`)
- MCP tools: target management, scan triggers, finding lookup, status updates
- MCP resources: target summaries, scan run summaries, finding detail, triage queues
- Docker Compose local stack with PostgreSQL, app server, and worker
- Demo site for testing and development
