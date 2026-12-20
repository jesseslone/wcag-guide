import { readFileSync, readdirSync } from "node:fs";

const migrationsDir = new URL("../../db/migrations/", import.meta.url);

// Migration files the database has not applied. Run against an old database,
// the app would fail later on whichever new column it touched first, so the
// app and worker check this at startup and say what to run instead.
export async function pendingMigrations(db) {
  const files = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort();
  let applied = new Set();
  try {
    const result = await db.query("SELECT filename FROM schema_migrations");
    applied = new Set(result.rows.map((row) => row.filename));
  } catch (error) {
    if (error.code !== "42P01") {
      throw error;
    }
  }
  return files.filter((name) => !applied.has(name));
}

export function migrationMessage(pending) {
  return `The database needs updating before WCAG-Guide can run. `
    + `From the wcag-guide folder, run ./scripts/db/migrate.sh (./scripts/dev/up.sh runs it for you). WCAG-Guide notices within 10 seconds. `
    + `Not yet applied: ${pending.join(", ")}.`;
}

// Apply what is pending, in order, each file in its own transaction. An
// advisory lock keeps two processes from applying the same file at once.
// Returns the files applied.
export async function applyMigrations(pool) {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(472019)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    // Databases made before schema_migrations existed: mark what is there.
    await client.query(`INSERT INTO schema_migrations (filename)
      SELECT '0001_init.sql' WHERE to_regclass('public.scan_targets') IS NOT NULL
      ON CONFLICT (filename) DO NOTHING`);
    await client.query(`INSERT INTO schema_migrations (filename)
      SELECT '0002_worker_jobs.sql' WHERE to_regclass('public.worker_jobs') IS NOT NULL
      ON CONFLICT (filename) DO NOTHING`);
    const applied = [];
    for (const name of await pendingMigrations(client)) {
      const sql = readFileSync(new URL(name, migrationsDir), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${name} failed: ${error.message}`);
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock(472019)").catch(() => {});
    client.release();
  }
}
