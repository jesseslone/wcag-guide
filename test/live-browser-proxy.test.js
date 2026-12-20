import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";

import { createServer } from "../src/app/create-server.js";

// Stands in for noVNC/websockify in the worker container: serves a page and
// accepts a websocket upgrade, echoing what the client sends.
async function startFakeNoVnc() {
  const seen = [];
  const upstream = http.createServer((request, response) => {
    seen.push(request.url);
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<title>noVNC</title>");
  });
  upstream.on("upgrade", (request, socket) => {
    seen.push(`upgrade ${request.url}`);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.pipe(socket);
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  return { upstream, seen, url: `http://127.0.0.1:${upstream.address().port}` };
}

async function startApp(upstreamUrl) {
  const service = { };
  const server = createServer({ service, liveBrowserUpstream: upstreamUrl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port };
}

test("the app serves the worker's live browser pages under /live/", async () => {
  const fake = await startFakeNoVnc();
  const app = await startApp(fake.url);
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/live/vnc.html?autoconnect=1`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /noVNC/);
    assert.deepEqual(fake.seen, ["/vnc.html?autoconnect=1"]);
  } finally {
    app.server.close();
    fake.upstream.close();
  }
});

test("the app passes the live browser websocket through to the worker", async () => {
  const fake = await startFakeNoVnc();
  const app = await startApp(fake.url);
  try {
    const socket = net.connect(app.port, "127.0.0.1");
    socket.write("GET /live/websockify HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    let received = "";
    await new Promise((resolve, reject) => {
      socket.on("data", (chunk) => {
        received += chunk.toString();
        if (received.includes("101") && !received.includes("ping")) socket.write("ping");
        if (received.includes("ping")) resolve();
      });
      socket.on("error", reject);
      setTimeout(() => reject(new Error(`no echo; got ${JSON.stringify(received)}`)), 2000);
    });
    socket.destroy();
    assert.ok(fake.seen.includes("upgrade /websockify"));
  } finally {
    app.server.close();
    fake.upstream.close();
  }
});

test("without a worker live browser configured, /live/ is not found", async () => {
  const app = await startApp(null);
  try {
    const response = await fetch(`http://127.0.0.1:${app.port}/live/vnc.html`);
    assert.equal(response.status, 404);
  } finally {
    app.server.close();
  }
});
