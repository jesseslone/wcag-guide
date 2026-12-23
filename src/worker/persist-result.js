// Writes a finished scan's pages and findings, and works out what changed:
// new, persistent and resolved findings, reopened regressions, and a status
// event for every change the scanner makes.

import { diffRun } from "./run-diff.js";

function normalizeNullableText(value) {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

async function upsertPage(client, scanTargetId, scanRunId, normalizedUrl) {
  const normalizedPath = new URL(normalizedUrl).pathname;
  const result = await client.query(
    `
      INSERT INTO pages (
        scan_target_id,
        raw_url,
        normalized_url,
        normalized_path,
        first_seen_run_id,
        last_seen_run_id
      )
      VALUES ($1, $2, $2, $3, $4, $4)
      ON CONFLICT (scan_target_id, normalized_url)
      DO UPDATE
      SET raw_url = EXCLUDED.raw_url,
          normalized_path = EXCLUDED.normalized_path,
          last_seen_run_id = EXCLUDED.last_seen_run_id,
          updated_at = now()
      RETURNING id
    `,
    [scanTargetId, normalizedUrl, normalizedPath, scanRunId]
  );

  return result.rows[0].id;
}

async function upsertFinding(client, scanTargetId, scanRunId, finding) {
  const result = await client.query(
    `
      INSERT INTO findings (
        scan_target_id,
        fingerprint,
        rule_id,
        severity,
        status,
        first_seen_run_id,
        last_seen_run_id
      )
      VALUES ($1, $2, $3, $4, 'open', $5, $5)
      ON CONFLICT (scan_target_id, fingerprint)
      DO UPDATE
      SET rule_id = EXCLUDED.rule_id,
          severity = EXCLUDED.severity,
          last_seen_run_id = EXCLUDED.last_seen_run_id,
          updated_at = now()
      RETURNING id
    `,
    [scanTargetId, finding.fingerprint, finding.rule_id, finding.severity, scanRunId]
  );

  return result.rows[0].id;
}

async function upsertRuleMetadata(client, finding) {
  const ruleHelp = normalizeNullableText(finding.rule_help);
  const ruleDescription = normalizeNullableText(finding.rule_description);
  const ruleHelpUrl = normalizeNullableText(finding.rule_help_url);
  const ruleTags = Array.isArray(finding.rule_tags) ? finding.rule_tags.filter(Boolean) : [];

  if (!ruleHelp && !ruleDescription && !ruleHelpUrl && ruleTags.length === 0) {
    return;
  }

  await client.query(
    `
      INSERT INTO rule_metadata (
        rule_id,
        rule_help,
        rule_description,
        rule_help_url,
        rule_tags
      )
      VALUES ($1, $2, $3, $4, $5::jsonb)
      ON CONFLICT (rule_id)
      DO UPDATE
      SET rule_help = COALESCE(EXCLUDED.rule_help, rule_metadata.rule_help),
          rule_description = COALESCE(EXCLUDED.rule_description, rule_metadata.rule_description),
          rule_help_url = COALESCE(EXCLUDED.rule_help_url, rule_metadata.rule_help_url),
          rule_tags = CASE
            WHEN jsonb_array_length(EXCLUDED.rule_tags) = 0 THEN rule_metadata.rule_tags
            ELSE EXCLUDED.rule_tags
          END,
          updated_at = now()
    `,
    [
      finding.rule_id,
      ruleHelp,
      ruleDescription,
      ruleHelpUrl,
      JSON.stringify(ruleTags)
    ]
  );
}

async function insertFindingInstance(client, scanRunId, findingId, pageId, finding, diffStatus) {
  await client.query(
    `
      INSERT INTO finding_instances (
        finding_id,
        scan_run_id,
        page_id,
        rule_id,
        severity,
        raw_url,
        normalized_url,
        normalized_selector,
        raw_selector,
        snippet,
        failure_summary,
        snippet_hash,
        fingerprint,
        fingerprint_version,
        normalization_version,
        diff_status
      )
      VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      ON CONFLICT (scan_run_id, finding_id, page_id, normalized_selector)
      DO NOTHING
    `,
    [
      findingId,
      scanRunId,
      pageId,
      finding.rule_id,
      finding.severity,
      finding.normalized_url,
      finding.normalized_selector,
      finding.raw_selector,
      finding.snippet,
      normalizeNullableText(finding.failure_summary),
      finding.snippet_hash,
      finding.fingerprint,
      finding.fingerprint_version,
      finding.normalization_version,
      diffStatus
    ]
  );
}

// Every finding the target has that is not resolved, with the pages it was on
// when last seen. Read before this run's findings are written.
async function loadActiveFindings(client, scanTargetId) {
  const result = await client.query(
    `
      SELECT f.fingerprint, fi.normalized_url AS url
      FROM findings f
      JOIN finding_instances fi
        ON fi.finding_id = f.id AND fi.scan_run_id = f.last_seen_run_id
      WHERE f.scan_target_id = $1
        AND f.status <> 'resolved'
    `,
    [scanTargetId]
  );
  return result.rows;
}

// Moves findings between statuses on the scanner's behalf and records each
// move in status_events, so the history always explains the current status.
async function setStatusByScanner(client, { scanTargetId, scanRunId, fingerprints, from, to, note }) {
  if (fingerprints.length === 0) return;
  await client.query(
    `
      WITH changed AS (
        UPDATE findings f
        SET status = $4, ignore_expires_at = NULL, updated_at = now()
        FROM findings old
        WHERE f.id = old.id
          AND f.scan_target_id = $1
          AND f.fingerprint = ANY($2)
          AND f.status = ANY($3)
        RETURNING f.id, old.status AS previous_status
      )
      INSERT INTO status_events (finding_id, previous_status, new_status, note, changed_by, scan_run_id)
      SELECT id, previous_status, $4, $5, 'scanner', $6 FROM changed
    `,
    [scanTargetId, fingerprints, from, to, note, scanRunId]
  );
}

// Findings a person marked resolved that no scan has confirmed yet: the
// latest status change is not the scanner's resolve.
async function loadUnconfirmedFixes(client, scanTargetId) {
  const result = await client.query(
    `
      SELECT f.id, f.fingerprint, fi.normalized_url AS url
      FROM findings f
      JOIN finding_instances fi
        ON fi.finding_id = f.id AND fi.scan_run_id = f.last_seen_run_id
      WHERE f.scan_target_id = $1
        AND f.status = 'resolved'
        AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT changed_by, new_status FROM status_events se
            WHERE se.finding_id = f.id
            ORDER BY changed_at DESC, id DESC
            LIMIT 1
          ) latest
          WHERE latest.changed_by = 'scanner' AND latest.new_status = 'resolved'
        )
    `,
    [scanTargetId]
  );
  return result.rows;
}

// A run that rechecked every page a claimed fix was on, and did not find it,
// confirms it: a resolved -> resolved event by the scanner, naming the run.
async function confirmClaimedFixes(client, { scanRunId, unconfirmed, current, pagesChecked, runFailed }) {
  const confirmed = diffRun({ previous: unconfirmed, current: [...current], pagesChecked, runFailed }).resolved;
  const ids = [...new Set(unconfirmed.filter((row) => confirmed.includes(row.fingerprint)).map((row) => row.id))];
  if (ids.length === 0) return;
  await client.query(
    `
      INSERT INTO status_events (finding_id, previous_status, new_status, note, changed_by, scan_run_id)
      SELECT id, 'resolved', 'resolved', $2, 'scanner', $3 FROM unnest($1::uuid[]) AS id
    `,
    [ids, `Confirmed fixed: not found by scan run ${scanRunId}, which rechecked every page it was on.`, scanRunId]
  );
}

// Lines a page showed at its last scan and no longer shows. A fix that
// hides text by mistake shows up here; so does content an editor removed,
// which is why a person decides.
async function findLostText(client, { scanTargetId, scanRunId, pages }) {
  const lost = [];
  for (const page of pages) {
    if (typeof page.visible_text !== "string") continue;
    const previous = (await client.query(
      `
        SELECT p.visible_text
        FROM scan_run_pages p
        JOIN scan_runs r ON r.id = p.scan_run_id
        WHERE r.scan_target_id = $1 AND r.id <> $2 AND p.url = $3 AND p.visible_text IS NOT NULL
        ORDER BY r.completed_at DESC NULLS LAST, r.created_at DESC
        LIMIT 1
      `,
      [scanTargetId, scanRunId, page.url]
    )).rows[0]?.visible_text;
    if (previous == null) continue;
    const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);
    const now = new Set(lines(page.visible_text));
    const gone = [...new Set(lines(previous))].filter((line) => !now.has(line)).slice(0, 20);
    if (gone.length > 0) lost.push({ url: page.url, lines: gone });
  }
  return lost;
}

