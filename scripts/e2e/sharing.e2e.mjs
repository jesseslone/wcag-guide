// Dashboard e2e for sharing: the Invite button gives a link and PIN, and the
// link gets a second person into the dashboard over the shared HTTPS entrance.
// Runs in-process on the in-memory repository; needs Chromium and openssl.
//   node --test scripts/e2e/sharing.e2e.mjs

import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtempSync } from "node:fs";
import { chromium } from "playwright";

import { createServer } from "../../src/app/create-server.js";
import { InMemoryRepository } from "../../src/app/repositories/in-memory.js";
import { BackendService } from "../../src/app/service.js";
import { createAccessControl } from "../../src/app/sharing.js";
import { loadOrCreateShareCertificate } from "../../src/app/share-certificate.js";

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

test("the Invite button gives a link and PIN that let a second person into the dashboard", async () => {
  const service = new BackendService({
    repository: new InMemoryRepository({}),
    scanOptionsDefaults: { max_pages: 25, max_depth: 3, concurrency: 1, retries: 1, path_allowlist: [], path_denylist: [], query_param_allowlist: [] },
    scannerContext: {
      engine: "axe-core", engine_version: "4.14.1", browser: "chromium", browser_version: "1.66.0",
      viewport: "1440x900", user_agent: "e2e", fingerprint_version: "fp-v1", normalization_version: "norm-v1"
    }
  });
  const access = createAccessControl();
  const dir = mkdtempSync(path.join(os.tmpdir(), "wguide-share-"));
  const tls = loadOrCreateShareCertificate({ certPath: path.join(dir, "c.crt"), keyPath: path.join(dir, "c.key"), hostname: "127.0.0.1" });

  const shared = createServer({ service, access, requireSession: true, tls });
  const sharedPort = await listen(shared);
  const shareUrl = `https://127.0.0.1:${sharedPort}`;
  const local = createServer({ service, access, shareUrl });
  const localPort = await listen(local);

  const browser = await chromium.launch();
  try {
    const owner = await browser.newPage();
    await owner.goto(`http://127.0.0.1:${localPort}/dashboard`);
    await owner.getByRole("button", { name: "Invite" }).click();
    const dialog = owner.getByRole("dialog", { name: /invite/i });
    await dialog.waitFor();
    const link = await dialog.getByLabel("Invite link").inputValue();
    const pin = await dialog.getByLabel("PIN").inputValue();
    assert.match(link, new RegExp(`^${shareUrl}/join\\?code=`));
    assert.match(pin, /^\d{6}$/);

    const guest = await browser.newContext({ ignoreHTTPSErrors: true });
    const guestPage = await guest.newPage();
    await guestPage.goto(link);
    assert.equal(new URL(guestPage.url()).pathname, "/dashboard");
    await guestPage.getByText("Run List").waitFor();

    const stranger = await browser.newContext({ ignoreHTTPSErrors: true });
    const strangerPage = await stranger.newPage();
    await strangerPage.goto(`${shareUrl}/dashboard`);
    assert.equal(new URL(strangerPage.url()).pathname, "/join");
    await strangerPage.getByLabel("PIN").fill(pin);
    await strangerPage.getByRole("button", { name: "Join" }).click();
    await strangerPage.waitForURL(/\/dashboard$/);
  } finally {
    await browser.close();
    shared.close();
    local.close();
  }
});
