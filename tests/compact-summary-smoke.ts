// Compaction summary box smoke: with compactShowSummary on (the default), a
// compaction shows the generated summary in the chat as a collapsible
// "compaction" box; with it off, only the token notice appears.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43289;
let compactCount = 0;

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
    const isCompaction = body.messages.some((m: any) => {
      const text = String(m.content ?? "");
      return text.includes("Conversation to compact") || text.includes("You are compacting");
    });
    const content = isCompaction
      ? `Summary number ${++compactCount}: the user tested compaction.`
      : "reply";
    return sse([
      `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(content)}}}]}`,
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-csum-profile-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_COMPACT_KEEP_TOKENS: "5",
    CUCODE_COMPACT_TRIGGER_PERCENT: "100",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};

await wait(1200);
proc.terminal!.write("first\r");
await wait(900);
proc.terminal!.write("second\r");
await wait(900);

// Off first: the compaction runs but shows no summary box.
proc.terminal!.write("/compactcfg summary off\r");
await wait(300);
proc.terminal!.write("/compact\r");
await wait(1500);
check("summary generated (off)", compactCount === 1);
check("off hides the summary box", !clean(output).includes("Summary number 1"));
check("token notice still shown", clean(output).includes("Compaction complete"));

// On: compact again (enough fresh messages to compact) and the box shows.
proc.terminal!.write("/compactcfg summary on\r");
await wait(300);
proc.terminal!.write("third\r");
await wait(900);
proc.terminal!.write("fourth\r");
await wait(900);
proc.terminal!.write("/compact\r");
await wait(1500);
const final = clean(output);
check("summary generated (on)", compactCount >= 2);
check("on shows the summary box", final.includes(`Summary number ${compactCount}`));
check("box labelled compaction", final.includes("compaction ·"));

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
