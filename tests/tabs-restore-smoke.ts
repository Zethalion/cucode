// Per-folder tab restore smoke: the tabs left open in a folder come back
// when cucode starts there again (each with its own conversation), while a
// different folder still starts with a single fresh tab. The mock provider
// answers with "reply-N", so each tab's restored conversation is identifiable.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43283;

let requestCount = 0;
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.text();
    // The auto-titler's request must not consume a reply number: answer it
    // with a fixed title so the transcript keeps the identifiable reply-N.
    if (body.includes("title coding-agent sessions")) {
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{"content":"mock title"}}]}\n\n',
            ),
          );
          c.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
            ),
          );
          c.enqueue(encoder.encode("data: [DONE]\n\n"));
          c.close();
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      });
    }
    // Capacity probing asks a fixed one-character question; it must not consume
    // a reply number either, or the transcript's reply-N stops matching the
    // conversation the test wrote.
    if (body.includes("Reply with the single character ok")) {
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n'));
          c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'));
          c.enqueue(encoder.encode("data: [DONE]\n\n"));
          c.close();
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      });
    }
    requestCount += 1;
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(
          encoder.encode(
            `data: {"choices":[{"index":0,"delta":{"content":"reply-${requestCount}"}}]}\n\n`,
          ),
        );
        c.enqueue(
          encoder.encode(
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}\n\n',
          ),
        );
        c.enqueue(encoder.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-tabs-restore-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-tabs-restore-ws-"));
const other = mkdtempSync(join(tmpdir(), "cucode-tabs-restore-other-"));
const main = join(process.cwd(), "src", "main.ts");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Strip every escape form the app emits: CSI (including private-mode `?`
// and spaced params like `1 q`) and OSC (`]12;#FFFFFF BEL`). A regex that
// only knows plain `\x1b[<digits;>letter` leaves the startup frame's cursor
// and title sequences visible, shifting every column we measure off the
// header row.
const stripAnsi = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;? ]*[A-Za-z]/g, "");
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};

const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
  CUCODE_SHELL: "bash",
};

function spawn(cwd: string) {
  let output = "";
  const proc = Bun.spawn(["bun", main], {
    cwd,
    env,
    terminal: {
      cols: 100,
      rows: 30,
      data(_t, d) {
        output += d.toString();
      },
    },
  });
  return { proc, get output() { return output; } };
}

// The most recently redrawn header row (row 1), plain. The header is written
// either through the row-1 update sequence or a home + rewrite; the line
// always ends at the first erase-to-EOL.
function lastHeader(raw: string): string {
  const a = raw.lastIndexOf("\x1b[1;1H\x1b[K");
  const b = raw.lastIndexOf("\x1b[H");
  const idx = Math.max(a, b);
  if (idx < 0) return "";
  const start = a === idx ? idx + 10 : idx + 3;
  const rest = raw.slice(start);
  const end = rest.indexOf("\x1b[K");
  return stripAnsi(end < 0 ? rest : rest.slice(0, end));
}
const closeCols = (header: string): number[] => {
  const cols: number[] = [];
  for (let i = 0; i < header.length; i += 1) {
    if (header[i] === "×") cols.push(i + 1);
  }
  return cols;
};
const bodyCol = (closeCol: number) => closeCol - 4;
const click = (x: number) => `\x1b[<0;${x};1M\x1b[<0;${x};1m`;

// --- run 1: two tabs, each with its own conversation ---
{
  const run = spawn(workspace);
  await wait(1200);
  run.proc.terminal!.write("first question\r");
  await wait(900);
  run.proc.terminal!.write("/new\r");
  await wait(500);
  run.proc.terminal!.write("second question\r");
  await wait(900);
  const twoTabs = closeCols(lastHeader(run.output)).length === 2;
  check("run 1 opens two tabs", twoTabs);
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;
}

// --- run 2: same folder: choosing Code restores both tabs, conversations intact ---
{
  const run = spawn(workspace);
  await wait(800);
  run.proc.terminal!.write("\r"); // Enter: choose the highlighted Code mode
  await wait(1200);
  const header = lastHeader(run.output);
  const cols = closeCols(header);
  check("both tabs restored in the same folder", cols.length === 2);
  // The active tab was the second one: its conversation shows without any
  // clicking, and the first tab's does not.
  const clean = stripAnsi(run.output);
  check("active tab is the one that was active", clean.includes("reply-2"));
  check("inactive tab's conversation hidden", !clean.includes("reply-1"));
  // Click the first tab: its conversation comes back.
  run.proc.terminal!.write(click(bodyCol(cols[0])));
  await wait(600);
  check("first tab's conversation restored on click", stripAnsi(run.output).includes("reply-1"));
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;
}

// --- run 3: a different folder starts fresh (layout is per folder) ---
{
  const run = spawn(other);
  await wait(800);
  run.proc.terminal!.write("\r"); // Enter: choose Code
  await wait(800);
  check("other folder starts with one tab", closeCols(lastHeader(run.output)).length === 1);
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;
}

// --- run 4: /quit typed over the unanswered chooser keeps the saved strip ---
{
  const run = spawn(workspace);
  await wait(800);
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;
}
{
  const run = spawn(workspace);
  await wait(800);
  run.proc.terminal!.write("\r"); // Enter: choose Code
  await wait(1200);
  check("chooser /quit preserves saved tabs", closeCols(lastHeader(run.output)).length === 2);
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;
}

server.stop(true);
for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(workspace, { recursive: true, force: true });
rmSync(other, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
