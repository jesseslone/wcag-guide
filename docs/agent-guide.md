# Using WCAG-Guide from an agent

WCAG-Guide scans a site with axe-core in a real Chromium, tracks each finding across scans, and records who changed what. The target standard is WCAG 2.1 AA, the ADA Title II rule. A person can watch every scan in the dashboard and help when a site blocks the scanner.

## The loop

1. **Name the site.** `upsert_scan_target` with `site_key`, `environment`, `branch` and `base_url`. One target per address: keep the public site (`environment: "production"`) apart from a local copy (`environment: "dev"`).
2. **Scan it.** `trigger_full_scan` with a `reason`. It returns at once; poll `get_scan_run_summary` every 30 to 60 seconds until `run.state` is `completed`, `failed` or `cancelled`.
3. **Check the scan is trustworthy** before reading findings. In `run.outcome`:
   - `pages_missing_styles`: pages scanned without some of their CSS. Contrast results there are wrong. Fix the address or the server and scan again, then delete the bad run (step 8).
   - `pages_failed`, `stop_reason`, `page_limit_reached`: parts of the site the scan did not cover.
   - `run.attention` set while running: the scan is paused on a block (CAPTCHA, 403). Give the person `run.live_browser_url` and wait; it resumes on its own.
4. **Read what it found.** `get_scan_run_summary` gives `top_rules`, `top_pages` and `fixed_rules` for that run only. `get_scan_run_hvt_groups` groups findings by shared selector or section: one group is usually one template to fix. `list_triage_queue` lists findings; `get_finding_detail` gives the selector, snippet, WCAG criteria and history for one.
5. **Fix the cause in the source.** Prefer the shared template, layout or stylesheet over page content. One template fix usually closes many findings.
6. **Rescan what you changed, then look.** `trigger_page_rescan` for one page, `trigger_path_rescan` for a section. Finish with a `trigger_full_scan`. Do not edit the site while a scan is running: pages scanned before and after the edit mix in one run.
   - `get_finding_evidence` returns the pictures the scans took of a finding, oldest first: the element as found, and either the element after your change or a note that it is no longer on the page. If you can see images, look at them before calling a fix done: a fix can pass axe and still break the layout, hide a control, or remove the element instead of repairing it. To review many without loading the images into your own context, run `wguide review --run <scan_run_id>` (the `wcag-guide-visual-review` skill in this repo): a tools-off reviewer compares each pair and prints one line per problem that is not plainly fixed.
   - `run.outcome.pages_lost_text` lists lines a page showed at the previous scan and no longer shows. Check each one: either content was meant to go, or a fix hid it. Say which in your report.
