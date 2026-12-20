// Inside Docker, "localhost" is the container, not the machine the person is
// sitting at. A dev server there (Hugo, Vite, Rails) writes absolute
// http://localhost:PORT links into its pages, so rewriting only the start URL
// leaves the CSS, images and scripts pointing at nothing. Instead the worker
// listens on its own localhost:PORT and passes each connection through to the
// host, so every URL the site writes resolves the way it does on the host.

import net from "node:net";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackUrl(rawUrl) {
  try {
    return LOOPBACK_HOSTS.has(new URL(rawUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function defaultPort(url) {
  return url.protocol === "https:" ? 443 : 80;
}

export function createLocalhostForwarder({
  targetHost = "host.docker.internal",
  listenHosts = ["127.0.0.1", "::1"],
  log = (line) => process.stderr.write(`${line}\n`)
} = {}) {
  const servers = new Map(); // port -> Promise<net.Server[]>

  function listen(host, port) {
    return new Promise((resolve) => {
      const server = net.createServer((client) => {
        const upstream = net.connect({ host: targetHost, port });
        client.pipe(upstream).pipe(client);
        const end = () => { client.destroy(); upstream.destroy(); };
        client.on("error", end);
        upstream.on("error", end);
      });
      server.once("error", (error) => {
        // Something in the container already owns this port (or the address
        // family is missing); leave it be rather than fail the scan.
        log(`Not forwarding ${host}:${port}: ${error.code ?? error.message}`);
        resolve(null);
      });
      server.listen(port, host, () => resolve(server));
    });
  }

  return {
    // Starts forwarding the URL's port if it is on localhost. Returns whether
    // the URL is a localhost URL.
    async ensure(rawUrl) {
      if (!isLoopbackUrl(rawUrl)) {
        return false;
      }
      const url = new URL(rawUrl);
      const port = Number(url.port || defaultPort(url));
      if (!servers.has(port)) {
        servers.set(port, Promise.all(listenHosts.map((host) => listen(host, port))).then((list) => {
          if (list.some(Boolean)) {
            log(`Forwarding localhost:${port} to ${targetHost}:${port}`);
          }
          return list.filter(Boolean);
        }));
      }
      await servers.get(port);
      return true;
    },
    async close() {
      const all = (await Promise.all(servers.values())).flat();
      await Promise.all(all.map((server) => new Promise((resolve) => server.close(resolve))));
      servers.clear();
    }
  };
}
