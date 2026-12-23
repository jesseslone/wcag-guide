import { randomUUID } from "node:crypto";

import { getComplianceProfile, getDefaultComplianceProfile } from "../compliance-profiles.js";

function mapScanTargetRow(row) {
  return {
    id: row.scan_target_id ?? row.id,
    siteKey: row.site_key,
    environment: row.environment,
    branch: row.branch,
    baseUrl: row.base_url,
    rescanEveryDays: row.rescan_every_days ?? null
  };
}

function mapComplianceProfileRow(row) {
  const profileId = row.compliance_profile_id;
  const defaultProfile = getDefaultComplianceProfile();
  const resolvedProfile = getComplianceProfile(profileId) ?? defaultProfile;

  return {
    ...resolvedProfile,
    label: row.compliance_profile_label ?? resolvedProfile.label,
    version: row.compliance_profile_version ?? resolvedProfile.version
  };
}

function mapComplianceProfileForWorker(profile) {
  const resolvedProfile = profile ?? getDefaultComplianceProfile();
  return {
    id: resolvedProfile.id,
    label: resolvedProfile.label,
    version: resolvedProfile.version,
    standard_target: resolvedProfile.standardTarget,
    axe_tags: [...resolvedProfile.axeTags]
  };
}

function mapRuleMetadataRow(row) {
  if (!row.rule_help && !row.rule_description && !row.rule_help_url && !row.rule_tags) {
    return null;
  }

  return {
    ruleId: row.rule_id,
    ruleHelp: row.rule_help ?? null,
    ruleDescription: row.rule_description ?? null,
    ruleHelpUrl: row.rule_help_url ?? null,
    ruleTags: Array.isArray(row.rule_tags) ? row.rule_tags : []
  };
}

async function runInTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function mapRunRow(row) {
  return {
    id: row.id,
    scanTargetId: row.scan_target_id,
    mode: row.mode,
    state: row.state,
    reason: row.reason ?? null,
    attention: row.attention ?? null,
    cancelRequestedAt: row.cancel_requested_at ?? null,
    failureReason: row.failure_reason ?? null,
    stopReason: row.stop_reason ?? null,
    pagesFailed: row.pages_failed ?? [],
    pagesSkippedByRobots: row.pages_skipped_by_robots ?? [],
    pagesMissingStyles: row.pages_missing_styles ?? [],
    pagesLostText: row.pages_lost_text ?? [],
    brokenLinks: row.broken_links ?? [],
    sitemapUrls: row.sitemap_urls ?? 0,
    detailsCollected: Boolean(row.details_collected),
    scanOptions: row.scan_options ?? {},
    scannerContext: row.scanner_context ?? {},
    pagesScanned: row.pages_scanned,
    lastPageUrl: row.last_page_url ?? null,
    findingsTotal: row.findings_total,
    newCount: row.new_count,
    resolvedCount: row.resolved_count,
    persistentCount: row.persistent_count,
    complianceProfile: mapComplianceProfileRow(row),
    startedAt: row.started_at,
    completedAt: row.completed_at
  };
}

function mapFindingRow(row) {
  return {
    id: row.finding_id ?? row.id,
    scanTargetId: row.scan_target_id,
    fingerprint: row.fingerprint,
    ruleId: row.rule_id,
    severity: row.severity,
    status: row.status,
    ignoreExpiresAt: row.ignore_expires_at,
    ruleMetadata: mapRuleMetadataRow(row)
  };
}

function mapInstanceRow(row) {
  return {
    id: row.instance_id,
    findingId: row.finding_id ?? row.id,
    scanRunId: row.instance_scan_run_id,
    pageUrl: row.page_url,
    normalizedUrl: row.normalized_url,
    selector: row.selector,
    snippet: row.snippet ?? "",
    failureSummary: row.failure_summary ?? null,
    detectedAt: row.detected_at,
    diffStatus: row.diff_status ?? null
  };
}

