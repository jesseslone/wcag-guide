# Known Limitations

Current limitations of the WCAG-Guide scanner and dashboard.

## Scanner / runtime
- The default scanner adapter is `playwright-axe` (Chromium + axe-core). A lightweight `demo` adapter is available for development without browser dependencies (`SCANNER_ADAPTER=demo`).
- Authenticated or session-dependent sites are not supported.

## Accessibility findings
- Automated scans surface likely issues, not a complete accessibility judgment.
- False positives and false negatives are possible, especially on dynamic or highly scripted pages.
- Evidence is a selector, a snippet, the page URL and, where the element can be found, a small picture before and after a fix. There is no full DOM snapshot.
- Pictures for the manual checks cover up to 3 pages, 28 Tab presses and 12 images a page, and the first 3,300 pixels at 320 wide. What an agent sees in them is a sample, can be wrong, and needs confirming on the page. The pictures show whatever the page shows, and a reviewer such as pi or claude sends them to its model provider.
- The screen reader check is a simulation (Guidepup's virtual screen reader), of up to about 9,000 characters a page, as the page loads. It does not read inside web components or frames, or text added by CSS, and does not open menus. VoiceOver, NVDA and JAWS can say things differently.
- Dark mode is checked only on sites that follow the device's colour setting. A site that changes only through its own toggle button is checked in light mode.
- Headless scans run only against local addresses. Public sites are scanned in the attended, headed browser.

- Linked PDFs are checked against PDF/UA-1 by veraPDF in full scans only, up to 50 per run and 25 MB each by default. veraPDF cannot judge reading order, whether alt text describes an image, or whether a heading is really a heading. A person still checks every PDF.
- PDFs are downloaded with a plain HTTP request, not the scan's browser session, so a PDF behind a sign-in is not checked.
- Some PDF/UA-1 rules have no WCAG criterion (such as the PDF/UA metadata marker). Those findings carry no criterion.
- Office files (Word, Excel, PowerPoint and others) are listed for a person and not machine-checked.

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
