// Needs a migrated, disposable database in TEST_DATABASE_URL (npm run test:db).
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { PgRepository } from "../src/app/repositories/pg.js";
import { BackendService } from "../src/app/service.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = databaseUrl ? false : "set TEST_DATABASE_URL to a migrated, disposable database";

test("scan runs list newest first by date, not by the text of the date", { skip }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const siteKey = `order-${Date.now()}`;
  try {
    const target = (await pool.query(
      "INSERT INTO scan_targets (site_key, environment, branch, base_url) VALUES ($1, 'e', 'b', 'https://site.test') RETURNING id", [siteKey]
    )).rows[0].id;
    // As text, "Tue Mar 17" sorts after "Thu Dec 17"; by date, December is newer.
    for (const startedAt of ["2026-03-17T12:00:00Z", "2026-12-17T12:00:00Z"]) {
      await pool.query(
        "INSERT INTO scan_runs (scan_target_id, mode, state, started_at) VALUES ($1, 'full', 'completed', $2)", [target, startedAt]
      );
    }
    const service = new BackendService({
      repository: new PgRepository({ pool }),
      scanOptionsDefaults: {},
      scannerContext: {}
    });
    const runs = await service.listScanRuns({ site_key: siteKey });
    assert.deepEqual(runs.items.map((run) => new Date(run.started_at).toISOString().slice(0, 10)), ["2026-12-17", "2026-03-17"]);
  } finally {
    await pool.query("DELETE FROM scan_runs WHERE scan_target_id IN (SELECT id FROM scan_targets WHERE site_key = $1)", [siteKey]);
    await pool.query("DELETE FROM scan_targets WHERE site_key = $1", [siteKey]);
    await pool.end();
  }
});
