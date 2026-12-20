// Why a page or a scan failed, in words that say what to do. Shared by the
// dashboard (served as /plain-failure.js) and the compliance report.
export function plainFailure(reason) {
  const text = String(reason ?? "");
  const status = text.match(/\b(401|403|404|410|429|5\d\d)\b/)?.[1];
  if (status === "404" || status === "410") {
    return `Not found (HTTP ${status}): a link on the site points to a page that does not exist. Fix or remove the link.`;
  }
  if (status === "401" || status === "403") {
    return `The site refused the scanner (HTTP ${status}). Ask the site's web host to allow this machine, or ask whoever runs WCAG-Guide about an attended scan, where a person clears the check in the live browser.`;
  }
  if (status === "429") {
    return "The site asked the scanner to slow down (HTTP 429). Try again later, or lower the concurrency under Advanced.";
  }
  if (status) {
    return `The site had a server error (HTTP ${status}). Try again later.`;
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|ERR_NAME_NOT_RESOLVED/i.test(text)) {
    return "The address could not be found. Check the site's address for typos.";
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(text)) {
    return "The site did not answer in time. Try again later.";
  }
  if (/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(text)) {
    return "Nothing answered at that address. Check that the site is up.";
  }
  return "";
}
