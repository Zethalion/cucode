const encoder = new TextEncoder();
const PORT = 43208;
const requests: any[] = [];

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
    requests.push(body);

    const isCompaction = body.messages.some((m: any) => {
      const text = String(m.content ?? "");
      return text.includes("Conversation to compact") || text.includes("You are compacting");
    });

    const content = isCompaction
      ? "Summary: the user tested file reading and asked two prompts."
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

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_COMPACT_KEEP_TOKENS: "5",
    CUCODE_COMPACT_TRIGGER_PERCENT: "100",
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

proc.terminal!.write("first prompt\r");
await wait(1000);
proc.terminal!.write("second prompt\r");
await wait(1000);
proc.terminal!.write("/compact\r");
await wait(1200);
proc.terminal!.write("after compact\r");
await wait(1000);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const compactionRequest = requests.some((body) =>
  body.messages.some((m: any) => String(m.content ?? "").includes("Conversation to compact")),
);
const lastBody = requests[requests.length - 1];
const hasSummarySystem = (lastBody?.messages ?? []).some(
  (m: any) => m.role === "system" && String(m.content).includes("Earlier conversation summary"),
);
const hasAfterPrompt = (lastBody?.messages ?? []).some(
  (m: any) => m.role === "user" && String(m.content) === "after compact",
);

console.log("--- checks ---");
console.log("compaction request sent:", compactionRequest);
console.log("summary system message present:", hasSummarySystem);
console.log("after-compact prompt present:", hasAfterPrompt);
console.log("compaction message shown:", clean.includes("Compaction complete"));

export {};
