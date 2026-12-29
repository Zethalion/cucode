import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43221;

const REPLY =
  "Here is the plan.\n\n" +
  "Want me to proceed?\n" +
  "1. **Explore the workspace** — list files\n" +
  "2. **Run the tests** — bun test\n" +
  "3. **Stop here** — done";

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
    await req.json();
    return sse([
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: REPLY } }] })}`,
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":20,"total_tokens":70}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-sugg-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-sugg-profile-"));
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
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

proc.terminal!.write("go\r");
await wait(800);

// Popup appears above the input box with the numbered choices.
const afterReply = clean(output);
const popupShown = afterReply.includes("next steps");
const itemShown = afterReply.includes("▸ 1. Explore the workspace");

// Force a full repaint (a resize triggers one) so the bytes after the last
// screen erase are exactly the final frame. The transcript must show the
// prose only — the numbered choices belong to the popup, not both places.
proc.terminal!.resize(100, 29);
await wait(300);
proc.terminal!.resize(100, 30);
await wait(300);
const lastFrame = clean(output.slice(output.lastIndexOf("\x1b[2J")));
const noTranscriptDup =
  lastFrame.includes("Here is the plan.") && !lastFrame.includes("**Explore the workspace**");

// Layout: rows=30, input box 1 row, status 1 row -> popup occupies rows
// 20..28 (top border 20, then each choice as title + white detail subline:
// item1 21-22, item2 23-24, item3 25-26, bottom 27, hint 28). Click item 2's
// title row.
const baseline = output.length;
proc.terminal!.write("\x1b[<0;10;23M\x1b[<0;10;23m");
await wait(900);
const afterClick = clean(output.slice(baseline));
const clickedSent = afterClick.includes("user     › Run the tests — bun test");

// The second reply reopens the popup; Esc must close it.
await wait(300);
const baseline2 = output.length;
proc.terminal!.write("\x1b");
await wait(400);
const afterEsc = clean(output.slice(baseline2));
const escClosed = !afterEsc.includes("next steps");

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("popup shown:", popupShown);
console.log("items listed:", itemShown);
console.log("transcript shows prose only:", noTranscriptDup);
console.log("click sent suggestion:", clickedSent);
console.log("Esc closes popup:", escClosed);

const ok = popupShown && itemShown && noTranscriptDup && clickedSent && escClosed;
rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
