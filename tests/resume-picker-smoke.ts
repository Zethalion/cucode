// Resume-picker smoke test: bare `--resume` opens the centered session
// picker instead of silently resuming the globally newest snapshot; Enter
// resumes the highlighted row, `/resume` (no arg) opens it again, and Esc
// closes it so the input box works normally afterwards.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43218;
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
    if (
      !tail.startsWith("You title coding-agent sessions") &&
      !tail.startsWith("Reply with the single character ok")
    ) {
      lastBody = body;
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"picker reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-picker-"));
const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function spawnSession(args: string[] = []) {
  let output = "";
  const proc = Bun.spawn(["bun", "src/main.ts", ...args], {
    cwd: process.cwd(),
    env,
    terminal: {
      cols: 100,
      rows: 30,
      data(_term, data) {
        output += data.toString();
      },
    },
  });
  return { proc, output: () => output };
}

// 1. A named session to resume later.
const first = spawnSession();
first.proc.terminal!.write("hello picker\r");
await wait(1200);
first.proc.terminal!.write("/session name picker-test\r");
await wait(300);
first.proc.terminal!.write("/quit\r");
await first.proc.exited;

// 2. Bare --resume must open the picker, Enter resumes the row, /resume
//    reopens it, Esc closes it, and the next message sends normally.
const second = spawnSession(["--resume"]);
await wait(500);
second.proc.terminal!.write("\r"); // Enter: resume the highlighted row
await wait(400);
second.proc.terminal!.write("/resume\r"); // reopen the picker
await wait(300);
second.proc.terminal!.write("\x1b"); // Esc: close it again
await wait(200);
second.proc.terminal!.write("follow up\r");
await wait(1200);
second.proc.terminal!.write("/quit\r");
await second.proc.exited;
server.stop();

const clean = second.output().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const popupOpens = (clean.match(/resume session \(\d+\)/g) ?? []).length;
const userContents = (lastBody?.messages ?? [])
  .filter((message: any) => message.role === "user")
  .map((message: any) => message.content);

console.log("--- checks ---");
console.log("bare --resume opens picker:", popupOpens >= 1);
console.log("picker lists the session name:", clean.includes("picker-test"));
console.log("picker help row shown:", clean.includes("Enter resume"));
console.log("Enter resumes:", clean.includes("Resumed session"));
console.log("/resume reopens picker:", popupOpens >= 2);
console.log("Esc closes picker:", clean.includes("picker reply"));
console.log("prior message restored:", userContents.includes("hello picker"));
console.log("post-Esc message sent:", userContents.includes("follow up"));

rmSync(profile, { recursive: true, force: true });
