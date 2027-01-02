// The Diff layout setting end to end: Space cycles it in the config menu,
// Enter persists it, the transcript switches layout immediately (no new edit
// needed), and a restart keeps it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43214;
const TARGET = "tmp/diff-smoke.txt";

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

// One turn: an edit_file call, then a plain answer once the result is back.
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const hasTool = (body.messages ?? []).some((m: any) => m.role === "tool");
    if (!hasTool) {
      const args = JSON.stringify({ path: TARGET, old_string: "alpha\n", new_string: "ALPHA\n" });
      return sse([
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: "",
                tool_calls: [
                  { index: 0, id: "call_edit", type: "function", function: { name: "edit_file", arguments: args } },
                ],
              },
            },
          ],
        })}\n`,
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n`,
        "data: [DONE]\n",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Edited."}}]}\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}\n',
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-config-diff-"));
const spawnCucode = () => {
  let output = "";
  const proc = Bun.spawn(["bun", "src/main.ts"], {
    cwd: process.cwd(),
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
  const clean = (text: string) =>
    text
      .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-9;?]*[A-Za-z@]/g, "");
  return {
    proc,
    // Only what the terminal printed since the last step: the redrawn rows
    // live there, and older frames must not leak into the assertion.
    async step(keys: string, ms = 250): Promise<string> {
      const mark = output.length;
      proc.terminal!.write(keys);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return clean(output.slice(mark));
    },
    screen: () => clean(output),
  };
};

let fails = 0;
function check(label: string, ok: boolean): void {
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}`);
  if (!ok) fails += 1;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Merged is the default: "- alpha" / "+ ALPHA" on their own lines.
writeFileSync(TARGET, "alpha\nbeta\ngamma\n", "utf8");
let app = spawnCucode();
await wait(1300);
await app.step("rename the first line\r", 2200);
const merged = app.screen();
check("merged diff drawn by default", merged.includes("- alpha") && merged.includes("+ ALPHA"));

// Config menu -> Context group -> Diff layout row -> Space -> Enter.
// About is the first tab now: three right arrows reach Context (index 3).
await app.step("\x1b", 350);
await app.step("\x1b[A", 200); // Up selects the submenu name bar.
for (let i = 0; i < 3; i += 1) await app.step("\x1b[C", 200);
await app.step("\x1b[B", 200); // Down leaves the name bar for the first field.
for (let i = 0; i < 7; i += 1) await app.step("\x1b[B", 200);
const menu = await app.step(" ", 250);
check("menu row cycles to side-by-side", menu.includes("side-by-side"));
const saved = await app.step("\r", 600);
check("config saved message", saved.includes("Config saved"));
// The transcript must switch layout on the spot: the merged prefixes are gone
// while both sides of the diff stay visible, side by side.
check(
  "side-by-side redrawn in chat without a new edit",
  saved.includes("ALPHA") && !saved.includes("+ ALPHA") && !saved.includes("- alpha"),
);

await app.step("/quit\r", 800);
await app.proc.exited;

const persisted = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("diffMode persisted to config.json", persisted.diffMode === "side-by-side");

// A fresh instance must render new edits in the saved layout.
writeFileSync(TARGET, "alpha\nbeta\ngamma\n", "utf8");
app = spawnCucode();
await wait(1300);
await app.step("rename the first line again\r", 2200);
const reloaded = app.screen();
check("survives a restart", reloaded.includes("ALPHA") && !reloaded.includes("+ ALPHA") && !reloaded.includes("- alpha"));
await app.step("/quit\r", 800);
await app.proc.exited;

server.stop();
rmSync(profile, { recursive: true, force: true });
rmSync(TARGET, { force: true });
console.log(fails === 0 ? "ALL PASS" : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);

export {};
