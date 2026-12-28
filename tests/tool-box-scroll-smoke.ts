// Finished collapsed tool-box smoke: a read_file result longer than the
// capped preview stays inside a ten-row box with static first rows and no
// inline scrollbar; a wheel notch over it scrolls the transcript instead of
// moving the box's window.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43235;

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
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const hasTool = (body.messages ?? []).some((message: any) => message.role === "tool");
    if (!hasTool) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_read","type":"function","function":{"name":"read_file","arguments":""}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"big.txt\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Read complete."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":180,"completion_tokens":8,"total_tokens":188}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-box-scroll-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-box-scroll-profile-"));
writeFileSync(
  join(workspace, "big.txt"),
  Array.from({ length: 24 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
);

let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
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
/** Replay cursor-position escapes and wraps to find the screen row of `needle`. */
function screenRow(stream: string, needle: string, cols = 100): number {
  const at = stream.lastIndexOf(needle);
  if (at < 0) return -1;
  let row = 1;
  let col = 1;
  for (let i = 0; i < at; ) {
    if (stream.startsWith("\x1b", i)) {
      const move = /^\x1b\[(\d+)?(?:;(\d+)?)?H/.exec(stream.slice(i));
      if (move) {
        row = move[1] ? Number(move[1]) : 1;
        col = move[2] ? Number(move[2]) : 1;
        i += move[0].length;
        continue;
      }
      const skip = /^\x1b(\[[0-9;?]*[A-Za-z~])/.exec(stream.slice(i));
      i += skip ? skip[0].length : 1;
      continue;
    }
    const ch = stream[i];
    if (ch === "\n") { row += 1; col = 1; i += 1; continue; }
    if (ch === "\r") { col = 1; i += 1; continue; }
    col += 1;
    if (col > cols) { row += 1; col = 1; }
    i += 1;
  }
  return row;
}
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};

await wait(1200);
proc.terminal!.write("read big.txt\r");
await wait(2500);

const cleanScreen = stripAnsi(output);
check(
  "finished collapsed box caps output with expand hint",
  cleanScreen.includes("LMB expand") && cleanScreen.includes("line 1"),
);
check("finished collapsed box has no inner scroll hint", !cleanScreen.includes("wheel scroll"));
// The transcript scrollbar also draws `█`, so look for the inline box bar's
// band background to prove the finished box carries no right-edge scrollbar.
const inlineBar = /\x1b\[(97m█|90m│)\x1b\[48;5;17m/.test(output);
check("finished box shows no inline scrollbar", !inlineBar);

// Wheel over the box's footer hint row (inside its click region); the layout
// shifts with the extended session header, so derive the row from the stream.
const boxHintRow = screenRow(output, "LMB expand");
const baseline = output.length;
proc.terminal!.write(`\x1b[<65;5;${boxHintRow}M`);
await wait(300);
const afterScroll = stripAnsi(output.slice(baseline));
check("wheel down over finished box does not scroll inside it", !afterScroll.includes("line 9"));
check("box height stays capped after wheel", !afterScroll.includes("line 24"));

const baseline2 = output.length;
proc.terminal!.write(`\x1b[<64;5;${boxHintRow}M`);
await wait(300);
const afterUp = stripAnsi(output.slice(baseline2));
check("finished box still shows its first rows after wheel up", afterUp.length === 0 || afterUp.includes("line 1"));

proc.terminal!.write("\x03");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
;
rmSync(profile, { recursive: true, force: true });
