import process from "node:process";

import { printMcpUsage, runMcpCommand } from "./mcp-command.js";
import { runReviewCommand } from "./review-command.js";

export function printCliUsage(output = process.stdout) {
  output.write(`Usage: wguide <command> [options]

Commands:
  mcp     Start the WCAG-Guide MCP server over stdio
  review  Check a run's fixes by eye, a few at a time, with a vision model

Run "wguide mcp --help" for MCP-specific options.
`);
}

export async function runCli(argv, dependencies = {}) {
  const output = dependencies.stdout ?? process.stdout;
  const [command, ...rest] = argv;

  if (!command || command === "--help" || command === "-h") {
    printCliUsage(output);
    return 0;
  }

  if (command === "mcp") {
    return runMcpCommand(rest, dependencies);
  }

  if (command === "review") {
    return runReviewCommand(rest, dependencies);
  }

  if (command === "help" && rest[0] === "mcp") {
    printMcpUsage(output);
    return 0;
  }

  throw new Error(`Unknown command: ${command}`);
}