7. **Record decisions.** `update_finding_status` with `changed_by` (a person's name, or your agent name) and a `note`. Use `also_finding_ids` for findings with the same cause. Statuses: `in_progress`, `resolved` (the next scan confirms or reopens it), `ignored` (needs `false_positive: true` or `ignore_expires_at`, and a note of 15 characters or more saying why). You do not need to mark findings resolved: a scan that rechecks the page and does not find them resolves them.
8. **Throw away a bad run.** `delete_scan_run` with `deleted_by`. The next run is relabelled as if the bad run never happened. The latest full scan cannot be deleted; run a new one first.
9. **Work through the review items.** `list_review_items` groups them by `kind`:
   - `undecided`: rules axe could not settle. Check them yourself (see step 11) or hand them to a person, and record the answer with `record_manual_review`.
   - `advisory`: axe best-practice rules outside the profile, such as heading levels that skip, content outside landmarks, or a missing skip link. These are not WCAG failures on their own, but they usually point at one (1.3.1, 2.4.1). Fix them along with the findings.
   - `keyboard`: the scanner pressed Tab through each page. `keyboard-unreachable` is something that looks clickable but that Tab never reaches; `focus-not-visible` is a focused element that looks the same as when it is not focused. Both are strong hints, not certainties: open the page and check before you change it.
10. **Look for what the scan cannot see, and report it.** Axe reads the page as it loads. It does not open menus, submit forms or read PDFs. On each page template, check:
   - Tab through the whole page: every control is reached, in reading order, with visible focus, and nothing traps focus. Open each menu, dialog and search box with the keyboard, and close it with Escape; focus returns to where it was.
   - Heading levels outline the page, and a skip link jumps to the main content.
   - Controls that toggle something (theme, menu, accordion) are buttons, and say their state.
   - At 200% zoom and at 320 px wide nothing is cut off; animations stop when the user prefers reduced motion.
   - Linked Office files are tagged. Full scans check linked PDFs with veraPDF against PDF/UA-1: each failed rule is a finding on the PDF (rule ids start with `pdfua1-`), and each document in `list_review_items` has `machine_check` with what veraPDF found. Fix those findings in the source document and export it again; then run a full scan, because page rescans do not check PDFs. A PDF that passes still needs its reading order and alt text reviewed (step 11).
   Record each problem you find with `report_issue` (the page, the element, the WCAG criterion, what is wrong, and your name). It is listed under `reported_issues` in `list_review_items` until you mark it with `update_reported_issue`: `fixed` once you have checked the fix, or `not_an_issue` with a note.
11. **Make the manual checks, in small pieces.** Do not tab through a site press by press in your own context: it fills up before the first check is done.
   1. Run a scan with `scan_options: { "review_packets": true }`. It takes pictures on up to 3 pages, the first in each part of the site, and writes down what a simulated screen reader says on each. Leave it off for pages that show private information.
   2. If you have a shell on a machine with `pi` or `claude`, run `wguide review --manual --run <scan_run_id> --by "<person>"` until it says `0 left`. A separate reviewer looks at the pictures and you get one line per problem. Otherwise call `get_next_review_packet`, judge that one packet, call `record_packet_verdict`, and repeat until `packet` is null. Then stop. It hands out each packet at most twice, and `retry_unclear` gives each unclear one a single second look.
   3. Confirm each `problem` on the page itself, then record it with `report_issue`.

   These cover focus, width at 320 pixels, alt text, and reading the page as a screen reader does, on sample pages. They are not results for the site. For the rest, with a browser and eyes of your own, keep to these limits: 3 pages per check, 30 Tab presses per page, 2 tries at anything that fails. Write down each result before you start the next check. When you reach a limit, stop and say what you covered.
   - `keyboard`: open and close each menu, dialog and search box with the keys only. Focus goes in, Escape closes it, and focus returns to what opened it.
   - `headings`: does each heading and label say what follows it or what it controls?
   - `forms`: only on a local or test copy, never on a live site, where a submission is real. Submit each form empty and with wrong values. Each error is named in text by its field, with how to fix it.
   - `meaning`: look for states and instructions carried by color, position or sound alone.
   - `media`: transcribe up to 5 minutes of each recording with speech recognition and compare it with the captions, for words and timing. For audio description, look for information shown on screen that the audio never says. Recorded speech with no captions at all fails. An empty transcript can mean no speech or a broken service: try a recording you know has speech before you trust it.
   - `documents`: `list_review_items` lists them all with the pages that link to them, often not the pages you sampled. Render up to 5 pages of each PDF and compare the tagged reading order with what the page shows, and figure alt text with the figure.
     `pdfinfo -struct-text file.pdf` (from Poppler) prints a PDF's tags with their text, in the order a screen reader is given them. No tags printed means the PDF is untagged. Read that beside the rendered page: headings are tagged as headings, table cells are in the right row with their headers, and each figure has alt text. Check lists even when veraPDF passes the file: `ListNumbering` should match the labels on the page (`Decimal` for 1, 2, 3; `UpperAlpha` for A, B, C; `Disc` or similar for bullets; no `ListNumbering` line means it is not set), and a nested list belongs inside its parent item, not after it. For a long PDF, save the output to a file and read it in parts.
   - Zoom: at 200%, nothing is cut off or overlapping.
   - Screen reader: the `screen-reader` packet is a simulation of the page as it loads. It does not open menus or dialogs, and VoiceOver and NVDA can say things differently. After you open a menu or dialog, read its accessibility tree with your browser tool and check that the change is there and named. Do not start a real screen reader unless the person asks: it takes over their machine.

   Use `record_manual_review` only when you covered the whole check for the site, not a sample. Pass `model`, `recorded_by` with the person you are working for, and a `note` with the pages and what you did. It is recorded as an agent's unless you pass on a check a person made, with `checked_by: "person"`. You cannot replace a result a person recorded. Leave a check open when you could not do it properly, and say why.
12. **Report.** `get_compliance_report` gives the deadline, counts and a link to a printable report. `dashboard_url` in most results links the person to the same view.

## Local dev servers

Scan a server on the person's machine by the address they use in their own browser, for example `http://localhost:1313` for `hugo server` or `http://localhost:5173` for Vite. The scanner forwards that port into its container, so links the server writes as `localhost` resolve. Do not use `host.docker.internal` as the base URL: the page loads, but its CSS and images point at `localhost` and fail, which shows up in `pages_missing_styles`.

## Being polite to live sites

Scans of public sites obey robots.txt and back off when the site throttles. Keep full scans of a public site to a baseline and a final check; iterate on a local copy. Set `scan_options.max_pages` to what you need.

## Errors

A tool error says what was wrong in plain words. `not_found` usually means the site_key, environment and branch do not match a target; `list_scan_targets` shows them.

`same_site` means another site already scans that address. Scan that site (the error names it) so its history carries on; pass `new_target: true` only to start a separate history on purpose.

## Without MCP: the HTTP API

The dashboard's API takes the same fields. The main routes:

- `POST /scan-runs` starts a full scan: `{ "scan_target": { "site_key", "environment", "branch", "base_url" }, "scan_options": { "max_pages": 30 } }`. The four site fields may also be sent at the top level. `POST /scan-runs/rescan-page` takes `page_url` or `page_urls`; `POST /scan-runs/rescan-path` takes `path_prefix`.
- `GET /scan-runs?site_key=…&environment=…&branch=…` lists runs with their `state`; `GET /scan-runs/<id>/findings` lists findings.
- `GET /scan-runs/<id>/review-items` is `list_review_items`. Each group's `elements` lists every element kept (up to 20 per rule per page); `examples` is the first 5.
- `GET /findings/<id>/evidence` and `GET /scan-runs/<id>/evidence` give the pictures; images are at `/evidence/<id>.jpg`.
- `POST /scan-runs/<id>/review-packets/next` is `get_next_review_packet`, with pictures at the `image_urls`; `PUT /review-packets/<id>/verdict` is `record_packet_verdict`.
- `PUT /scan-targets/manual-reviews` is `record_manual_review`. Here `checked_by` is required: `agent` or `person`.
- `POST /scan-targets/reported-issues` is `report_issue`; `PUT /reported-issues/<id>` with `{ "status", "note", "updated_by" }` is `update_reported_issue`.
