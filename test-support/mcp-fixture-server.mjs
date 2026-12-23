import { createServer } from "../src/app/create-server.js";
import { createMcpServer } from "../src/mcp/create-server.js";
import { HttpServiceClient } from "../src/mcp/http-service.js";
import { createService, fixedNow } from "./mcp-fixtures.js";

const options = process.env.MCP_FIXTURE_OPTIONS
  ? JSON.parse(process.env.MCP_FIXTURE_OPTIONS)
  : {};

// Through the app's HTTP API, as the real MCP server runs: a tool with no
// route, or no client method for one, fails here as it would for a person.
const { service } = createService(options);
const app = createServer({ service });
await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
app.unref();
const server = createMcpServer({
  service: new HttpServiceClient({ baseUrls: [`http://127.0.0.1:${app.address().port}`] }),
  now: () => fixedNow,
  logger(entry) {
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  }
});

try {
  await server.listen();
} catch (error) {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 1;
}
