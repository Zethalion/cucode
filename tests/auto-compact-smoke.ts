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
const PORT = 43209;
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

    const content = isCompaction ? "Summary: keep the live-test direction." : "reply";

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
    // A window small enough that the trigger is real rather than nominal:
    // at 2% of 4,096 the edge sits at 81 tokens, above what two short prompts
    // estimate in a clean settings home, so the auto path used to never fire
    // and every check below printed "false" without failing anything.
    CUCODE_MAX_CONTEXT: "512",
    CUCODE_CONTEXT_RESERVE: "64",
    CUCODE_COMPACT_TRIGGER_PERCENT: "2",
    CUCODE_COMPACT_KEEP_TOKENS: "5",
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
const waitFor = async (predicate: () => boolean, timeoutMs = 5000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(50);
  }
  return false;
};

await waitFor(() => output.includes("choose a mode"));
proc.terminal!.write("first prompt\r");
await waitFor(() => requests.some((body) =>
  (body.messages ?? []).some((m: any) => String(m.content ?? "") === "first prompt"),
));
await wait(1000);
proc.terminal!.write("second prompt\r");
await wait(1200);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const compactionRequests = requests.filter((body) =>
  body.messages.some((m: any) => {
    const text = String(m.content ?? "");
    return text.includes("Conversation to compact") || text.includes("You are compacting");
  }),
).length;

// Same trap as compact-smoke: the auto-titler's request is the newest one in
// the log, and it never carries the summary system message.
const isTitler = (body: any) =>
  body.messages.some((m: any) => String(m.content ?? "").includes("title coding-agent sessions"));
// Turn-end compaction is a summarizer request, not a chat request, and it is
// often the newest non-titler entry after the last reply; skip it too when
// looking for the next chat request that should carry the summary.
const isCompaction = (body: any) =>
  body.messages.some((m: any) => {
    const text = String(m.content ?? "");
    return text.includes("Conversation to compact") || text.includes("You are compacting");
  });
const lastBody = [...requests].reverse().find((body) => !isTitler(body) && !isCompaction(body));
const hasSummarySystem = (lastBody?.messages ?? []).some(
  (m: any) => m.role === "system" && String(m.content).includes("Earlier conversation summary"),
);
const noticeShown = clean.includes("Context compaction");

console.log("--- checks ---");
console.log("automatic compaction requests:", compactionRequests > 0);
console.log("summary system in next request:", hasSummarySystem);
console.log("compaction message shown:", noticeShown);

export {};
process.exit(compactionRequests > 0 && hasSummarySystem && noticeShown ? 0 : 1);
