// Exit behavior: /quit leaves the transcript on the main screen with a
// "session saved · cucode --resume <id>" footer, and that exact command line
// brings the session back on the next launch.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43210;
const REPLY = "Transcript survives exit.";

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch() {
    return sse([
      `data: {"choices":[{"index":0,"delta":{"content":"${REPLY}"}}]}\n`,
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-quit-"));
const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
  CUCODE_SHELL: "bash",
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function spawn(args: string[] = []) {
  let output = "";
  const proc = Bun.spawn(["bun", "src/main.ts", ...args], {
    cwd: process.cwd(),
    env,
    terminal: {
      cols: 100,
      rows: 30,
      data(_term, data) {
        output += data.toString();
      },
    },
  });
  return { proc, output: () => output };
}

function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

// --- run 1: short exchange, then /quit --------------------------------------
const first = spawn();
first.proc.terminal!.write("Say something about exiting.\r");
await wait(1500);
first.proc.terminal!.write("/quit\r");
await first.proc.exited;

const out1 = first.output();
const altExit = out1.lastIndexOf("\x1b[?1049l");
const afterAltExit = altExit >= 0 ? out1.slice(altExit + "\x1b[?1049l".length) : "";
const plain = stripAnsi(afterAltExit);

const footerMatch = plain.match(/session saved · cucode --resume ([0-9a-f-]{36})/);

console.log("--- checks ---");
console.log("left alternate screen:", altExit >= 0);
console.log("user prompt after alt exit:", plain.includes("Say something about exiting."));
console.log("assistant reply after alt exit:", plain.includes(REPLY));
console.log("resume footer after alt exit:", Boolean(footerMatch));

// --- run 2: relaunch with the footer's exact command ------------------------
let resumedOk = false;
let resumedNotice = false;
if (footerMatch) {
  const second = spawn(["--resume", footerMatch[1]]);
  await wait(800);
  second.proc.terminal!.write("/quit\r");
  await second.proc.exited;

  const out2 = stripAnsi(second.output());
  resumedOk = out2.includes(REPLY);
  resumedNotice = out2.includes("Resumed session");
}

console.log("--resume <id> restores transcript:", resumedOk);
console.log("--resume <id> confirms resume:", resumedNotice);

// --- run 3: bare -r opens the picker; Enter on the empty input resumes ----
// Run 2 re-saved the same session, so the highlighted row is the run-1 transcript.
const third = spawn(["-r"]);
await wait(800);
third.proc.terminal!.write("\r"); // confirm the highlighted row
await wait(400);
third.proc.terminal!.write("/quit\r");
await third.proc.exited;

const out3 = stripAnsi(third.output());
console.log("bare -r restores latest transcript:", out3.includes(REPLY));
console.log("bare -r confirms resume:", out3.includes("Resumed session"));

// --- run 4: typing /quit at the picker runs the command instead of resuming
const fourth = spawn(["-r"]);
await wait(800);
fourth.proc.terminal!.write("/quit\r");
const fourthExited = await Promise.race([
  fourth.proc.exited.then(() => true),
  wait(8000).then(() => false),
]);
if (!fourthExited) fourth.proc.kill();
console.log("typing /quit exits the picker:", fourthExited);

server.stop();
rmSync(profile, { recursive: true, force: true });
