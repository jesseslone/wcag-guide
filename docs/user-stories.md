# User stories

Stories for testing wcag-guide end to end. Each names who, what they want, and what "done" looks like.

## Site owner (non-technical)

1. **First scan.** I add my site and start a scan. I can watch the browser while it works, and if a CAPTCHA appears I can solve it in the live view. Done: the run finishes and I see how many problems there are and how far I am from the April 26, 2027 deadline.
2. **Invite a colleague to watch.** I send a link or PIN over Teams. They open it on their machine, give their name, and see the live scan. Done: they never need an account, and their name is on anything they change.
3. **What do I fix first?** I open the results and see problems grouped by cause, worst first, with plain-language help. Done: I can tell which template or stylesheet fix clears the most problems.
4. **Was it really fixed?** After a fix and a rescan, I see a before and after picture of each problem. Done: I can tell at a glance if the fix broke the layout or removed the element, and I'm warned if text disappeared from a page.
5. **Things a person must check.** I see what the scanner could not decide, the best-practice hints, the keyboard check results, and the issues an agent reported. Done: I understand which of these are failures and which are hints, and I can record what I checked.
6. **Report for my manager.** I print a compliance report. Done: it says what was checked, what remains, and who decided what.

## Developer or agent fixing a site

7. **Scan my dev server.** I point it at `http://localhost:1313`. Done: pages load with their CSS and the results match what I see in my browser.
8. **Fix, rescan, confirm.** I fix a cause, rescan that page or path, and the findings resolve. Done: the scan confirms it without me marking anything.
9. **Report what axe missed.** I find a keyboard trap by hand. I report it with the page, element, criterion and my name. Done: it shows up for the site owner and stays open until I mark it fixed.
10. **Check many fixes without flooding my context.** I run `wguide review --run <id>`. Done: one line per problem that is not plainly fixed; I can stop and resume.
11. **Throw away a bad run.** I delete a scan I ran mid-edit. Done: the history reads as if it never happened.

## Accessibility of the tool itself

12. **Keyboard and screen reader.** I use the dashboard with only the keyboard and with VoiceOver. Done: every control is reachable, labelled and announces its state; focus is visible.
