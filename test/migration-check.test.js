import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { applyMigrations, pendingMigrations, migrationMessage } from "../src/shared/migration-check.js";
import { createServer } from "../src/app/create-server.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("a fully migrated database has nothing pending; a missing migration is named", { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    assert.deepEqual(await pendingMigrations(pool), []);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM schema_migrations WHERE filename = '0024_reported_issues.sql'");
      assert.deepEqual(await pendingMigrations(client), ["0024_reported_issues.sql"]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  } finally {
    await pool.end();
  }
});

test("while migrations are pending, the app answers every request with what to run", async () => {
  const message = migrationMessage(["0023_evidence.sql", "0024_reported_issues.sql"]);
  assert.match(message, /\.\/scripts\/db\/migrate\.sh/);
  assert.match(message, /0024_reported_issues\.sql/);
  const server = createServer({ service: {}, unavailable: () => message });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/dashboard`);
    assert.equal(page.status, 503);
    assert.match(await page.text(), /migrate\.sh/);
    const api = await fetch(`${base}/scan-runs`);
    assert.equal(api.status, 503);
    assert.equal((await api.json()).error.code, "database_not_migrated");
    assert.equal((await fetch(`${base}/healthz`)).status, 503);
  } finally {
    server.close();
  }
});

test("the app brings an empty or older database up to date by itself, and running it twice changes nothing", { skip: !databaseUrl }, async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const name = `wg_migrate_${process.pid}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString() });
  try {
    const first = await applyMigrations(pool);
    assert.ok(first.includes("0001_init.sql") && first.includes("0024_reported_issues.sql"));
    assert.deepEqual(await pendingMigrations(pool), []);
    assert.deepEqual(await applyMigrations(pool), []);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
});
