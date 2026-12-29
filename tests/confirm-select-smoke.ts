// Confirm-prompt selection smoke: the approval box shows the full command
// (wrapped); an LMB drag over that row must leave a standing selection that
// a plain RMB click copies ("Copied N characters" on the status row).
export {};
// Isolated settings home. A smoke that starts cucode in this folder without it
// restores the developer's own tab strip and session records from ~/.cucode,
// streams mock replies through them, and writes the result back over their
// history. CUCODE_HOME moves config, sessions, tabs, logs, memory and the PID
// registry together, so nothing the run does can touch a real session.
import { mkdtempSync as __mkHome, rmSync as __rmHome } from "node:fs";
import { tmpdir as __homeTmp } from "node:os";
import { join as __homeJoin } from "node:path";
const __SMOKE_HOME = __mkHome(__homeJoin(__homeTmp(), "cucode-smoke-home-"));
process.env.CUCODE_HOME = __SMOKE_HOME;
process.env.USERPROFILE = __SMOKE_HOME;
process.on("exit", () => {
  try {
    __rmHome(__SMOKE_HOME, { recursive: true, force: true });
  } catch {
    // A leftover temp home is the temp cleaner's problem, never the test's.
  }
});

const encoder = new TextEncoder();
const PORT = 43258;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line + "\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const LONG = "echo hello && echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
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
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"confirm select"}}]}', "data: [DONE]"]);
    }
    const hasTool = (body.messages ?? []).some((m: any) => m.role === "tool");
    if (!hasTool) {
      return sse([
        `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":"{\\"command\\":\\"${LONG}\\"}"}}]}}]}`,
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"done"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
      "data: [DONE]",
    ]);
  },
});

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL_MODE: "confirm",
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

// Locate the screen row whose latest paint shows the confirm prompt. Two
// framings exist: anchored row updates, and full repaints (home/clear + rows
// separated by erase-to-EOL + CRLF).
function confirmRow(): number {
  const needle = "Run shell command?";
  const latestAt = output.lastIndexOf(needle);
  if (latestAt >= 0) {
    const before = output.slice(0, latestAt);
    const moves = [...before.matchAll(/\x1b\[(\d+);1H/g)];
    if (moves.length) return Number(moves[moves.length - 1][1]);
  }
  let row = 0;
  const parts = output.split(/\x1b\[(\d+);1H\x1b\[K/);
  for (let i = 1; i + 1 < parts.length; i += 2) {
    if (stripAnsi(parts[i + 1]).includes(needle)) row = Number(parts[i]);
  }
  if (row > 0) return row;
  const at = output.lastIndexOf(needle);
  if (at < 0) return 0;
  const home = Math.max(output.lastIndexOf("\x1b[H", at), output.lastIndexOf("\x1b[2J", at));
  if (home < 0) return 0;
  const block = output.slice(home + 3, at);
  return 1 + (block.match(/\x1b\[K\r?\n/g) ?? []).length;
}

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("run it\r");
await wait(1200); // confirm prompt painted
const shown = stripAnsi(output).includes("Run shell command?");
const row = confirmRow();

// LMB press-drag-release across the command row, then a plain RMB click.
// (The "Copied" notice proves the drag left a standing selection.)
if (row > 0) {
  proc.terminal!.write(`\x1b[<0;3;${row}M`);
  await wait(120);
  proc.terminal!.write(`\x1b[<32;70;${row}M`);
  await wait(120);
  proc.terminal!.write(`\x1b[<0;70;${row}m`);
  await wait(300);
  proc.terminal!.write(`\x1b[<2;40;${row}M\x1b[<2;40;${row}m`);
  await wait(400);
  var copied = drawnSince().includes("Copied");
} else {
  var copied = false;
}

proc.terminal!.write("y\r");
await wait(800);
proc.terminal!.write("\x03");
const exited = await Promise.race([proc.exited.then(() => true), wait(2000).then(() => false)]);
if (!exited) {
  try {
    proc.terminal!.write("\x03");
  } catch {}
  await proc.exited;
}
server.stop(true);

const checks = { shown, rowFound: row > 0, copied };
console.log("--- checks ---");
for (const [name, ok] of Object.entries(checks)) console.log(`${name}:`, ok);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
