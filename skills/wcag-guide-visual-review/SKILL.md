---
name: wcag-guide-visual-review
description: Check accessibility fixes by eye after a WCAG-Guide rescan, a few at a time, without loading screenshots into your own context. Use after a rescan reports problems as fixed, before telling a person the work is done, or when a fix changed templates, CSS or layout.
---

# Visual review of fixes

A scan that no longer finds a problem only proves axe is satisfied. The fix can still have shrunk a control, hidden text or broken the layout. WCAG-Guide photographs each problem when it is found and photographs the same place on the next scan. This skill has another model compare each pair and hands you one line per problem.

The pictures go to a separate reviewer process with no tools; you get the verdicts. Do not open the images yourself unless a verdict needs a closer look.

## Run it

After a rescan finishes (`get_scan_run_summary` says `completed`):

```
npx wguide review --run <scan_run_id> --batch 5
```

From a clone of wcag-guide, use `node <wcag-guide>/bin/wguide.js review ...` instead.

- It reviews up to `--batch` problems, prints a summary, and exits. Run it again for the next batch; it skips what is already reviewed.
- Each verdict is written to `.wcag-guide/review/<run>/verdicts.jsonl` as soon as it is made, so a crash or a stop loses nothing.
- `--reviewer pi` (default) runs `pi -p --no-tools`. `--reviewer claude` runs `claude -p` with only the Read tool. Any other value is a command that takes the image paths and then the prompt as its last arguments. `--model` picks the reviewer's model; it must accept images.
- The app address defaults to `http://127.0.0.1:8080`; set `--api` or `WCAG_GUIDE_URL` otherwise.

The reviewer has no tools that change anything, so a tool-call gate such as pi-guru has nothing to hold. Leave the gate on.

## Read the result

```
Reviewed 5 now; 3 fixed, 1 broken, 1 unclear; 4 left.
broken: aria-prohibited-attr on http://localhost:1313/ (header button): The icon is smaller than before. [/…/images/<id>.jpg]
```

- **fixed**: nothing to do.
- **broken**: fix it in the source, rescan that page, and review the new run.
- **unclear**: open the two image paths on that line yourself, or ask the person to look. Do not count it as fixed.

Lines only appear for `broken` and `unclear`, so the output stays short however many problems there were.

## When to stop

Keep running batches until it says `0 left`. Report the totals, and every `broken` or `unclear` you did not resolve, in your hand-off to the person. A problem the reviewer could not see, because it has no picture from before, is not reviewed; say so rather than skipping it silently.

## The manual checks

The same command looks at the pictures a scan took for the manual checks, and at what a simulated screen reader says on each page. The scan needs `scan_options.review_packets` set to true.

```
npx wguide review --manual --run <scan_run_id> --by "<person you work for>"
```

Run it until it says `0 left`. Confirm each `problem` on the page, then record it with `report_issue`. It covers sample pages, so do not record a pass for the site from it. Use `--retry-unclear` once if some were unclear. Without `pi` or `claude` on the machine, use the MCP tools `get_next_review_packet` and `record_packet_verdict`.

## Also check

`get_scan_run_summary` → `run.outcome.pages_lost_text` lists lines a page no longer shows. The reviewer only sees the flagged elements, so text lost elsewhere on a page shows up there, not here.
