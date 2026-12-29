import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43217;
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
    // Session titler and startup capacity probe are side calls; neither is a
    // prompt request.
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (
      !tail.startsWith("You title coding-agent sessions") &&
      !tail.startsWith("Reply with the single character ok")
    ) {
      lastBody = body;
    }
  const lastUser = (body.messages ?? [])
    .filter((m: any) => m.role === "user")
    .pop();
  // The first answer offers numbered choices: the offer-framed list becomes
  // the next-steps popup, which the resume below must bring back live.
  const content =
    String(lastUser?.content ?? "") === "hello session"
      ? "session reply\n\nWant me to continue?\n1. Keep going - inspect the result\n2. Commit - the fix is tested"
      : "session reply";
    return sse([
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}`,
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-session-"));
const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function spawnSession() {
  let output = "";
  const proc = Bun.spawn(["bun", "src/main.ts"], {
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

const first = spawnSession();
first.proc.terminal!.write("hello session\r");
await wait(1200);
first.proc.terminal!.write("/session name session-test\r");
await wait(300);
first.proc.terminal!.write("/quit\r");
await first.proc.exited;

const second = spawnSession();
second.proc.terminal!.write("/resume session-test\r");
await wait(400);
second.proc.terminal!.write("follow up\r");
await wait(1200);
second.proc.terminal!.write("/quit\r");
await second.proc.exited;
server.stop();

const sessionDir = join(profile, ".cucode", "sessions");
const sessionFiles = existsSync(sessionDir)
  ? readdirSync(sessionDir).filter((name) => name.endsWith(".json"))
  : [];
const logFiles = existsSync(sessionDir)
  ? readdirSync(sessionDir).filter((name) => name.endsWith(".log"))
  : [];
const log = logFiles.length
  ? logFiles.map((name) => readFileSync(join(sessionDir, name), "utf8")).join("\n")
  : "";

const cleanFirst = first.output().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const cleanSecond = second.output().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const messages = lastBody?.messages ?? [];
const userContents = messages
  .filter((message: any) => message.role === "user")
  .map((message: any) => message.content);

console.log("--- checks ---");
console.log("session file saved:", sessionFiles.length > 0);
console.log("session log saved:", logFiles.length > 0);
console.log("session log has prompt:", log.includes("prompt"));
console.log("resume message shown:", cleanSecond.includes("Resumed session"));
console.log("prior user message restored:", userContents.includes("hello session"));
console.log("follow-up sent:", userContents.includes("follow up"));
console.log("first session name shown:", cleanFirst.includes("session-test"));
// The popup was live when the first instance quit; the resumed second
// instance must paint it again without any new model turn.
console.log(
  "suggestion box restored on resume:",
  cleanSecond.includes("1. Keep going") &&
    cleanSecond.includes("2. Commit"),
);

rmSync(profile, { recursive: true, force: true });
