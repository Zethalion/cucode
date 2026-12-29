// Header tab strip smoke: session tabs appear/close, switching preserves
// per-tab input drafts, and a backgrounded shell job grows a subtask tab
// whose × kills the process (tab gone, notice shown, no result delivered).
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43256;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line + "\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

let requestCount = 0;
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"tabs test"}}]}', "data: [DONE]\n"]);
    }
    requestCount += 1;
    if (requestCount === 1) {
      // The prompt turn: start a long-running command so it backgrounds.
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":"{\\"command\\":\\"sleep 30\\"}"}}]}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
      "data: [DONE]",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-tabs-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-tabs-profile-"));
const main = join(process.cwd(), "src", "main.ts");

let output = "";
const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
    CUCODE_SHELL_GRACE: "1000",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, d) {
      output += d.toString();
    },
  },
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
let mark = 0;
const drawnSince = () => {
  const text = stripAnsi(output.slice(mark));
  mark = output.length;
  return text;
};

// The most recently redrawn header row (row 1), plain. The header is written
// either through the row-1 update sequence or a home + rewrite; the line
// always ends at the first erase-to-EOL.
function lastHeader(): { raw: string; plain: string } {
  const a = output.lastIndexOf("\x1b[1;1H\x1b[K");
  const b = output.lastIndexOf("\x1b[H");
  const idx = Math.max(a, b);
  if (idx < 0) return { raw: "", plain: "" };
  const start = a === idx ? idx + 10 : idx + 3;
  const rest = output.slice(start);
  const end = rest.indexOf("\x1b[K");
  const raw = end < 0 ? rest : rest.slice(0, end);
  return { raw, plain: stripAnsi(raw) };
}
// Force a full redraw when inspecting the second bar; incremental row updates
// are not guaranteed to include a row-2 escape in this smoke's output stream.
const screenRows = async (): Promise<string[]> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  const all = stripAnsi(output.slice(output.lastIndexOf("\x1b[2J")));
  return all.split("\r\n");
};
const closeCols = (header: string) =>
  [...header.matchAll(/×/g)].map((m) => (m.index ?? 0) + 1);
// × sits 2 cols right of the label's center; the label center is clickable.
const bodyCol = (closeCol: number) => closeCol - 4;
const click = (x: number, row = 1) => `\x1b[<0;${x};${row}M\x1b[<0;${x};${row}m`;

await wait(1500);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);

// 1) Startup: exactly one session tab with a close ×.
let header = lastHeader();
const oneTab = header.plain.includes("cucode") && closeCols(header.plain).length === 1;

// 2) /new opens a second tab (and makes it active).
proc.terminal!.write("/new\r");
await wait(600);
header = lastHeader();
const twoTabs = closeCols(header.plain).length === 2;

// 3) Type a draft in tab 2, switch to tab 1 (draft vanishes), switch back
// (draft returns): each tab keeps its own conversation and input.
const tab2Body = bodyCol(closeCols(header.plain)[1]);
const tab1Body = bodyCol(closeCols(header.plain)[0]);
proc.terminal!.write("draft2");
await wait(300);
drawnSince();
proc.terminal!.write(click(tab1Body));
await wait(400);
const draftHidden = !drawnSince().includes("draft2");
proc.terminal!.write(click(tab2Body));
await wait(400);
const draftBack = drawnSince().includes("draft2");

// 4) Click the second tab's ×: back to one tab.
const tab2Close = closeCols(lastHeader().plain)[1];
proc.terminal!.write(click(tab2Close));
await wait(500);
const closedBackToOne = closeCols(lastHeader().plain).length === 1;

// 5) A backgrounded shell job grows a subtask tab (spinner + task label). The
// label names the task, not the raw command: `sleep 30` becomes "sleep".
proc.terminal!.write("run the slow thing\r");
await wait(2200); // grace (1s) elapsed -> command backgrounded
const rows = await screenRows();
const subtaskTab = (rows[1] ?? "").includes("sleep ×");

// 6) The subtask × kills the job: tab gone, notice shown.
const subtaskClose = closeCols(rows[1] ?? "").at(-1)!;
proc.terminal!.write(click(subtaskClose, 2));
await wait(700);
const killedRows = await screenRows();
const killedTabGone = !(killedRows[1] ?? "").includes("sleep ×");
const killedNotice = stripAnsi(output).includes("Stopped shell");

proc.terminal!.write("\x03");
const exited = await Promise.race([
  proc.exited.then(() => true),
  wait(2000).then(() => false),
]);
if (!exited) {
  try {
    proc.terminal!.write("\x03");
  } catch {
    // already gone
  }
  await proc.exited;
}
server.stop(true);

const checks = {
  oneTab,
  twoTabs,
  draftHidden,
  draftBack,
  closedBackToOne,
  subtaskTab,
  killedTabGone,
  killedNotice,
};
console.log("--- checks ---");
for (const [name, ok] of Object.entries(checks)) console.log(`${name}:`, ok);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