// Where each problem was at the last finished scan, so the next scan can
// photograph the same places and show what a fix changed.
export async function loadPriorInstances(executor, scanTargetId) {
  const { rows } = await executor.query(
    `
      SELECT DISTINCT fi.rule_id, fi.normalized_url AS page_url, COALESCE(fi.raw_selector, fi.normalized_selector) AS selector,
             fi.normalized_selector, COALESCE(fi.snippet_hash, '') AS snippet_hash
      FROM finding_instances fi
      WHERE fi.scan_run_id = (
        SELECT id FROM scan_runs
        WHERE scan_target_id = $1 AND state = 'completed'
        ORDER BY completed_at DESC NULLS LAST
        LIMIT 1
      )
      ORDER BY 2, 1, 3
    `,
    [scanTargetId]
  );
  return rows;
}

async function savePackets(client, scanRunId, packets) {
  for (const [position, packet] of packets.entries()) {
    const { rows } = await client.query(
      `
        INSERT INTO scan_run_review_packets (scan_run_id, check_id, page_url, position, facts, not_captured)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        ON CONFLICT (scan_run_id, check_id, page_url) DO NOTHING
        RETURNING id
      `,
      [scanRunId, packet.check_id, packet.page_url, position, JSON.stringify(packet.facts ?? {}), packet.not_captured ?? null]
    );
    for (const [index, image] of (rows[0] ? packet.images ?? [] : []).entries()) {
      await client.query("INSERT INTO scan_run_packet_images (packet_id, position, image) VALUES ($1, $2, $3)", [rows[0].id, index, image]);
    }
  }
}

