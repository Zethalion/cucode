import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// End-to-end guard for in-app text selection: with mouse capture on, a left
// press-drag-release over transcript rows highlights (inverse video) and only
// SELECTS - no clipboard copy. The right button copies: a plain right click
// copies the standing selection (which also proves the left drag left it
// standing), and a right drag selects+copies in one go. The confirmation
// appears on the status row, not in the chat transcript, and expires after ~4s.
const encoder = new TextEncoder();
const PORT = 43229;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const server = Bun.serve({
  port: PORT,
  async fetch() {
    return sse([
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"alpha\\nbeta\\ngamma"}}]}\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":6,"total_tokens":26}}\n',
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-selection-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-selection-profile-"));

let output = "";
const main = join(process.cwd(), "src", "main.ts");

const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
// Everything drawn since the current mark, as plain text.
let mark = 0;
const drawnSince = () => {
  const text = stripAnsi(output.slice(mark));
  mark = output.length;
  return text;
};

proc.terminal!.write("say the letters\r");
await wait(2500);
drawnSince();

// 1) LMB press-drag-release highlights and selects WITHOUT copying.
proc.terminal!.write("\x1b[<0;5;5M");
await wait(120);
proc.terminal!.write("\x1b[<32;30;6M");
await wait(120);
const highlightShown = output.includes("\x1b[7m");
proc.terminal!.write("\x1b[<0;30;6m");
await wait(400);
const lmbCopied = drawnSince().includes("Copied"); // must be false: LMB selects only

// 2) Plain RMB click copies the standing selection from step 1.
proc.terminal!.write("\x1b[<2;10;6M\x1b[<2;10;6m");
await wait(400);
const rmbRecopied = drawnSince().includes("Copied");

// The status note must expire and the plain status row return.
await wait(4300);
const expired = drawnSince();
const noteExpired = expired.includes("tok/s") && !expired.includes("Copied");

await wait(4300);
drawnSince();

// 3) Full RMB press-drag-release selects and copies on its own.
proc.terminal!.write("\x1b[<2;5;4M");
await wait(120);
proc.terminal!.write("\x1b[<34;30;5M");
await wait(120);
proc.terminal!.write("\x1b[<2;30;5m");
await wait(400);
const rmbDragCopied = drawnSince().includes("Copied");

// Copy notices must never enter the chat transcript: no "user     ›"/assistant
// rows were added for them (the transcript still ends at the reply).
const clean = stripAnsi(output);
const noticeInTranscript = /›\s*Copied|Copied .* to the clipboard/.test(clean);

proc.terminal!.write("\x03");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("inverse-video highlight drawn:", highlightShown);
console.log("LMB drag did NOT copy:", !lmbCopied);
console.log("RMB click copied standing selection:", rmbRecopied);
console.log("status note expired:", noteExpired);
console.log("RMB drag copied:", rmbDragCopied);
console.log("no copy notice inside transcript:", !noticeInTranscript);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(
  highlightShown &&
    !lmbCopied &&
    rmbRecopied &&
    noteExpired &&
    rmbDragCopied &&
    !noticeInTranscript
    ? 0
    : 1,
);
