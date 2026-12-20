// What changed between a target's previous findings and this run.
//   previous: [{ fingerprint, url }] where each earlier finding was last seen
//   current: fingerprints detected in this run
//   pagesChecked: URLs this run actually loaded and scanned
// A finding counts as resolved only when this run checked every page it was
// on and did not find it there. A page the run never reached proves nothing,
// and a failed run resolves nothing.
export function diffRun({ previous, current, pagesChecked, runFailed }) {
  const currentSet = new Set(current);
  const pagesByFingerprint = new Map();
  for (const { fingerprint, url } of previous) {
    if (!pagesByFingerprint.has(fingerprint)) pagesByFingerprint.set(fingerprint, new Set());
    pagesByFingerprint.get(fingerprint).add(url);
  }

  const persistent = [];
  const added = [];
  for (const fingerprint of currentSet) {
    (pagesByFingerprint.has(fingerprint) ? persistent : added).push(fingerprint);
  }

  const resolved = [];
  if (!runFailed) {
    for (const [fingerprint, urls] of pagesByFingerprint) {
      if (!currentSet.has(fingerprint) && [...urls].every((url) => pagesChecked.has(url))) {
        resolved.push(fingerprint);
      }
    }
  }

  return { new: added, persistent, resolved };
}
