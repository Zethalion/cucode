import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43215;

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
      'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-popup-"));
writeFileSync(join(workspace, "map.ts"), "map\n");
writeFileSync(join(workspace, "moon.ts"), "moon\n");
writeFileSync(join(workspace, "readme.md"), "readme\n");

const profile = mkdtempSync(join(tmpdir(), "cucode-popup-profile-"));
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

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser into code mode
await wait(300);
proc.terminal!.write("@ma");
await wait(300);
const cleanMa = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const baseline = output.length;

proc.terminal!.write("\x7f");
await wait(200);
const afterBackspace = output.slice(baseline);
const cleanBackspace = afterBackspace.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const baseline2 = output.length;

proc.terminal!.write("\x1b");
await wait(200);
const afterEsc = output.slice(baseline2);
const cleanEsc = afterEsc.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

proc.terminal!.write("\r");
await wait(500);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("popup shown:", cleanMa.includes("@ files"));
console.log("map.ts listed:", cleanMa.includes("map.ts"));
console.log("backspace expanded matches:", cleanBackspace.includes("moon.ts"));
console.log("popup closed by Esc:", !cleanEsc.includes("@ files"));

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
