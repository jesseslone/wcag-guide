import http from "node:http";
import net from "node:net";

// Serves the scan worker's live browser (noVNC + websockify) under /live/ on
// the app's own address, so the dashboard link works wherever the stack runs.
export const liveBrowserPrefix = "/live/";

function upstreamPath(requestUrl) {
  return `/${requestUrl.slice(liveBrowserPrefix.length)}`;
}

export function isLiveBrowserRequest(requestUrl) {
  return requestUrl.startsWith(liveBrowserPrefix);
}

export function proxyLiveBrowserRequest(upstream, request, response) {
  const target = new URL(upstream);
  const forward = http.request({
    hostname: target.hostname,
    port: target.port,
    method: request.method,
    path: upstreamPath(request.url),
    headers: { ...request.headers, host: target.host }
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  forward.on("error", () => {
    if (!response.headersSent) {
      response.writeHead(502, { "content-type": "text/plain" });
    }
    response.end("The scan worker's live browser is not reachable.");
  });
  request.pipe(forward);
}

export function proxyLiveBrowserUpgrade(upstream, request, socket, head) {
  const target = new URL(upstream);
  const upstreamSocket = net.connect(Number(target.port), target.hostname, () => {
    const headers = Object.entries({ ...request.headers, host: target.host })
      .map(([name, value]) => `${name}: ${value}`)
      .join("\r\n");
    upstreamSocket.write(`${request.method} ${upstreamPath(request.url)} HTTP/1.1\r\n${headers}\r\n\r\n`);
    if (head?.length) upstreamSocket.write(head);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });
  const close = () => {
    socket.destroy();
    upstreamSocket.destroy();
  };
  upstreamSocket.on("error", close);
  socket.on("error", close);
}
