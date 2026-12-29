import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43220;
let lastBody: any = null;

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
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"reload test"}}]}', "data: [DONE]\n"]);
    }
    lastBody = body;
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"reload reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-reload-"));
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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("hello reload\r");
await wait(1000);
const waitFor = async (fn: () => boolean, ms = 6000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await wait(150);
  }
  return fn();
};
proc.terminal!.write("/reload\r");
await waitFor(() => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").includes("Reloaded config and settings"), 6000);
proc.terminal!.write("follow up\r");
await wait(1000);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const userMessages = (lastBody?.messages ?? [])
  .filter((message: any) => message.role === "user")
  .map((message: any) => message.content);

console.log("--- checks ---");
console.log("reload message shown:", clean.includes("Reloaded config and settings"));
console.log("session kept alive:", userMessages.includes("hello reload") && userMessages.includes("follow up"));
console.log("prior transcript retained:", clean.includes("hello reload"));
console.log("follow-up reply shown:", clean.includes("reload reply"));

rmSync(profile, { recursive: true, force: true });
