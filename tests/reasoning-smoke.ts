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
const PORT = 43203;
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
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"title"}}]}',
        "\n",
        "data: [DONE]\n",
      ]);
    }
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    lastBody = body;
    const userCount = (body.messages ?? []).filter((m: any) => m.role === "user").length;

    if (userCount <= 1) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"First answer"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"reasoning_content":"secret thought"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Second answer"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":80,"completion_tokens":5,"total_tokens":85}}',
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
    CUCODE_REASONING_IN_CONTEXT: "1",
    CUCODE_SHOW_REASONING: "1",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

proc.terminal!.write("first prompt\r");
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal!.write("second prompt\r");
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const assistantMessages = (lastBody?.messages ?? []).filter((m: any) => m.role === "assistant");
const hasReasoningContext = assistantMessages.some((m: any) =>
  String(m.reasoning_content ?? m.reasoning ?? m.thinking ?? "").includes("secret thought"),
);
console.log("last assistant messages:", JSON.stringify(assistantMessages, null, 2));
console.log("clean tail:", clean.slice(-1500));
console.log("--- checks ---");
console.log("reasoning in context:", hasReasoningContext);
console.log("reasoning shown:", clean.includes("secret thought"));
console.log("first answer shown:", clean.includes("First answer"));
console.log("second answer:", clean.includes("Second answer"));

export {};
