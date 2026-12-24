// wguide review: compare before-and-after pictures of a run's fixes, a few
// at a time, with a reviewer that can see and has no tools.
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { runPacketReview } from "../review/packet-review.js";
import { runVisualReview } from "../review/visual-review.js";

export const REVIEW_USAGE = `Usage: wguide review --run <scan_run_id> [options]

Compares the picture of each problem a scan no longer found with the
picture of the same place now, a few at a time. Each verdict is saved to
<out>/<run>/verdicts.jsonl as it is made; run it again to continue.

With --manual it looks instead at the pictures a scan took for the manual
checks (scan_options.review_packets): focus, 320-pixel width, alt text and
what a screen reader would say, on sample pages. The app keeps those verdicts; run it again to continue.

Options:
  --run <id>          Scan run to review (required)
  --batch <n>         How many to review this call (default 5)
  --reviewer <name>   pi (default), claude, or a command that takes image
                      paths then the prompt as its last arguments
  --model <pattern>   Model for the pi or claude reviewer
  --manual            Look at the pictures for the manual checks
  --by <name>         With --manual: who the review is for
  --retry-unclear     With --manual: look again at what was unclear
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
    // read-only tool, for the pictures' own folder, and nothing else.
    const folders = [...new Set(images.map((image) => path.dirname(path.resolve(image))))];
    const listed = `${prompt}\n\nImages, in order:\n${images.map((image) => `- ${image}`).join("\n")}`;
    // The question comes before the options that take a list. Words in a
    // picture must not get it to open other files: dontAsk refuses whatever
    // is not allowed here, and the person's own allow rules are left out.
    return ["claude", ["-p", listed, "--tools", "Read", "--permission-mode", "dontAsk", "--setting-sources", "project", "--strict-mcp-config", "--allowedTools", folders.map((folder) => `Read(/${folder}/**)`).join(","), ...(model ? ["--model", model] : [])], { cwd: folders[0] }];
  }
  const [command, ...args] = name.split(" ").filter(Boolean);
  return [command, [...args, ...images, prompt]];
}

function run(command, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    // Four minutes is far more than one look takes; a hung reviewer ends.
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"], timeout: 240000 });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", (error) => reject(error.code === "ENOENT" ? new Error(`${command} is not installed here. Choose another with --reviewer, or have your agent use the MCP tool get_next_review_packet.`) : error));
    child.on("close", (code, signal) => (signal ? reject(new Error(`${command} took too long and was stopped.`)) : code === 0 ? resolve(out) : reject(new Error(`${command} exited ${code}: ${err.trim().split("\n").at(-1) ?? ""}`))));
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
      manual: { type: "boolean", default: false },
      by: { type: "string" },
      "retry-unclear": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help || !values.run) {
    stdout.write(REVIEW_USAGE);
    return values.help ? 0 : 2;
  }
  const reviewer = ({ images, prompt }) => run(...reviewerCommand(values.reviewer, { images, prompt, model: values.model }));
  if (values.manual) {
    const { summary } = await runPacketReview({
      api: values.api, runId: values.run, outDir: path.resolve(values.out), batch: Number.parseInt(values.batch, 10) || 5,
      reviewer, model: values.model ?? values.reviewer.split(" ")[0], recordedBy: values.by ?? null, retryUnclear: values["retry-unclear"]
    });
    stdout.write(`${summary}\n`);
    return 0;
  }
  const result = await runVisualReview({
    api: values.api,
    runId: values.run,
    outDir: path.resolve(values.out),
    batch: Number.parseInt(values.batch, 10) || 5,
    reviewer
  });
  stdout.write(`${result.summary}\nVerdicts: ${result.ledger}\n`);
  return 0;
}
