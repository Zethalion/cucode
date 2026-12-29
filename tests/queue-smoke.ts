// Queue behavior smoke: while a turn streams, added messages combine into
// ONE queued message, a strip above the input box keeps it visible, and
// shift-↑ moves it back into the input box for editing (and it re-queues as
// one message, delivered to the provider as a single prompt).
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
const PORT = 43201;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

function delayedSse(lines: string[], delayMs: number): Response {
  const stream = new ReadableStream({
    start(controller) {
      setTimeout(() => {
        for (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      }, delayMs);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

const lastUserTexts: string[] = [];

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const messages = body.messages ?? [];
    const tail = String(messages.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"queue test"}}]}', "data: [DONE]\n"]);
    }
    const lastUser = messages.filter((m: any) => m.role === "user").pop();
    const text = lastUser?.content ?? "";
    lastUserTexts.push(String(text));

    if (text.includes("first")) {
      return delayedSse(
        [
          'data: {"choices":[{"index":0,"delta":{"content":"first reply"}}]}',
          "\n",
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
          "\n",
          "data: [DONE]\n",
        ],
        800,
      );
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"second reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
      "\n",
      "data: [DONE]\n",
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

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("first\r"); // streaming until ~800ms
await wait(150);
proc.terminal!.write("second\r"); // queued
await wait(150);
proc.terminal!.write("third\r"); // merged into the same queued message
await wait(200);
proc.terminal!.write("\x1b[1;2A"); // shift-↑: move it back to the input box
await wait(200);
proc.terminal!.write("\r"); // re-queue the merged message (still streaming)
await wait(1500); // first reply lands, merged prompt is sent as one message
proc.terminal!.write("/quit\r");

await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
console.log("--- checks ---");
// Notices are deliberately short so they trail the readout instead of hiding
// the queue count; these strings must track the wording in main.ts.
const queuedNotice = clean.includes("Queued (1 pending)");
const mergedNotice = clean.includes("Added to queue");
const stripShown = clean.includes("queued") && clean.includes("shift-\u2191 to edit");
const recovered = clean.includes("Recovered queued message");
const deliveredAsOne = lastUserTexts.some(
  (t) => t.includes("second") && t.includes("third") && t.includes("\n"),
);
const secondReply = clean.includes("second reply");

console.log("queued notice:", queuedNotice);
console.log("merge notice:", mergedNotice);
console.log("queue strip above input:", stripShown);
console.log("shift-up recovered message:", recovered);
console.log("delivered as one combined prompt:", deliveredAsOne);
console.log("combined prompt answered:", secondReply);

export {};
process.exit(
  queuedNotice && mergedNotice && stripShown && recovered && deliveredAsOne && secondReply
    ? 0
    : 1,
);
