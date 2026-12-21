// Progress toward the Title II deadline as a small chart: the problems each
// full scan found, and the straight line from the latest scan to zero on the
// deadline. Shared by the dashboard (served as /progress-chart.js) and the
// compliance report, so it is plain SVG with no library. Colours come from
// the page: the line takes currentColor, so it follows the reader's theme.

export function progressPoints(runs) {
  return runs
    .filter((run) => run.mode === "full" && run.state === "completed" && run.completed_at)
    .sort((left, right) => Date.parse(left.completed_at) - Date.parse(right.completed_at))
    .map((run) => ({ at: run.completed_at, open: run.summary?.findings_total ?? 0 }));
}

const escape = (value) => String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const plural = (n) => `${n} ${n === 1 ? "problem" : "problems"}`;

// `date` turns an ISO timestamp or day into the reader's date.
export function progressChart({ points, deadline, date, width = 560, height = 200 }) {
  if (points.length < 2) {
    return "";
  }
  const pad = { left: 40, right: 16, top: 14, bottom: 26 };
  const end = Date.parse(`${deadline}T12:00:00Z`);
  const first = Date.parse(points[0].at);
  // A little room before the first scan, so its point clears the axis labels.
  const start = first - Math.max(3 * 86400000, (end - first) * 0.04);
  const span = Math.max(end, Date.parse(points.at(-1).at)) - start || 1;
  const top = Math.max(...points.map((point) => point.open), 1);
  const x = (at) => pad.left + ((Date.parse(at) - start) / span) * (width - pad.left - pad.right);
  const y = (open) => pad.top + (1 - open / top) * (height - pad.top - pad.bottom);
  const baseline = y(0);
  const latest = points.at(-1);
  const line = points.map((point) => `${x(point.at).toFixed(1)},${y(point.open).toFixed(1)}`).join(" ");
  const deadlineX = x(`${deadline}T12:00:00Z`);
  const summary = `Problems found by each full scan, from ${points[0].open} on ${date(points[0].at)} to ${latest.open} on ${date(latest.at)}. The dashed line is the pace that reaches zero by ${date(deadline)}.`;
  return `<figure class="progress-chart">
<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escape(summary)}" style="max-width:${width}px;overflow:visible">
  <line x1="${pad.left}" y1="${baseline}" x2="${width - pad.right}" y2="${baseline}" stroke="currentColor" stroke-opacity="0.25"/>
  <text x="${pad.left - 6}" y="${y(top) + 4}" text-anchor="end" font-size="11" fill="currentColor">${top}</text>
  <text x="${pad.left - 6}" y="${baseline + 4}" text-anchor="end" font-size="11" fill="currentColor">0</text>
  <text x="${x(points[0].at).toFixed(1)}" y="${height - 6}" font-size="11" fill="currentColor">${escape(date(points[0].at))}</text>
  <line x1="${deadlineX}" y1="${pad.top}" x2="${deadlineX}" y2="${baseline}" stroke="currentColor" stroke-opacity="0.25"/>
  <text x="${deadlineX}" y="${height - 6}" text-anchor="end" font-size="11" fill="currentColor">Deadline ${escape(date(deadline))}</text>
  <line x1="${x(latest.at).toFixed(1)}" y1="${y(latest.open).toFixed(1)}" x2="${deadlineX}" y2="${baseline}" stroke="currentColor" stroke-width="2" stroke-dasharray="5 4" stroke-opacity="0.6"/>
  <text x="${((x(latest.at) + deadlineX) / 2).toFixed(1)}" y="${((y(latest.open) + baseline) / 2 - 8).toFixed(1)}" font-size="11" fill="currentColor">Needed pace</text>
  <text x="${(x(latest.at) + 8).toFixed(1)}" y="${(y(latest.open) - 8).toFixed(1)}" font-size="11" font-weight="600" fill="currentColor">${latest.open} now</text>
  <polyline points="${line}" fill="none" stroke="var(--accent, currentColor)" stroke-width="2" stroke-linejoin="round"/>
${points.map((point) => `  <circle cx="${x(point.at).toFixed(1)}" cy="${y(point.open).toFixed(1)}" r="4" fill="var(--accent, currentColor)" stroke="var(--panel-strong, #fff)" stroke-width="2"><title>${escape(date(point.at))}: ${plural(point.open)}</title></circle>`).join("\n")}
</svg>
<figcaption>${escape(summary)}</figcaption>
<details><summary>Show as a table</summary>
<table><thead><tr><th scope="col">Full scan</th><th scope="col">Problems found</th></tr></thead>
<tbody>${points.map((point) => `<tr><td>${escape(date(point.at))}</td><td>${point.open}</td></tr>`).join("")}</tbody></table>
</details>
</figure>`;
}
