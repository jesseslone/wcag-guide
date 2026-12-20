// The pace toward the Title II deadline as one sentence. Shared by the
// dashboard (served as /pace-sentence.js) and the compliance report.
// `date` turns an ISO timestamp or day into the reader's date.
export function paceSentence(pace, date) {
  switch (pace?.status) {
    case "estimated":
      return `At the pace since ${date(pace.since)}, ${pace.fixed_per_week} fewer findings a week, the open findings would all be fixed by ${date(pace.finish_by)}, ${pace.on_track ? "before the deadline." : `after the deadline. Meeting it takes about ${pace.needed_per_week} a week.`}`;
    case "not_falling":
      return `The number of findings has not fallen since ${date(pace.since)}. Meeting the deadline takes about ${pace.needed_per_week} fixes a week.`;
    case "too_soon":
      return "A pace estimate needs two full scans at least a week apart.";
    default:
      return "";
  }
}