export async function persistScanResult(client, { scanRunId, scanTargetId }, result) {
  const before = await loadActiveFindings(client, scanTargetId);
  const unconfirmed = await loadUnconfirmedFixes(client, scanTargetId);

  const pageIdsByUrl = new Map();
  for (const page of result.pages) {
    pageIdsByUrl.set(page.url, await upsertPage(client, scanTargetId, scanRunId, page.url));
  }
  // PDFs veraPDF checked hold findings like pages do. They are not counted
  // as pages scanned.
  for (const url of result.checked_documents ?? []) {
    if (!pageIdsByUrl.has(url)) {
      pageIdsByUrl.set(url, await upsertPage(client, scanTargetId, scanRunId, url));
    }
  }

  const onCheckedPages = result.findings.filter((finding) => pageIdsByUrl.has(finding.normalized_url));
  const current = new Set(onCheckedPages.map((finding) => finding.fingerprint));
  // A fix a person claimed counts as seen before: found again, it is still
  // there, not new.
  const diff = diffRun({
    previous: [...before, ...unconfirmed.map(({ fingerprint, url }) => ({ fingerprint, url }))],
    current: [...current],
    pagesChecked: new Set(pageIdsByUrl.keys()),
    runFailed: result.run.state !== "completed"
  });
  const isNew = new Set(diff.new);

  for (const finding of onCheckedPages) {
    await upsertRuleMetadata(client, finding);
    const findingId = await upsertFinding(client, scanTargetId, scanRunId, finding);
    await insertFindingInstance(
      client, scanRunId, findingId, pageIdsByUrl.get(finding.normalized_url), finding,
      isNew.has(finding.fingerprint) ? "new" : "persistent"
    );
  }

  await setStatusByScanner(client, {
    scanTargetId,
    scanRunId,
    fingerprints: [...current],
    from: ["resolved"],
    to: "open",
    note: `Detected again by scan run ${scanRunId}.`
  });
  await confirmClaimedFixes(client, { scanTargetId, scanRunId, unconfirmed, current, pagesChecked: new Set(pageIdsByUrl.keys()), runFailed: result.run.state !== "completed" });

  await setStatusByScanner(client, {
    scanTargetId,
    scanRunId,
    fingerprints: diff.resolved,
    from: ["open", "in_progress"],
    to: "resolved",
    note: `Not found by scan run ${scanRunId}, which rechecked every page it was on.`
  });

  const pagesLostText = await findLostText(client, { scanTargetId, scanRunId, pages: result.pages ?? [] });
  for (const page of result.pages ?? []) {
    await client.query(
      "INSERT INTO scan_run_pages (scan_run_id, url, visible_text) VALUES ($1, $2, $3) ON CONFLICT (scan_run_id, url) DO NOTHING",
      [scanRunId, page.url, page.visible_text ?? null]
    );
  }

  for (const shot of result.evidence ?? []) {
    await client.query(
      `
        INSERT INTO scan_run_evidence (scan_run_id, cause_key, rule_id, page_url, selector, state, image, width, height)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [scanRunId, shot.cause_key, shot.rule_id, shot.page_url, shot.selector ?? "", shot.state, shot.image ?? null, shot.width ?? null, shot.height ?? null]
    );
  }

  if (result.review_packets?.length > 0) {
    // Never worth losing the scan's findings for.
    await client.query("SAVEPOINT review_packets");
    try {
      await savePackets(client, scanRunId, result.review_packets);
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT review_packets");
      process.stderr.write(`scan ${scanRunId}: the pictures for the manual checks could not be saved: ${error.message}\n`);
    }
  }

  for (const document of result.documents ?? []) {
    await client.query(
      `
        INSERT INTO scan_run_documents (scan_run_id, url, type, linked_from, machine_check)
        VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
        ON CONFLICT (scan_run_id, url) DO NOTHING
      `,
      [scanRunId, document.url, document.type, JSON.stringify(document.linked_from ?? []), document.machine_check ? JSON.stringify(document.machine_check) : null]
    );
  }

  for (const item of result.review_items ?? []) {
    await client.query(
      `
        INSERT INTO scan_run_review_items (scan_run_id, page_url, rule_id, impact, selector, snippet, message, rule_help, rule_tags, kind)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
      `,
      [scanRunId, item.page_url, item.rule_id, item.impact, item.selector, item.snippet, item.message, item.rule_help, JSON.stringify(item.rule_tags ?? []), item.kind ?? "undecided"]
    );
  }

  if (diff.resolved.length > 0) {
    await client.query(
      `
        INSERT INTO scan_run_resolutions (scan_run_id, finding_id)
        SELECT $1, id FROM findings WHERE scan_target_id = $2 AND fingerprint = ANY($3)
        ON CONFLICT DO NOTHING
      `,
      [scanRunId, scanTargetId, diff.resolved]
    );
  }

  await client.query(
    `
      UPDATE scan_runs
      SET state = $2,
          pages_scanned = $3,
          findings_total = $4,
          new_count = $5,
          resolved_count = $6,
          persistent_count = $7,
          completed_at = now(),
          scanner_context = $8::jsonb,
          compliance_profile_id = COALESCE($9, compliance_profile_id),
          compliance_profile_label = COALESCE($10, compliance_profile_label),
          compliance_profile_version = COALESCE($11, compliance_profile_version),
          failure_reason = $12,
          stop_reason = $13,
          pages_failed = $14::jsonb,
          pages_skipped_by_robots = $15::jsonb,
          sitemap_urls = $16,
          details_collected = $17,
          pages_missing_styles = $18::jsonb,
          pages_lost_text = $19::jsonb,
          broken_links = $20::jsonb
      WHERE id = $1
    `,
    [
      scanRunId,
      result.run.state,
      result.pages.length,
      current.size,
      diff.new.length,
      diff.resolved.length,
      diff.persistent.length,
      JSON.stringify(result.run.scanner_context ?? {}),
      result.run.compliance_profile?.id ?? null,
      result.run.compliance_profile?.label ?? null,
      result.run.compliance_profile?.version ?? null,
      result.run.state === "failed" ? describeFailure(result.failures) : null,
      result.stop_reason ?? null,
      JSON.stringify((result.failures ?? []).map(({ url, error }) => ({ url, error }))),
      JSON.stringify(result.skipped_by_robots ?? []),
      result.sitemap_urls ?? 0,
      Array.isArray(result.documents) && result.pages.length > 0,
      JSON.stringify(result.pages_missing_styles ?? []),
      JSON.stringify(pagesLostText),
      JSON.stringify(result.broken_links ?? [])
    ]
  );
}

function describeFailure(failures = []) {
  if (failures.length === 0) {
    return "The scan did not check any pages.";
  }
  return `No page could be checked. First error: ${failures[0].url}: ${failures[0].error}`;
}

// Marks a run failed for an error raised outside the crawl, such as the
// browser not starting. executor is a pool or a client.
export async function markScanRunFailed(executor, scanRunId, reason, scannerContext = null) {
  await executor.query(
    `
      UPDATE scan_runs
      SET state = 'failed',
          completed_at = now(),
          attention = NULL,
          failure_reason = $2,
          scanner_context = COALESCE($3::jsonb, scanner_context)
      WHERE id = $1
    `,
    [scanRunId, reason, scannerContext ? JSON.stringify(scannerContext) : null]
  );
}

// The reason to stop a running scan, or null. Read between pages.
export async function cancelRequested(executor, scanRunId) {
  const result = await executor.query(
    "SELECT cancel_requested_at FROM scan_runs WHERE id = $1",
    [scanRunId]
  );
  return result.rows[0]?.cancel_requested_at ? "Cancelled by a person." : null;
}

// Runs left running when the worker stopped can never finish. There is one
// worker, so at startup every running run was interrupted.
export async function failInterruptedRuns(executor) {
  const reason = "The worker restarted while this scan was running. Start it again to finish.";
  await executor.query(
    `
      WITH interrupted AS (
        UPDATE scan_runs
        SET state = 'failed', completed_at = now(), attention = NULL, failure_reason = $1::text
        WHERE state = 'running'
        RETURNING id
      )
      UPDATE worker_jobs
      SET state = 'failed', last_error = $1::text, updated_at = now()
      WHERE scan_run_id IN (SELECT id FROM interrupted) AND state = 'running'
    `,
    [reason]
  );
}
