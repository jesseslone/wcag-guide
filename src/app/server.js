import { appPort, defaultScanOptions, scannerContext } from "../config.js";
import { pool, withTransaction } from "../db.js";
import { createServer } from "./create-server.js";
import { createAccessControl } from "./sharing.js";
import { loadOrCreateShareCertificate } from "./share-certificate.js";
import { PgRepository } from "./repositories/pg.js";
import { BackendService } from "./service.js";
import { applyMigrations, migrationMessage, pendingMigrations } from "../shared/migration-check.js";

const repository = new PgRepository({ pool, withTransaction });
const service = new BackendService({
  repository,
  scanOptionsDefaults: defaultScanOptions,
  scannerContext
});

// Bring the database up to date before serving. If that fails, answer each
// request with what to run, and check again every 10 seconds so a manual
// migrate needs no restart.
let unavailableReason = null;
try {
  const applied = await applyMigrations(pool);
  if (applied.length > 0) console.log(`Database updated: ${applied.join(", ")}`);
} catch (error) {
  console.error(error.message);
}
async function checkMigrations() {
  try {
    const pending = await pendingMigrations(pool);
    const next = pending.length > 0 ? migrationMessage(pending) : null;
    if (next && next !== unavailableReason) console.error(next);
    if (!next && unavailableReason) console.log("Database is up to date; serving requests.");
    unavailableReason = next;
  } catch (error) {
    console.error(`Could not check database migrations: ${error.message}`);
  }
}
await checkMigrations();
setInterval(() => { if (unavailableReason) checkMigrations(); }, 10000).unref();
const unavailable = () => unavailableReason;

const liveBrowserUpstream = process.env.LIVE_BROWSER_UPSTREAM || null;
const healthcheck = async () => {
  await pool.query("SELECT 1");
};
const sharing = process.env.SHARE_ENABLED === "true";
const access = createAccessControl();
const shareUrl = process.env.SHARE_URL || null;

// The local entrance: no login, published on this machine only.
createServer({ service, liveBrowserUpstream, healthcheck, access, shareUrl, unavailable }).listen(appPort, () => {
  console.log(`API listening on http://0.0.0.0:${appPort}`);
});

// The shared entrance: HTTPS, and a session from an invite for everything.
if (sharing) {
  const sharePort = Number.parseInt(process.env.SHARE_LISTEN_PORT ?? "8443", 10);
  const tls = loadOrCreateShareCertificate({
    certPath: process.env.SHARE_CERT ?? "/var/lib/wcag-guide/tls/share.crt",
    keyPath: process.env.SHARE_KEY ?? "/var/lib/wcag-guide/tls/share.key",
    hostname: shareUrl ? new URL(shareUrl).hostname : "localhost"
  });
  createServer({ service, liveBrowserUpstream, healthcheck, access, shareUrl, requireSession: true, tls, unavailable })
    .listen(sharePort, () => {
      console.log(`Shared entrance on https://0.0.0.0:${sharePort}; invite links point at ${shareUrl}`);
    });
}

// Queue scheduled rescans. A missed tick only delays a rescan to the next.
const rescanCheckMs = Number.parseInt(process.env.RESCAN_CHECK_MINUTES ?? "15", 10) * 60000;
async function queueDueRescans() {
  try {
    for (const run of await service.queueDueRescans()) {
      console.log(`Queued ${run.reason.toLowerCase()} of ${run.scan_target.site_key}: run ${run.id}`);
    }
  } catch (error) {
    console.error(`Scheduled rescans could not be checked: ${error.message}`);
  }
}
setTimeout(queueDueRescans, 30000).unref();
setInterval(queueDueRescans, rescanCheckMs).unref();
