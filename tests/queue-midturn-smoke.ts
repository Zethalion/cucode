// Mid-turn queue injection: a message queued while a tool round is running
// must land in the SAME turn — the next API call sees it as a user message
// right after the tool results, not only after the turn ends.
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
const PORT = 43244;

let requestCount = 0;
let orderOk = false;

function sse(lines: string[]): Response {
  return new Response(encoder.encode(lines.join("\n") + "\n"), {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const messages = body.messages ?? [];
    // The session titler side-call fires after the first turn; it must not
    // count as a conversation request here.
    const tail = String(messages.at(-1)?.content ?? "");
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"titled"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":1,"total_tokens":11}}',
        "data: [DONE]",
      ]);
    }
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    requestCount += 1;

    if (requestCount === 1) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":"{\\"command\\":\\"sleep 2; echo hi\\"}"}}]}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
      ]);
    }

    // Request 2: the queued "midturn" user message must appear AFTER the
    // tool result within the same conversation.
    const toolIdx = messages.findLastIndex((m: any) => m.role === "tool");
    const userIdx = messages.findLastIndex(
      (m: any) => m.role === "user" && String(m.content).includes("midturn"),
    );
    orderOk = toolIdx >= 0 && userIdx > toolIdx;

    return sse([
      `data: {"choices":[{"index":0,"delta":{"content":"order=${orderOk}"}}]}`,
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
      "data: [DONE]",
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
    CUCODE_SHELL_GRACE: "5000",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, d) {
      output += d.toString();
    },
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

await wait(1200); // let startup attach terminal input first
proc.terminal!.write("run the sleeper\r");
await wait(500); // tool round in flight (sleep 2)
proc.terminal!.write("midturn\r"); // queued while busy
await wait(4000); // tool finishes, queue injected, second response lands

const finalClean = clean(output);
const injectedMidTurn = orderOk;
const modelSawIt = finalClean.includes("order=true");
const noSecondTurn = requestCount === 2; // injected mid-turn, not a new turn

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("queued msg injected after tool result:", injectedMidTurn);
console.log("model answered it in same turn:", modelSawIt);
console.log("no extra turn was started:", noSecondTurn);

export {};
process.exit(injectedMidTurn && modelSawIt && noSecondTurn ? 0 : 1);
