// wguide review: compare before-and-after pictures of a run's fixes, a few
// at a time, with a reviewer that can see and has no tools.
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { runVisualReview } from "../review/visual-review.js";

export const REVIEW_USAGE = `Usage: wguide review --run <scan_run_id> [options]

Compares the picture of each problem a scan no longer found with the
picture of the same place now, a few at a time. Each verdict is saved to
<out>/<run>/verdicts.jsonl as it is made; run it again to continue.

Options:
  --run <id>          Scan run to review (required)
  --batch <n>         How many to review this call (default 5)
  --reviewer <name>   pi (default), claude, or a command that takes image
                      paths then the prompt as its last arguments
  --model <pattern>   Model for the pi or claude reviewer
  --api <url>         WCAG-Guide app (default http://127.0.0.1:8080)
  --out <dir>         Where verdicts and pictures go (default .wcag-guide/review)
`;

// Each reviewer gets the pictures and the question, and no tools: it can
// only look and answer, so a tool-call gate such as pi-guru has nothing to
// hold, and nothing needs to be switched off for it.
export function reviewerCommand(name, { images, prompt, model }) {
  if (name === "pi") {
    return ["pi", ["-p", "--no-tools", "--no-session", "--no-context-files", ...(model ? ["--model", model] : []), ...images.map((image) => `@${image}`), prompt]];
  }
  if (name === "claude") {
    // Claude Code reads images through its Read tool, so it gets that one
    // read-only tool and nothing else.
    const listed = `${prompt}\n\nImages, in order:\n${images.map((image) => `- ${image}`).join("\n")}`;
    return ["claude", ["-p", "--tools", "Read", "--allowedTools", "Read", ...(model ? ["--model", model] : []), listed]];
  }
  const [command, ...args] = name.split(" ").filter(Boolean);
  return [command, [...args, ...images, prompt]];
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} exited ${code}: ${err.trim().split("\n").at(-1) ?? ""}`))));
  });
}

export async function runReviewCommand(argv, { stdout = process.stdout } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string" },
      batch: { type: "string", default: "5" },
      reviewer: { type: "string", default: "pi" },
      model: { type: "string" },
      api: { type: "string", default: process.env.WCAG_GUIDE_URL ?? "http://127.0.0.1:8080" },
      out: { type: "string", default: path.join(".wcag-guide", "review") },
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help || !values.run) {
    stdout.write(REVIEW_USAGE);
    return values.help ? 0 : 2;
  }
  const result = await runVisualReview({
    api: values.api,
    runId: values.run,
    outDir: path.resolve(values.out),
    batch: Number.parseInt(values.batch, 10) || 5,
    reviewer: ({ images, prompt }) => run(...reviewerCommand(values.reviewer, { images, prompt, model: values.model }))
  });
  stdout.write(`${result.summary}\nVerdicts: ${result.ledger}\n`);
  return 0;
}
