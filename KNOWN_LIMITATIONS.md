# Known Limitations

Current limitations of the WCAG-Guide scanner and dashboard.

## Scanner / runtime
- The default scanner adapter is `playwright-axe` (Chromium + axe-core). A lightweight `demo` adapter is available for development without browser dependencies (`SCANNER_ADAPTER=demo`).
- Authenticated or session-dependent sites are not supported.

## Accessibility findings
- Automated scans surface likely issues, not a complete accessibility judgment.
- False positives and false negatives are possible, especially on dynamic or highly scripted pages.
- Evidence is a selector, a snippet, the page URL and, where the element can be found, a small picture before and after a fix. There is no full DOM snapshot.
- Dark mode is checked only on sites that follow the device's colour setting. A site that changes only through its own toggle button is checked in light mode.
- Headless scans run only against local addresses. Public sites are scanned in the attended, headed browser.

## Dashboard
- The dashboard is optimized for remediation workflow, not analytics or executive reporting.
- The compliance report (HTML, printable, and CSV) covers one site's latest run. There is no cross-site or trend reporting.
- The dashboard does not include authentication, RBAC, or multi-user assignment workflow.
- The local entrance (`127.0.0.1:8080`) has no login. The shared entrance (`up.sh --share`) admits anyone holding a current invite link or PIN, and every person who joins has full control, including the live browser and any site session it is signed into. There are no individual accounts. Status changes, ignores and deletions record the name the person typed, which is not verified.
- Invites and sessions are held in memory, so restarting the app invalidates them.
- Behind Docker's port publishing, every remote client can appear to come from one address, so a wrong-PIN lockout can briefly block everyone joining by PIN. Invite links are unaffected.

## MCP / agent integration
- MCP transport is `stdio` only (no HTTP/SSE yet).
- MCP is summary-first by design and will not return unbounded full-history dumps.
- MCP uses the existing workflow rules; it is not a privileged bypass layer.

## Deployment / operations
- The current setup is intended for local and development usage.
- Production deployment, secret handling, monitoring, and operational runbooks are not included.

## Planned for future releases
- SSO / RBAC
- Jira / GitHub issue synchronization
- Complex waiver workflows
- Cross-branch merge analytics
