# WCAG-Guide

[![CI](https://github.com/jesseslone/wcag-guide/actions/workflows/ci.yml/badge.svg)](https://github.com/jesseslone/wcag-guide/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

WCAG-Guide is an open-source WCAG 2.1 scanner and remediation tracker you can drive from a web dashboard, where a person reviews findings and sets their status, or from an AI coding agent over an MCP server that scans sites, triages findings, and triggers rescans against the same data.

It's self-hosted with no per-seat pricing, built for teams working toward ADA Title II compliance, but it will scan any site you point it at.

> **[Documentation site](https://jesseslone.github.io/wcag-guide/)**: quickstart, architecture, MCP integration, and roadmap.

![Dashboard, light theme](site/screenshots/runs-list-light.png)

<details>
<summary>Dark and code themes</summary>

![Dashboard, dark theme](site/screenshots/runs-list-dark.png)
![Dashboard, code theme](site/screenshots/runs-list-code.png)

</details>

## Features

- **Automated WCAG scanning**: Browser-based accessibility scans powered by axe-core and Playwright, with configurable compliance profiles.
- **Remediation dashboard**: Web UI for reviewing findings, updating statuses, and tracking remediation progress across scan runs. Page URLs link directly to the affected page; selectors and code snippets copy to clipboard on click for quick pasting into your editor's find feature.
- **MCP server for AI agents**: Expose scanning, triage, and remediation tools to LLM-based agents via the Model Context Protocol (stdio transport).
- **Compliance profiles**: Built-in profiles for WCAG 2.1 Level A and AA, plus a selective AAA set.
- **High-Value Target (HVT) grouping**: Groups findings by rule, page, or path so the fixes that clear the most findings come first.
- **Targeted rescans**: Re-scan a single page, a URL path prefix, or the full site without re-running the entire crawl.
- **Diff-aware triage**: Track new, fixed, and recurring findings across successive scan runs.
- **Attended scans**: The default scan runs in a real, visible browser that you or a colleague can watch and take over (sign-ins, CAPTCHAs) from the dashboard.
- **Before and after pictures**: Each finding gets a small marked picture, and a second one once a rescan says it is fixed, with a warning when a fix made text disappear.
- **What axe misses**: Undecided results, best-practice advisories, a keyboard check (unreachable controls, invisible focus), dark mode on sites that have one, and a place for people and agents to report problems the scan missed.
- **Broken links and progress**: Links to pages that no longer exist, with where they are linked, and a chart of problems per scan against the pace the deadline needs.
- **PDF checks**: A full scan checks linked PDFs against PDF/UA-1 with [veraPDF](https://verapdf.org/). Each failed rule becomes a finding on the PDF, mapped to a WCAG criterion where one fits, and is triaged like any other finding. A person still checks reading order and alt text quality.
- **Compliance report**: A printable report and CSV with who changed what, against the ADA Title II deadline of April 26, 2027 (WCAG 2.1 AA).

## Quick Start

Prerequisites: Docker and Docker Compose.

1. Start the full stack:

```sh
./scripts/dev/up.sh
```

2. Open the dashboard at `http://127.0.0.1:8080/dashboard`.

3. A bundled demo site is available at `http://127.0.0.1:8081` for testing scans locally.

4. Launch a scan against the demo site:

```sh
curl -fsS -X POST http://127.0.0.1:8080/scan-runs \
  -H "content-type: application/json" \
  -d '{"scan_target":{"site_key":"demo-site","environment":"local","branch":"main","base_url":"http://demo-site:8081"}}'
```

5. Stop the stack (scan data persists):

```sh
./scripts/dev/down.sh          # keeps database volume
./scripts/dev/down.sh --purge  # removes everything including scan data
```

## Upgrading

```sh
git pull
./scripts/dev/up.sh
```

The app updates its database by itself when it starts, however you start it, and keeps your scan data. If an update fails, the dashboard and API say which migration and to run `./scripts/db/migrate.sh`, and the worker waits instead of scanning. Read the Breaking section of [CHANGELOG.md](CHANGELOG.md) before upgrading.

## Attended Scans and the Live Browser

The worker scans in one headed Chromium session on a virtual display inside its container. Each page is loaded once; the same load feeds the crawler and the axe-core scan. Active runs in the dashboard link to **Live browser**, a noVNC view of that browser served by the app at `/live/vnc.html`, so it works wherever the stack runs.

To scan a site running on your own machine, such as `hugo server` or `npm run dev`, enter its address as you would in your browser, for example `http://localhost:1313`. The worker forwards that port from its container to your machine, so the pages, their CSS and the live browser look as they do for you.

If a site answers 403, 429 or 503, or shows a challenge page, the scan pauses, the run shows why, and you clear it in the live browser. The scan resumes on its own, or gives up on that page after 10 minutes.

Crawling is paced per host. These settings pass through `docker-compose.yml`:

| Variable | Default | Effect |
|----------|---------|--------|
| `WORKER_MIN_REQUEST_INTERVAL_MS` | `1000` | Minimum gap between requests to one host |
| `WORKER_MAX_BACKOFF_MS` | `120000` | Longest backoff after a throttle response |
| `WORKER_MAX_CONSECUTIVE_THROTTLES` | `4` | Throttles in a row before the crawl stops and keeps partial results |
| `WORKER_RESPECT_ROBOTS` | `true` | Skip paths `robots.txt` disallows and honor `Crawl-delay` |
| `WORKER_MODE` | `attended` | `headless` runs without a display or live view (CI, smoke tests) |
| `VERAPDF_URL` | `http://verapdf:8080` | The veraPDF service that checks linked PDFs. Set it empty to turn PDF checks off everywhere; to skip them on one scan, tick Skip PDF checks |
| `PDF_CHECK_MAX_FILES` | `50` | Most PDFs one full scan checks. The rest stay on the manual list |
| `PDF_CHECK_MAX_MB` | `25` | Largest PDF the worker downloads to check |

`./scripts/dev/up.sh --headless` starts the stack with a headless worker.

### Pictures for the manual checks

Automated rules cannot tell whether focus is easy to see or whether alt text fits its picture. Tick **Take pictures for the manual checks** on a new scan and it photographs up to 3 pages: focus on each Tab press, the page 320 pixels wide, and images beside their alt text. It also writes down what a screen reader would say on each page, using [Guidepup's virtual screen reader](https://github.com/guidepup/virtual-screen-reader). Nothing plays aloud and no screen reader runs on your machine. It is a simulation, so VoiceOver and NVDA can differ. The scan presses Tab but submits nothing.

An agent that can see then judges them one small piece at a time, through the MCP tool `get_next_review_packet` or with:

```sh
npx wguide review --manual --run <scan_run_id> --by "Your Name"
```

The report shows what the agent saw as a look at sample pages, not as a result for the site. The pictures go to whichever model your reviewer uses, so leave this off for pages that show private information.

### Linked PDFs

A full scan lists the PDFs and Office files its pages link to. It downloads each PDF through the same per-host pacing as pages, and the veraPDF service checks it against PDF/UA-1. veraPDF reports every failing object; the worker keeps one finding per failed rule, on the PDF, so a long PDF does not produce thousands. Rules map to WCAG where one fits: missing tags to 1.3.1, a missing title to 2.4.2, a missing language to 3.1.1, figures without alt text to 1.1.1.

Each document in the run shows what veraPDF found: passes, a count of failing rules, or not checked with the reason (veraPDF down, over the limit, too large, blocked by `robots.txt`). A PDF that passes is machine-checked, not done: veraPDF cannot judge reading order or whether alt text is any good, so a person still records a result for each document. Office files are not machine-checked. Page and path rescans do not check PDFs.

## Sharing a Scan With Colleagues

Published ports bind to `127.0.0.1` by default, so only this machine can reach the dashboard and live browser. To let colleagues watch and help over the network:

```sh
./scripts/dev/up.sh --share
```

This opens a second entrance, `https://<this machine>:8443`, that requires an invite. Click **Invite** in the dashboard to get a link and a 6-digit PIN to send by Teams or email. Anyone who joins is an operator: they can start scans, change findings, and control the live browser. Invites expire after 24 hours, sessions after 12 hours, and five wrong PINs lock that client out for 15 minutes. `http://127.0.0.1:8080` on this machine still needs no login, and the MCP server keeps using it.

The shared entrance uses a self-signed certificate by default, so browsers warn once. To use a certificate from your organization, set `SHARE_CERT` and `SHARE_KEY` to its paths inside the app container (for example under `/workspace/certs/`). Invite links use `https://<hostname>:8443`; set `SHARE_URL` if colleagues reach this machine by another name. Your firewall must allow inbound connections on port 8443.

Set `APP_PORT`, `SHARE_PORT`, `DB_PORT` or `DEMO_SITE_PORT` to move a port.

Reports and the deadline countdown use `REPORT_TIMEZONE` (default `UTC` in Docker). Set it to your own zone, such as `America/Chicago`, so a report written late in the day is not dated tomorrow.

## MCP Integration

WCAG-Guide includes an MCP server that exposes accessibility scanning and remediation tools to AI agents. An agent can use it to scan sites, triage findings, update statuses, and trigger rescans.

> **Prerequisite:** The local Docker Compose stack must be running (`./scripts/dev/up.sh`).

**Start the MCP server:**

```sh
# From the repo root (no global install required)
node bin/wguide.js mcp

# Or, after `npm link` from the repo root
wguide mcp

# Or, once published to npm
npx wcag-guide mcp
```

**Or run it inside the app container**, with nothing installed but Docker. Start the stack first (`./scripts/dev/up.sh`), since the server cannot start its own container. In your MCP client's config:

```json
"wcag-guide": {
  "command": "docker",
  "args": ["compose", "-f", "/absolute/path/to/wcag-guide/docker-compose.yml",
           "exec", "-T", "app", "node", "bin/wguide.js", "mcp", "--no-bootstrap"]
}
```

The MCP server targets the local API at `http://127.0.0.1:8080` by default. It can auto-bootstrap the Docker Compose stack if it is not already running (use `--no-bootstrap` to disable this).

Agents should call `get_usage_guide` first. It returns [docs/agent-guide.md](docs/agent-guide.md), the scan, fix and rescan loop with the tool for each step. The server's startup instructions say so, and the same text is the `wcag-guide://guide` resource.

**Available MCP tools:**

| Tool | Description |
|------|-------------|
| `get_usage_guide` | How to use these tools, step by step. Read it first |
| `list_compliance_profiles` | List supported WCAG compliance profiles |
| `list_scan_targets` | List registered scan targets |
| `upsert_scan_target` | Register or update a scan target |
| `get_target_overview` | Remediation summary for a target |
| `list_triage_queue` | Paginated finding queue with filters |
| `get_scan_run_summary` | Summary of a scan run |
| `get_scan_run_hvt_groups` | High-value target grouping for a run |
| `get_finding_detail` | Evidence and status history for a finding |
| `get_finding_evidence` | Pictures of a finding's problem across scans, as image content, for checking a fix by eye |
| `get_next_review_packet` | The next small piece of the manual checks to judge: one question, its facts and up to 4 pictures. Ends by itself |
| `record_packet_verdict` | What you saw in that piece: `problem`, `no_problem_seen` or `unclear`, with a reason |
| `update_finding_status` | Update a finding's remediation status. Every change needs `changed_by`, the name of who decided. `also_finding_ids` applies it to findings with the same cause |
| `trigger_page_rescan` | Re-scan a single page |
| `trigger_path_rescan` | Re-scan all pages under a path prefix |
| `trigger_full_scan` | Launch a full-site scan |
| `cancel_scan_run` | Cancel a queued or running scan |
| `delete_scan_run` | Delete a finished run whose results are wrong, with `deleted_by`. The next run is relabelled without it |
| `get_compliance_report` | Summarise a site against ADA Title II, with a link to the printable report |
| `list_review_items` | What axe could not decide on a run, and the checks automated rules cannot make |
| `set_rescan_schedule` | Rescan a site every N days, or stop |
| `record_manual_review` | Record the result of a manual check, a document or an undecided rule, with `recorded_by`. Recorded as an agent's review (with `model`) unless `checked_by` is `person`; the report shows which. An undecided result covers the elements listed then |
| `report_issue` | Record a problem the scan missed, found by a person or agent, with `reported_by` |
| `update_reported_issue` | Mark a reported problem fixed or not an issue, with `updated_by` |

**Configure in your MCP client:**

```json
{
  "mcpServers": {
    "wcag-guide": {
      "command": "node",
      "args": ["/absolute/path/to/wcag-guide/bin/wguide.js", "mcp"]
    }
  }
}
```

See `docs/local/mcp-bootstrap.md` for bootstrap configuration details.

## Architecture

The local stack runs five Docker Compose services:

| Service | Role |
|---------|------|
| **db** | PostgreSQL 16: stores targets, scan runs, findings, and remediation history |
| **app** | Node.js API server (port 8080): REST API and dashboard UI |
| **worker** | Queue-polling worker: picks up scan jobs, runs axe-core in a headed Chromium on a virtual display, serves its live view over noVNC |
| **verapdf** | The veraPDF REST service (`verapdf/rest`, amd64 and arm64). The worker sends it linked PDFs to check against PDF/UA-1. No published port |
| **demo-site** | Bundled sample site (port 8081) for local testing |

The MCP server (`wguide mcp`) runs as a separate stdio process on the host and communicates with the app server over HTTP.

## Verification

```sh
# Unit and integration tests
npm test

# End-to-end dashboard test
npm run test:e2e

# Full lifecycle smoke test (headless worker: ./scripts/dev/up.sh --headless)
./scripts/smoke/full-lifecycle.sh

# Live browser smoke test (attended worker, the default)
./scripts/smoke/live-browser.sh

# Dashboard live-browser e2e (no stack needed)
node --test scripts/e2e/live-browser.e2e.mjs
```

## Known Limitations

See [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) for the current list, including:

- Authenticated/session-dependent sites are not yet supported.
- Dashboard does not include authentication or multi-user workflows.
- MCP transport is stdio only (no HTTP/SSE yet).
- Dark mode is checked only on sites that follow the device's colour setting.

## Troubleshooting

See [docs/local/troubleshooting.md](docs/local/troubleshooting.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
