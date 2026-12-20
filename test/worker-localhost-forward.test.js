import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { createLocalhostForwarder } from "../src/worker/localhost-forward.js";

// The "host machine" is an HTTP server on IPv4 loopback. The forwarder listens
// on IPv6 loopback at the same port, the way the worker's own localhost would,
// and passes connections through untouched, Host header and all.
async function startUpstream() {
  const server = http.createServer((req, res) => {
    res.end(`upstream saw ${req.headers.host}${req.url}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

test("a localhost URL is forwarded to the host, keeping the URL the site expects", async () => {
  const { server, port } = await startUpstream();
  const forwarder = createLocalhostForwarder({ targetHost: "127.0.0.1", listenHosts: ["::1"] });
  try {
    assert.equal(await forwarder.ensure(`http://localhost:${port}/about/`), true);
    const body = await (await fetch(`http://[::1]:${port}/css/style.css`)).text();
    assert.equal(body, `upstream saw [::1]:${port}/css/style.css`);
    assert.equal(await forwarder.ensure(`http://127.0.0.1:${port}/`), true, "a second ensure reuses the listener");
  } finally {
    await forwarder.close();
    server.close();
  }
});

test("a URL on any other host is left alone", async () => {
  const forwarder = createLocalhostForwarder({ targetHost: "127.0.0.1", listenHosts: ["::1"] });
  assert.equal(await forwarder.ensure("https://example.net/"), false);
  assert.equal(await forwarder.ensure("http://demo-site:8081/"), false);
  await forwarder.close();
});
