import { existsSync } from "node:fs";
import { closePool, pool, withTransaction } from "../db.js";
import { workerPollIntervalMs } from "../config.js";
import { pdfCheckFromEnv } from "./pdf-check.js";
import { executeScanJob } from "./index.js";
import { createScanRuntime } from "./runtime.js";
import { migrationMessage, pendingMigrations } from "../shared/migration-check.js";
import { resolveScannerContext } from "./scanner-context.js";
import { politenessFromEnv } from "./politeness.js";
import { createLocalhostForwarder } from "./localhost-forward.js";
import { cancelRequested, failInterruptedRuns, loadPriorInstances, markScanRunFailed, persistScanResult } from "./persist-result.js";

const isDocker = existsSync("/.dockerenv");
// Inside Docker, localhost URLs reach the host through a port forwarder, so
// the scan sees the same page, CSS and all, that the person sees on the host.
const localhostForwarder = isDocker
  ? createLocalhostForwarder({ targetHost: process.env.WORKER_LOCALHOST_TARGET ?? "host.docker.internal" })
  : null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function claimJob() {
  return withTransaction(async (client) => {
    const result = await client.query(
      `
        WITH next_job AS (
          SELECT id
          FROM worker_jobs
          WHERE state = 'queued'
            AND available_at <= now()
          ORDER BY created_at
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE worker_jobs AS jobs
        SET state = 'running',
            attempts = attempts + 1,
            updated_at = now()
        FROM next_job
        WHERE jobs.id = next_job.id
        RETURNING jobs.*
      `
    );

    if (result.rows.length === 0) {
      return null;
    }

    const job = result.rows[0];
    await client.query(
      `
        UPDATE scan_runs
        SET state = 'running',
            started_at = now()
        WHERE id = $1
      `,
      [job.payload.scan_run_id]
    );

    return job;
  });
}

async function loadScanTarget(scanTargetId) {
  const result = await pool.query("SELECT * FROM scan_targets WHERE id = $1", [scanTargetId]);
  if (result.rows.length === 0) {
    throw new Error(`scan target ${scanTargetId} not found`);
  }
  return result.rows[0];
}

async function persistResult(job, result) {
  await withTransaction(async (client) => {
    await persistScanResult(
      client,
      { scanRunId: job.payload.scan_run_id, scanTargetId: job.payload.scan_target_id, mode: job.payload.mode },
      {
        ...result,
        run: {
          ...result.run,
          compliance_profile: result.run.compliance_profile ?? job.payload.compliance_profile ?? null
        }
      }
    );
    await client.query(
      `
        UPDATE worker_jobs
        SET state = $2,
            last_error = $3,
            updated_at = now()
        WHERE id = $1
      `,
      [
        job.id,
        result.run.state === "failed" ? "failed" : result.run.state,
        result.failures.length > 0 ? JSON.stringify(result.failures) : null
      ]
    );
  });
}

async function updateRunProgress(scanRunId, summary, scannerContext) {
  await pool.query(
    `
      UPDATE scan_runs
      SET state = 'running',
          pages_scanned = $2,
          findings_total = $3,
          scanner_context = $4::jsonb,
          last_page_url = COALESCE($5, last_page_url)
      WHERE id = $1
    `,
    [
      scanRunId,
      summary.pages_scanned,
      summary.findings_total,
      JSON.stringify(scannerContext ?? {}),
      summary.last_page_url ?? null
    ]
  );
}

async function failJob(job, error) {
  await withTransaction(async (client) => {
    await client.query(
      `
        UPDATE worker_jobs
        SET state = 'failed',
            last_error = $2,
            updated_at = now()
        WHERE id = $1
      `,
      [job.id, error.message]
    );

    await markScanRunFailed(client, job.payload.scan_run_id, error.message, job.payload.scanner_context ?? null);
  });
}

let shuttingDown = false;
let currentScanRunId = null;
const runtime = await createScanRuntime(process.env, {
  onAttention: async (message) => {
    if (currentScanRunId == null) return;
    await pool.query("UPDATE scan_runs SET attention = $2 WHERE id = $1", [currentScanRunId, message]);
  }
});
const scanner = runtime.scanner;
console.log(`worker started in ${runtime.mode} mode`);
// An old database would fail mid-scan, so wait while the app updates it.
// Only if that takes over a minute does the worker say what to run.
for (let waited = 0, told = null; ; waited += 5000) {
  const pending = await pendingMigrations(pool);
  if (pending.length === 0) break;
  const message = migrationMessage(pending);
  if (waited === 0) console.log("Waiting for the app to update the database.");
  if (waited >= 60000 && message !== told) {
    console.error(`${message} The worker will start taking scans once it is done.`);
    told = message;
  }
  await sleep(5000);
}

await failInterruptedRuns(pool);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    shuttingDown = true;
    await runtime.close();
    await closePool();
    process.exit(0);
  });
}

while (!shuttingDown) {
  const job = await claimJob();
  if (!job) {
    await sleep(workerPollIntervalMs);
    continue;
  }

  try {
    const target = await loadScanTarget(job.payload.scan_target_id);
    await localhostForwarder?.ensure(target.base_url);
    const payload = {
      ...job.payload,
      base_url: target.base_url,
      allowed_domains: [new URL(target.base_url).hostname.toLowerCase()],
      prior_instances: await loadPriorInstances(pool, job.payload.scan_target_id),
      scanner_context: resolveScannerContext({
        scannerContext: job.payload.scanner_context,
        adapterKind: process.env.SCANNER_ADAPTER
      })
    };

    currentScanRunId = job.payload.scan_run_id;
    const result = await executeScanJob(payload, {
      fetchPage: runtime.fetchPageFor(payload.scanner_context?.user_agent),
      scanner,
      ...politenessFromEnv(),
      ...pdfCheckFromEnv(process.env, { userAgent: payload.scanner_context?.user_agent }),
      onProgress: async (summary) => {
        // Once the browser has loaded a page, record its real version.
        await updateRunProgress(job.payload.scan_run_id, summary, { ...payload.scanner_context, ...(await runtime.describe()) });
      },
      stopRequested: () => cancelRequested(pool, job.payload.scan_run_id),
      timeoutMs: Number.parseInt(process.env.WORKER_FETCH_TIMEOUT_MS ?? "30000", 10),
      retryDelayMs: Number.parseInt(process.env.WORKER_RETRY_DELAY_MS ?? "250", 10)
    });

    if (result.stop_reason) {
      console.warn(`scan ${job.payload.scan_run_id} stopped early: ${result.stop_reason}`);
    }
    if (result.skipped_by_robots?.length) {
      console.log(`scan ${job.payload.scan_run_id} skipped ${result.skipped_by_robots.length} URLs disallowed by robots.txt`);
    }
    // Record the browser that really ran, not the one the job asked for.
    result.run.scanner_context = { ...result.run.scanner_context, ...(await runtime.describe()) };
    const wasCancelled = result.stop_reason != null
      && result.stop_reason === await cancelRequested(pool, job.payload.scan_run_id);
    await persistResult(job, wasCancelled ? { ...result, run: { ...result.run, state: "cancelled" } } : result);
  } catch (error) {
    console.error("worker daemon failed job", error);
    await failJob(job, error);
  } finally {
    currentScanRunId = null;
    await runtime.idle();
  }
}
