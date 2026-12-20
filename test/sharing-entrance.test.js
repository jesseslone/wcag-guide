import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";

import { createServer } from "../src/app/create-server.js";
import { createAccessControl } from "../src/app/sharing.js";

const service = {
  listScanRuns: async () => ({ items: [], page_info: {} })
};

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function startUpstreamEcho() {
  const upstream = http.createServer((_request, response) => response.end("novnc"));
  upstream.on("upgrade", (_request, socket) => {
    socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  return { upstream, url: await listen(upstream) };
}

function upgradeStatus(base, path, cookie) {
  return new Promise((resolve, reject) => {
    const { port } = new URL(base);
    const socket = net.connect(Number(port), "127.0.0.1");
    socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}\r\n`);
    let data = "";
    socket.on("data", (chunk) => { data += chunk; });
    socket.on("close", () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1] ?? 0)));
    socket.on("error", reject);
    setTimeout(() => socket.destroy(), 500);
  });
}

async function withEntrances(fn) {
  const fake = await startUpstreamEcho();
  const access = createAccessControl();
  const shareUrl = "https://scanner.example:8443";
  const local = createServer({ service, liveBrowserUpstream: fake.url, access, shareUrl });
  const shared = createServer({ service, liveBrowserUpstream: fake.url, access, shareUrl, requireSession: true });
  try {
    await fn({ localBase: await listen(local), sharedBase: await listen(shared), access });
  } finally {
    local.close();
    shared.close();
    fake.upstream.close();
  }
}

test("without a session, the shared entrance sends pages to /join, refuses the API and the live browser", async () => {
  await withEntrances(async ({ sharedBase }) => {
    const page = await fetch(`${sharedBase}/dashboard`, { redirect: "manual", headers: { accept: "text/html" } });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), "/join");

    const api = await fetch(`${sharedBase}/scan-runs`);
    assert.equal(api.status, 401);

    const live = await fetch(`${sharedBase}/live/vnc.html`, { redirect: "manual" });
    assert.notEqual(live.status, 200);
    assert.equal(await upgradeStatus(sharedBase, "/live/websockify"), 401);

    const joinPage = await fetch(`${sharedBase}/join`);
    assert.equal(joinPage.status, 200);
    assert.match(await joinPage.text(), /PIN/);
  });
});

test("the local entrance needs no session and can issue invites with a link and PIN", async () => {
  await withEntrances(async ({ localBase }) => {
    assert.equal((await fetch(`${localBase}/scan-runs`)).status, 200);

    const response = await fetch(`${localBase}/invites`, { method: "POST" });
    assert.equal(response.status, 201);
    const invite = await response.json();
    assert.match(invite.link, /^https:\/\/scanner\.example:8443\/join\?code=[\w-]+$/);
    assert.match(invite.pin, /^\d{6}$/);
    assert.ok(invite.expires_at);
  });
});

test("joining by link sets a session that opens the dashboard, API and live browser", async () => {
  await withEntrances(async ({ localBase, sharedBase }) => {
    const invite = await (await fetch(`${localBase}/invites`, { method: "POST" })).json();
    const { search } = new URL(invite.link);

    const joined = await fetch(`${sharedBase}/join${search}`, { redirect: "manual" });
    assert.equal(joined.status, 302);
    assert.equal(joined.headers.get("location"), "/dashboard");
    const setCookie = joined.headers.get("set-cookie");
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);
    const cookie = setCookie.split(";")[0];

    assert.equal((await fetch(`${sharedBase}/scan-runs`, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(`${sharedBase}/live/vnc.html`, { headers: { cookie } })).status, 200);
    assert.equal(await upgradeStatus(sharedBase, "/live/websockify", cookie), 101);
  });
});

test("joining by PIN works from the join form, and a wrong PIN shows the form again", async () => {
  await withEntrances(async ({ localBase, sharedBase }) => {
    const invite = await (await fetch(`${localBase}/invites`, { method: "POST" })).json();
    const wrong = invite.pin === "000000" ? "111111" : "000000";
    const form = (pin) => ({
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `pin=${pin}`
    });

    const rejected = await fetch(`${sharedBase}/join`, form(wrong));
    assert.equal(rejected.status, 401);
    assert.match(await rejected.text(), /not valid/);

    const accepted = await fetch(`${sharedBase}/join`, form(invite.pin));
    assert.equal(accepted.status, 302);
    assert.match(accepted.headers.get("set-cookie") ?? "", /wguide_session=/);
  });
});

test("without a share address, the invite link uses the address the dashboard was opened by, and warns about localhost", async () => {
  const access = createAccessControl();
  const local = createServer({ service, access });
  const base = await listen(local);
  try {
    const byName = await new Promise((resolve, reject) => {
      const request = http.request(`${base}/invites`, { method: "POST", headers: { host: "my-laptop.lan:8080" } }, (response) => {
        let body = "";
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => resolve(JSON.parse(body)));
      });
      request.on("error", reject);
      request.end();
    });
    assert.match(byName.link, /^https:\/\/my-laptop\.lan:8443\/join\?code=/);
    assert.equal(byName.warning, undefined);

    const byLoopback = await (await fetch(`${base}/invites`, { method: "POST" })).json();
    assert.match(byLoopback.link, /^https:\/\/127\.0\.0\.1:8443\//);
    assert.match(byLoopback.warning, /only opens on this computer/);
  } finally {
    local.close();
  }
});