async function getFindingWithExecutor(executor, findingId) {
  const result = await executor.query(
    `
      SELECT
        f.id AS finding_id,
        f.scan_target_id,
        f.fingerprint,
        f.rule_id,
        f.severity,
        f.status,
        f.ignore_expires_at,
        rm.rule_help,
        rm.rule_description,
        rm.rule_help_url,
        rm.rule_tags,
        st.site_key,
        st.environment,
        st.branch,
        st.base_url,
        fi.id AS instance_id,
        fi.scan_run_id AS instance_scan_run_id,
        fi.raw_url AS page_url,
        fi.normalized_url,
        COALESCE(fi.raw_selector, fi.normalized_selector) AS selector,
        fi.snippet,
        fi.failure_summary,
        fi.detected_at
      FROM findings f
      JOIN scan_targets st ON st.id = f.scan_target_id
      LEFT JOIN rule_metadata rm ON rm.rule_id = f.rule_id
      LEFT JOIN LATERAL (
        SELECT fi.*
        FROM finding_instances fi
        WHERE fi.finding_id = f.id
        ORDER BY fi.detected_at DESC, fi.created_at DESC
        LIMIT 1
      ) fi ON TRUE
      WHERE f.id = $1
    `,
    [findingId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return {
    finding: mapFindingRow(result.rows[0]),
    latestInstance: result.rows[0].instance_id ? mapInstanceRow(result.rows[0]) : null,
    scanTarget: mapScanTargetRow(result.rows[0])
  };
}

export class PgRepository {
  constructor({ pool, withTransaction = (fn) => runInTransaction(pool, fn) }) {
    this.pool = pool;
    this.withTransaction = withTransaction;
  }

  async createScanRun({
    scanTarget,
    mode,
    reason,
    scanOptions,
    complianceProfile,
    scannerContext,
    jobScope
  }) {
    return this.withTransaction(async (client) => {
      const targetResult = await client.query(
        `
          INSERT INTO scan_targets (site_key, environment, branch, base_url, crawl_config)
          VALUES ($1, $2, $3, $4, $5::jsonb)
          ON CONFLICT (site_key, environment, branch)
          DO UPDATE
          SET base_url = EXCLUDED.base_url,
              crawl_config = EXCLUDED.crawl_config,
              updated_at = now()
          RETURNING *
        `,
        [
          scanTarget.site_key,
          scanTarget.environment,
          scanTarget.branch,
          scanTarget.base_url,
          JSON.stringify(scanOptions)
        ]
      );

      const scanTargetRow = targetResult.rows[0];
      const runResult = await client.query(
        `
          INSERT INTO scan_runs (
            scan_target_id,
            mode,
            state,
            reason,
            scan_options,
            scanner_context,
            compliance_profile_id,
            compliance_profile_label,
            compliance_profile_version
          )
          VALUES ($1, $2, 'queued', $3, $4::jsonb, $5::jsonb, $6, $7, $8)
          RETURNING *
        `,
        [
          scanTargetRow.id,
          mode,
          reason,
          JSON.stringify(scanOptions),
          JSON.stringify(scannerContext),
          complianceProfile.id,
          complianceProfile.label,
          complianceProfile.version
        ]
      );

      const runRow = runResult.rows[0];
      const scopeKey = jobScope.pageUrl ?? jobScope.pathPrefix ?? "full";
      const payload = {
        job_id: randomUUID(),
        idempotency_key: `${runRow.id}:${mode}:${scopeKey}`,
        scan_target_id: scanTargetRow.id,
        scan_run_id: runRow.id,
        mode,
        seed_urls: jobScope.seedUrls,
        path_prefix: jobScope.pathPrefix,
        scan_options: scanOptions,
        scanner_context: scannerContext,
        compliance_profile: mapComplianceProfileForWorker(complianceProfile)
      };

      await client.query(
        `
          INSERT INTO worker_jobs (id, scan_run_id, scan_target_id, state, payload, idempotency_key)
          VALUES ($1, $2, $3, 'queued', $4::jsonb, $5)
        `,
        [
          payload.job_id,
          runRow.id,
          scanTargetRow.id,
          JSON.stringify(payload),
          payload.idempotency_key
        ]
      );

      return {
        run: mapRunRow(runRow),
        scanTarget: mapScanTargetRow(scanTargetRow)
      };
    });
  }

  async listScanTargets({ siteKey, environment, branch } = {}) {
    const values = [];
    const conditions = [];

    if (siteKey) {
      values.push(siteKey);
      conditions.push(`site_key = $${values.length}`);
    }
    if (environment) {
      values.push(environment);
      conditions.push(`environment = $${values.length}`);
    }
    if (branch) {
      values.push(branch);
      conditions.push(`branch = $${values.length}`);
    }

    const result = await this.pool.query(
      `
        SELECT *
        FROM scan_targets
        ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}
      `,
      values
    );

    return result.rows.map(mapScanTargetRow);
  }

  // False when an agent's review would replace a person's: that one stays.
  async setManualReview(scanTargetId, { subject, result, note, recordedAt, recordedBy = null, checkedBy = "person", model = null, covers = null }) {
    const { rowCount } = await this.pool.query(
      `
        INSERT INTO manual_reviews (scan_target_id, subject, result, note, recorded_at, recorded_by, covers, checked_by, model)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (scan_target_id, subject)
        DO UPDATE SET result = EXCLUDED.result, note = EXCLUDED.note, recorded_at = EXCLUDED.recorded_at,
          recorded_by = EXCLUDED.recorded_by, covers = EXCLUDED.covers,
          checked_by = EXCLUDED.checked_by, model = EXCLUDED.model
        WHERE EXCLUDED.checked_by = 'person' OR manual_reviews.checked_by <> 'person'
      `,
      [scanTargetId, subject, result, note, recordedAt, recordedBy, covers === null ? null : JSON.stringify(covers), checkedBy, model]
    );
    return rowCount > 0;
  }

  // False when an agent would clear a person's review.
  async deleteManualReview(scanTargetId, subject, { checkedBy = "person" } = {}) {
    const { rows } = await this.pool.query(
      `
        WITH gone AS (
          DELETE FROM manual_reviews
          WHERE scan_target_id = $1 AND subject = $2 AND ($3 = 'person' OR checked_by <> 'person')
          RETURNING 1
        )
        SELECT (SELECT count(*) FROM gone)::int AS deleted,
          (SELECT count(*) FROM manual_reviews WHERE scan_target_id = $1 AND subject = $2)::int AS existed
      `,
      [scanTargetId, subject, checkedBy]
    );
    return rows[0].deleted > 0 || rows[0].existed === 0;
  }

  async createReportedIssue(scanTargetId, issue) {
    const result = await this.pool.query(
      `
        INSERT INTO reported_issues (scan_target_id, page_url, selector, criterion, description, reported_by, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
        RETURNING *
      `,
      [scanTargetId, issue.pageUrl, issue.selector, issue.criterion, issue.description, issue.reportedBy, issue.createdAt]
    );
    return mapReportedIssueRow(result.rows[0]);
  }

  async updateReportedIssue(id, { status, note, updatedBy, updatedAt }) {
    const result = await this.pool.query(
      `
        UPDATE reported_issues SET status = $2, note = $3, updated_by = $4, updated_at = $5
        WHERE id = $1
        RETURNING *
      `,
      [id, status, note, updatedBy, updatedAt]
    );
    return result.rows[0] ? mapReportedIssueRow(result.rows[0]) : null;
  }

  async listReportedIssues(scanTargetId) {
    const result = await this.pool.query(
      "SELECT * FROM reported_issues WHERE scan_target_id = $1 ORDER BY created_at, id",
      [scanTargetId]
    );
    return result.rows.map(mapReportedIssueRow);
  }

  async listManualReviews(scanTargetId) {
    const result = await this.pool.query(
      "SELECT subject, result, note, recorded_at, recorded_by, covers, checked_by, model FROM manual_reviews WHERE scan_target_id = $1 ORDER BY subject",
      [scanTargetId]
    );
    return result.rows.map((row) => ({
      subject: row.subject, result: row.result, note: row.note, recordedAt: new Date(row.recorded_at).toISOString(),
      recordedBy: row.recorded_by, covers: row.covers ?? null,
      checkedBy: row.checked_by ?? "person", model: row.model ?? null
    }));
  }

  async setRescanSchedule({ site_key: siteKey, environment, branch }, days) {
    const result = await this.pool.query(
      `
        UPDATE scan_targets SET rescan_every_days = $4, updated_at = now()
        WHERE site_key = $1 AND environment = $2 AND branch = $3
        RETURNING *
      `,
      [siteKey, environment, branch, days]
    );
    return result.rows[0] ? mapScanTargetRow(result.rows[0]) : null;
  }

  async upsertScanTarget(scanTarget) {
    const result = await this.pool.query(
      `
        INSERT INTO scan_targets (site_key, environment, branch, base_url, crawl_config)
        VALUES ($1, $2, $3, $4, '{}'::jsonb)
        ON CONFLICT (site_key, environment, branch)
        DO UPDATE
        SET base_url = EXCLUDED.base_url,
            updated_at = now()
        RETURNING *
      `,
      [scanTarget.site_key, scanTarget.environment, scanTarget.branch, scanTarget.base_url]
    );

    return mapScanTargetRow(result.rows[0]);
  }

  async listScanRuns({ siteKey, environment, branch } = {}) {
    const values = [];
    const conditions = [];

    if (siteKey) {
      values.push(siteKey);
      conditions.push(`st.site_key = $${values.length}`);
    }
    if (environment) {
      values.push(environment);
      conditions.push(`st.environment = $${values.length}`);
    }
    if (branch) {
      values.push(branch);
      conditions.push(`st.branch = $${values.length}`);
    }

    const result = await this.pool.query(
      `
        SELECT
          sr.*,
          st.id AS scan_target_id,
          st.site_key,
          st.environment,
          st.branch,
          st.base_url
        FROM scan_runs sr
        JOIN scan_targets st ON st.id = sr.scan_target_id
        ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}
      `,
      values
    );

    return result.rows.map((row) => ({
      run: mapRunRow(row),
      scanTarget: mapScanTargetRow(row)
    }));
  }

  async getScanTarget({ siteKey, environment, branch }) {
    const result = await this.pool.query(
      `
        SELECT *
        FROM scan_targets
        WHERE site_key = $1
          AND environment = $2
          AND branch = $3
      `,
      [siteKey, environment, branch]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return mapScanTargetRow(result.rows[0]);
  }

  async getScanRun(scanRunId) {
    const result = await this.pool.query(
      `
        SELECT
          sr.*,
          st.id AS scan_target_id,
          st.site_key,
          st.environment,
          st.branch,
          st.base_url
        FROM scan_runs sr
        JOIN scan_targets st ON st.id = sr.scan_target_id
        WHERE sr.id = $1
      `,
      [scanRunId]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return {
      run: mapRunRow(result.rows[0]),
      scanTarget: mapScanTargetRow(result.rows[0])
    };
  }

  async listRecordedNames() {
    const result = await this.pool.query(`
      SELECT changed_by AS name FROM status_events WHERE changed_by IS NOT NULL
      UNION SELECT recorded_by FROM manual_reviews WHERE recorded_by IS NOT NULL
      UNION SELECT deleted_by FROM deleted_scan_runs
    `);
    return result.rows.map((row) => row.name);
  }

  async listDeletedRuns(scanTargetId) {
    const result = await this.pool.query(
      "SELECT scan_run_id, mode, started_at, completed_at, deleted_by, deleted_at FROM deleted_scan_runs WHERE scan_target_id = $1 ORDER BY deleted_at",
      [scanTargetId]
    );
    const iso = (value) => (value ? new Date(value).toISOString() : null);
    return result.rows.map((row) => ({
      scanRunId: row.scan_run_id, mode: row.mode, startedAt: iso(row.started_at), completedAt: iso(row.completed_at),
      deletedBy: row.deleted_by, deletedAt: iso(row.deleted_at)
    }));
  }

  async listRunPages(scanRunId) {
    const result = await this.pool.query("SELECT url FROM scan_run_pages WHERE scan_run_id = $1 ORDER BY url", [scanRunId]);
    return result.rows.map((row) => row.url);
  }

  async listRunDocuments(scanRunId) {
    const result = await this.pool.query(
      "SELECT url, type, linked_from, machine_check FROM scan_run_documents WHERE scan_run_id = $1 ORDER BY url",
      [scanRunId]
    );
    return result.rows.map((row) => ({ url: row.url, type: row.type, linkedFrom: row.linked_from ?? [], machineCheck: row.machine_check ?? null }));
  }

  async listRunReviewItems(scanRunId) {
    const result = await this.pool.query(
      `
        SELECT page_url, rule_id, impact, selector, snippet, message, rule_help, rule_tags, kind
        FROM scan_run_review_items
        WHERE scan_run_id = $1
        ORDER BY rule_id, page_url, id
      `,
      [scanRunId]
    );
    return result.rows.map((row) => ({
      pageUrl: row.page_url, ruleId: row.rule_id, impact: row.impact, selector: row.selector,
      snippet: row.snippet, message: row.message, ruleHelp: row.rule_help, ruleTags: row.rule_tags ?? [],
      kind: row.kind ?? "undecided"
    }));
  }

  async cancelScanRun(scanRunId) {
    return this.withTransaction(async (client) => {
      const queued = await client.query(
        `
          UPDATE scan_runs
          SET state = 'cancelled', completed_at = now(), cancel_requested_at = now(),
              stop_reason = 'Cancelled before it started.'
          WHERE id = $1 AND state = 'queued'
          RETURNING id
        `,
        [scanRunId]
      );
      if (queued.rows.length > 0) {
        await client.query(
          "UPDATE worker_jobs SET state = 'cancelled', updated_at = now() WHERE scan_run_id = $1 AND state = 'queued'",
          [scanRunId]
        );
        return;
      }
      await client.query(
        "UPDATE scan_runs SET cancel_requested_at = now() WHERE id = $1 AND state = 'running'",
        [scanRunId]
      );
    });
  }

  async deleteScanRun(scanRunId, record = null) {
    return this.withTransaction(async (client) => {
      // The run after this one compared itself with it. Note what this run
      // saw or marked fixed, so that run can be relabelled without it.
      const touched = (await client.query(
        `SELECT finding_id FROM finding_instances WHERE scan_run_id = $1
         UNION SELECT finding_id FROM scan_run_resolutions WHERE scan_run_id = $1`,
        [scanRunId]
      )).rows.map((row) => row.finding_id);
      const nextRun = (await client.query(
        `SELECT next.id FROM scan_runs gone
         JOIN scan_runs next ON next.scan_target_id = gone.scan_target_id
           AND next.id <> gone.id AND next.state = 'completed' AND next.completed_at > gone.completed_at
         WHERE gone.id = $1
         ORDER BY next.completed_at
         LIMIT 1`,
        [scanRunId]
      )).rows[0]?.id ?? null;

      const deleted = await client.query(
        `
          DELETE FROM scan_runs
          WHERE id = $1
          RETURNING id, scan_target_id, mode, started_at, completed_at
        `,
        [scanRunId]
      );

      if (deleted.rows.length === 0) {
        return false;
      }
      if (record) {
        const row = deleted.rows[0];
        await client.query(
          `INSERT INTO deleted_scan_runs (scan_target_id, scan_run_id, mode, started_at, completed_at, deleted_by, deleted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [row.scan_target_id, row.id, row.mode, row.started_at, row.completed_at, record.deletedBy, record.deletedAt]
        );
      }

      await client.query(
        `
          DELETE FROM findings f
          WHERE NOT EXISTS (
            SELECT 1
            FROM finding_instances fi
            WHERE fi.finding_id = f.id
          )
        `
      );

      await client.query(
        `
          DELETE FROM pages p
          WHERE NOT EXISTS (
            SELECT 1
            FROM finding_instances fi
            WHERE fi.page_id = p.id
          )
        `
      );

      if (nextRun && touched.length > 0) {
        // A finding the deleted run saw or marked fixed is "still there" in
        // the next run if an earlier run that remains saw it, else "new".
        await client.query(
          `
            UPDATE finding_instances fi
            SET diff_status = CASE WHEN EXISTS (
              SELECT 1 FROM finding_instances earlier
              JOIN scan_runs er ON er.id = earlier.scan_run_id
              WHERE earlier.finding_id = fi.finding_id
                AND er.completed_at < (SELECT completed_at FROM scan_runs WHERE id = $1)
            ) THEN 'persistent' ELSE 'new' END
            WHERE fi.scan_run_id = $1 AND fi.finding_id = ANY($2::uuid[])
          `,
          [nextRun, touched]
        );
        await client.query(
          `
            UPDATE scan_runs SET
              new_count = (SELECT count(DISTINCT finding_id) FROM finding_instances WHERE scan_run_id = $1 AND diff_status = 'new'),
              persistent_count = (SELECT count(DISTINCT finding_id) FROM finding_instances WHERE scan_run_id = $1 AND diff_status = 'persistent'),
              resolved_count = (SELECT count(*) FROM scan_run_resolutions WHERE scan_run_id = $1)
            WHERE id = $1
          `,
          [nextRun]
        );
      }

      return true;
    });
  }

  async getPreviousCompletedRun(scanRun) {
    const result = await this.pool.query(
      `
        SELECT
          sr.*,
          st.id AS scan_target_id,
          st.site_key,
          st.environment,
          st.branch,
          st.base_url
        FROM scan_runs sr
        JOIN scan_targets st ON st.id = sr.scan_target_id
        WHERE sr.scan_target_id = $1
          AND sr.state = 'completed'
          AND sr.completed_at IS NOT NULL
          AND sr.completed_at < $2
        ORDER BY sr.completed_at DESC
        LIMIT 1
      `,
      [scanRun.scanTargetId, scanRun.startedAt]
    );

    if (result.rows.length === 0) {
      return null;
    }

    return {
      run: mapRunRow(result.rows[0]),
      scanTarget: mapScanTargetRow(result.rows[0])
    };
  }

  async listRunFindings(scanRunId) {
    const result = await this.pool.query(
      `
        SELECT
          f.id AS finding_id,
          f.scan_target_id,
          f.fingerprint,
          f.rule_id,
          f.severity,
          f.status,
          f.ignore_expires_at,
          rm.rule_help,
          rm.rule_description,
          rm.rule_help_url,
          rm.rule_tags,
          st.site_key,
          st.environment,
          st.branch,
          st.base_url,
          fi.id AS instance_id,
          fi.scan_run_id AS instance_scan_run_id,
          fi.raw_url AS page_url,
          fi.normalized_url,
          COALESCE(fi.raw_selector, fi.normalized_selector) AS selector,
          fi.snippet,
          fi.failure_summary,
          fi.detected_at,
          fi.diff_status
        FROM findings f
        JOIN scan_targets st ON st.id = f.scan_target_id
        LEFT JOIN rule_metadata rm ON rm.rule_id = f.rule_id
        JOIN LATERAL (
          SELECT fi.*
          FROM finding_instances fi
          WHERE fi.finding_id = f.id
            AND fi.scan_run_id = $1
          ORDER BY fi.detected_at DESC, fi.created_at DESC
          LIMIT 1
        ) fi ON TRUE
      `,
      [scanRunId]
    );

    return result.rows.map((row) => ({
      finding: mapFindingRow(row),
      latestInstance: mapInstanceRow(row),
      scanTarget: mapScanTargetRow(row)
    }));
  }

  // Findings this run resolved, each with the instance where it was last seen.
  async listRunResolvedFindings(scanRunId) {
    const result = await this.pool.query(
      `
        SELECT
          f.id AS finding_id, f.scan_target_id, f.fingerprint, f.rule_id, f.severity, f.status, f.ignore_expires_at,
          rm.rule_help, rm.rule_description, rm.rule_help_url, rm.rule_tags,
          st.site_key, st.environment, st.branch, st.base_url,
          fi.id AS instance_id, fi.scan_run_id AS instance_scan_run_id, fi.raw_url AS page_url, fi.normalized_url,
          COALESCE(fi.raw_selector, fi.normalized_selector) AS selector, fi.snippet, fi.failure_summary, fi.detected_at
        FROM scan_run_resolutions r
        JOIN findings f ON f.id = r.finding_id
        JOIN scan_targets st ON st.id = f.scan_target_id
        LEFT JOIN rule_metadata rm ON rm.rule_id = f.rule_id
        JOIN LATERAL (
          SELECT fi.* FROM finding_instances fi
          WHERE fi.finding_id = f.id
          ORDER BY fi.detected_at DESC, fi.created_at DESC
          LIMIT 1
        ) fi ON TRUE
        WHERE r.scan_run_id = $1
      `,
      [scanRunId]
    );
    return result.rows.map((row) => ({
      finding: mapFindingRow(row),
      latestInstance: mapInstanceRow(row),
      scanTarget: mapScanTargetRow(row)
    }));
  }

  async listFindings({ siteKey, environment, branch } = {}) {
    const values = [];
    const conditions = [];

    if (siteKey) {
      values.push(siteKey);
      conditions.push(`st.site_key = $${values.length}`);
    }
    if (environment) {
      values.push(environment);
      conditions.push(`st.environment = $${values.length}`);
    }
    if (branch) {
      values.push(branch);
      conditions.push(`st.branch = $${values.length}`);
    }

    const result = await this.pool.query(
      `
        SELECT
          f.id AS finding_id,
          f.scan_target_id,
          f.fingerprint,
          f.rule_id,
          f.severity,
          f.status,
          f.ignore_expires_at,
          rm.rule_help,
          rm.rule_description,
          rm.rule_help_url,
          rm.rule_tags,
          st.site_key,
          st.environment,
          st.branch,
          st.base_url,
          fi.id AS instance_id,
          fi.scan_run_id AS instance_scan_run_id,
          fi.raw_url AS page_url,
          fi.normalized_url,
          COALESCE(fi.raw_selector, fi.normalized_selector) AS selector,
          fi.snippet,
          fi.failure_summary,
          fi.detected_at
        FROM findings f
        JOIN scan_targets st ON st.id = f.scan_target_id
        LEFT JOIN rule_metadata rm ON rm.rule_id = f.rule_id
        JOIN LATERAL (
          SELECT fi.*
          FROM finding_instances fi
          WHERE fi.finding_id = f.id
          ORDER BY fi.detected_at DESC, fi.created_at DESC
          LIMIT 1
        ) fi ON TRUE
        ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}
      `,
      values
    );

    return result.rows.map((row) => ({
      finding: mapFindingRow(row),
      latestInstance: mapInstanceRow(row),
      scanTarget: mapScanTargetRow(row)
    }));
  }

  async getFinding(findingId) {
    return getFindingWithExecutor(this.pool, findingId);
  }

  // Pictures of a finding's problem across runs, oldest first, matched on
  // its cause (rule, element, snippet) so one picture serves every page a
  // shared element fails on.
  async listFindingEvidence(findingId) {
    const { rows } = await this.pool.query(
      `
        SELECT e.id, e.scan_run_id, e.state, e.page_url, e.selector, e.width, e.height,
               e.image IS NOT NULL AS has_image, e.created_at
        FROM scan_run_evidence e
        JOIN scan_runs r ON r.id = e.scan_run_id
        WHERE e.cause_key IN (
          SELECT DISTINCT fi.rule_id || '|' || fi.normalized_selector || '|' || COALESCE(fi.snippet_hash, '')
          FROM finding_instances fi WHERE fi.finding_id = $1
        )
        AND (e.state = 'present' OR e.page_url IN (SELECT normalized_url FROM finding_instances WHERE finding_id = $1))
        ORDER BY r.created_at, e.created_at
      `,
      [findingId]
    );
    return rows;
  }

  // Each problem a run no longer found, with the earliest picture of it
  // as found, for a reviewer to compare.
  async listRunEvidencePairs(scanRunId) {
    const { rows } = await this.pool.query(
      `
        SELECT a.cause_key, a.rule_id, a.page_url, a.selector,
               a.id AS after_id, a.state AS after_state, a.image IS NOT NULL AS after_has_image,
               b.id AS before_id, b.scan_run_id AS before_run_id, b.image IS NOT NULL AS before_has_image,
               (
                 SELECT fi.finding_id FROM finding_instances fi
                 JOIN findings f ON f.id = fi.finding_id
                 WHERE f.scan_target_id = r.scan_target_id
                   AND fi.rule_id || '|' || fi.normalized_selector || '|' || COALESCE(fi.snippet_hash, '') = a.cause_key
                   AND fi.normalized_url = a.page_url
                 ORDER BY fi.detected_at DESC LIMIT 1
               ) AS finding_id
        FROM scan_run_evidence a
        JOIN scan_runs r ON r.id = a.scan_run_id
        LEFT JOIN LATERAL (
          SELECT e.id, e.scan_run_id, e.image FROM scan_run_evidence e
          JOIN scan_runs er ON er.id = e.scan_run_id
          WHERE e.cause_key = a.cause_key AND e.state = 'present'
            AND er.scan_target_id = r.scan_target_id AND er.created_at < r.created_at
          ORDER BY er.created_at LIMIT 1
        ) b ON true
        WHERE a.scan_run_id = $1 AND a.state = 'absent'
        ORDER BY a.rule_id, a.page_url
      `,
      [scanRunId]
    );
    return rows;
  }

  async listReviewPackets(scanRunId) {
    const { rows } = await this.pool.query(
      `
        SELECT p.*, COALESCE((
          SELECT array_agg(i.id::text ORDER BY i.position) FROM scan_run_packet_images i WHERE i.packet_id = p.id
        ), '{}') AS image_ids
        FROM scan_run_review_packets p WHERE p.scan_run_id = $1 ORDER BY p.position
      `,
      [scanRunId]
    );
    return rows;
  }

  // Hands out a packet nobody has judged, those not given yet first, so two
  // agents get different ones, and counts that it was given. One given often enough without an answer is closed as unclear,
  // so an agent that keeps asking always reaches the end.
  async takeReviewPacket(scanRunId, { maxGiven, givenUp }) {
    await this.pool.query(
      `UPDATE scan_run_review_packets SET verdict = 'unclear', reason = $3, judged_at = now()
       WHERE scan_run_id = $1 AND verdict IS NULL AND not_captured IS NULL AND times_given >= $2`,
      [scanRunId, maxGiven, givenUp]
    );
    const { rows } = await this.pool.query(
      `UPDATE scan_run_review_packets SET times_given = times_given + 1
       WHERE id = (
         SELECT id FROM scan_run_review_packets
         WHERE scan_run_id = $1 AND verdict IS NULL AND not_captured IS NULL
         ORDER BY times_given, position LIMIT 1 FOR UPDATE
       )
       RETURNING id`,
      [scanRunId]
    );
    return rows[0]?.id ?? null;
  }

  async retryUnclearPackets(scanRunId) {
    await this.pool.query(
      `UPDATE scan_run_review_packets
       SET verdict = NULL, reason = NULL, model = NULL, recorded_by = NULL, judged_at = NULL, times_given = 0, retried = true
       WHERE scan_run_id = $1 AND verdict = 'unclear' AND NOT retried`,
      [scanRunId]
    );
  }

  // The run it belongs to, or null when there is no such packet or it has a
  // verdict. One closed only because nobody answered in time still takes one.
  async judgeReviewPacket(id, { givenUp, verdict, reason, model, recordedBy, judgedAt }) {
    const { rows } = await this.pool.query(
      `UPDATE scan_run_review_packets
       SET verdict = $2, reason = $3, model = $4, recorded_by = $5, judged_at = $6
       WHERE id = $1 AND not_captured IS NULL
         AND (verdict IS NULL OR (verdict = 'unclear' AND reason = $7))
       RETURNING scan_run_id`,
      [id, verdict, reason, model, recordedBy, judgedAt, givenUp]
    );
    return rows[0]?.scan_run_id ?? null;
  }

  async getPacketImage(imageId) {
    const { rows } = await this.pool.query("SELECT image FROM scan_run_packet_images WHERE id = $1", [imageId]);
    return rows[0]?.image ?? null;
  }

  async getEvidenceImage(evidenceId) {
    const { rows } = await this.pool.query("SELECT image FROM scan_run_evidence WHERE id = $1", [evidenceId]);
    return rows[0]?.image ?? null;
  }

  async listFindingInstancesByFindingIds(findingIds) {
    if (findingIds.length === 0) {
      return [];
    }

    const result = await this.pool.query(
      `
        SELECT
          fi.id AS instance_id,
          fi.finding_id,
          fi.scan_run_id AS instance_scan_run_id,
          fi.page_id,
          fi.raw_url AS page_url,
          fi.normalized_url,
          COALESCE(fi.raw_selector, fi.normalized_selector) AS selector,
          fi.snippet,
          fi.failure_summary,
          fi.detected_at
        FROM finding_instances fi
        WHERE fi.finding_id = ANY($1::uuid[])
        ORDER BY fi.detected_at DESC, fi.id DESC
      `,
      [findingIds]
    );

    return result.rows.map((row) => ({
      ...mapInstanceRow(row),
      pageId: row.page_id
    }));
  }

  async applyFindingStatusUpdate({
    id,
    findingId,
    previousStatus,
    status,
    note,
    ignoreExpiresAt,
    changedBy,
    changedAt
  }) {
    return this.withTransaction(async (client) => {
      const result = await client.query(
        `
          UPDATE findings
          SET status = $2,
              ignore_expires_at = $3,
              updated_at = now()
          WHERE id = $1
          RETURNING id
        `,
        [findingId, status, ignoreExpiresAt]
      );

      if (result.rows.length === 0) {
        return null;
      }

      await client.query(
        `
          INSERT INTO status_events (
            id,
            finding_id,
            previous_status,
            new_status,
            note,
            ignore_expires_at,
            changed_by,
            changed_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `,
        [id, findingId, previousStatus, status, note, ignoreExpiresAt, changedBy, changedAt]
      );

      return getFindingWithExecutor(client, findingId);
    });
  }

  async expireIgnoredFindings(nowIso) {
    return this.withTransaction(async (client) => {
      const expired = await client.query(
        `
          SELECT id
          FROM findings
          WHERE status = 'ignored'
            AND ignore_expires_at IS NOT NULL
            AND ignore_expires_at <= $1
          FOR UPDATE
        `,
        [nowIso]
      );

      if (expired.rows.length === 0) {
        return 0;
      }

      const findingIds = expired.rows.map((row) => row.id);
      await client.query(
        `
          UPDATE findings
          SET status = 'open',
              ignore_expires_at = NULL,
              updated_at = now()
          WHERE id = ANY($1::uuid[])
        `,
        [findingIds]
      );

      await client.query(
        `
          INSERT INTO status_events (
            id,
            finding_id,
            previous_status,
            new_status,
            note,
            ignore_expires_at,
            changed_by,
            changed_at
          )
          SELECT
            gen_random_uuid(),
            finding_id,
            'ignored',
            'open',
            'Ignore expired automatically.',
            NULL,
            'system',
            $2
          FROM unnest($1::uuid[]) AS finding_id
        `,
        [findingIds, nowIso]
      );

      return findingIds.length;
    });
  }

  async createStatusEvent(event) {
    await this.pool.query(
      `
        INSERT INTO status_events (
          id,
          finding_id,
          previous_status,
          new_status,
          note,
          ignore_expires_at,
          changed_by,
          changed_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `,
      [
        event.id,
        event.findingId,
        event.previousStatus,
        event.newStatus,
        event.note,
        event.ignoreExpiresAt,
        event.changedBy,
        event.changedAt
      ]
    );
  }

  async listStatusEvents(findingId) {
    const result = await this.pool.query(
      `
        SELECT
          id,
          previous_status,
          new_status,
          note,
          ignore_expires_at,
          changed_by,
          changed_at,
          scan_run_id
        FROM status_events
        WHERE finding_id = $1
        ORDER BY changed_at DESC, seq DESC
      `,
      [findingId]
    );

    return result.rows.map((row) => ({
      id: row.id,
      previousStatus: row.previous_status,
      newStatus: row.new_status,
      note: row.note,
      ignoreExpiresAt: row.ignore_expires_at,
      changedBy: row.changed_by,
      changedAt: row.changed_at,
      scanRunId: row.scan_run_id ?? null
    }));
  }
}

function mapReportedIssueRow(row) {
  return {
    id: row.id, scanTargetId: row.scan_target_id, pageUrl: row.page_url, selector: row.selector ?? null,
    criterion: row.criterion, description: row.description, reportedBy: row.reported_by, status: row.status,
    note: row.note ?? null, updatedBy: row.updated_by ?? null,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString()
  };
}
