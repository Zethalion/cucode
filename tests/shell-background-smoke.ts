// Background shell smoke: a command that outlives the foreground grace is
// moved to the background (the model is told so immediately), and its output
// is injected into the conversation when it finishes.
const encoder = new TextEncoder();
const PORT = 43243;

const toolResults: string[] = [];
const userMessages: string[] = [];
let requestCount = 0;
let backgroundedAt = 0;

function sse(lines: string[]): Response {
  return new Response(
    encoder.encode(lines.join("\n") + "\n"),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
  );
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    for (const m of body.messages ?? []) {
      if (m.role === "tool") toolResults.push(String(m.content ?? ""));
      if (m.role === "user") userMessages.push(String(m.content ?? ""));
    }
    requestCount += 1;
    if (requestCount === 1) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":"{\\"command\\":\\"sleep 3; echo late-output\\"}"}}]}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
      ]);
    }
    // Second request: the model must have been told the command was
    // backgrounded, and (for the delivery turn) must see the late output.
    const sawBackground = toolResults.some((t) => t.includes("moved to the background"));
    const sawOutput = userMessages.some((t) => t.includes("late-output"));
    return sse([
      `data: {"choices":[{"index":0,"delta":{"content":"bg=${sawBackground} out=${sawOutput}"}}]}`,
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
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
    CUCODE_SHELL_GRACE: "1000",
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
const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
// The diff renderer only rewrites changed rows, so force a full redraw
// (resize) and sample after the last clear to read the CURRENT screen.
const headerNow = async (): Promise<string> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  const screen = clean(output.slice(output.lastIndexOf("\x1b[2J")));
  return screen.split("\r\n")[0] ?? "";
};

proc.terminal!.write("run the slow thing\r");
await wait(1800); // grace (1s) elapsed, command backgrounded, turn finished
const afterGrace = clean(output);
const toldBackground = afterGrace.includes("moved to the background");
backgroundedAt = Date.now();
// The subtask tab is labelled with the task ("sleep"), never with the raw
// command or the `cd ... &&` boilerplate around it.
const tabWhileRunning = (await headerNow()).includes("sleep ×");

await wait(4000); // sleep 3 finished; output delivered as a new turn
const finalClean = clean(output);
const delivered = finalClean.includes("late-output");
const modelSawBoth = finalClean.includes("bg=true out=true");
// Nobody opened the tab to inspect it, so it retires itself once the result
// has been delivered into the conversation (an inspected tab would stay).
const tabRetiredAfterDelivery = !(await headerNow()).includes("sleep ×");

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("model told command was backgrounded:", toldBackground);
console.log("late output delivered into chat:", delivered);
console.log("model saw note + output:", modelSawBoth);
console.log("subtask tab labelled with the task while running:", tabWhileRunning);
console.log("uninspected tab retires after delivery:", tabRetiredAfterDelivery);

export {};
process.exit(
  toldBackground && delivered && modelSawBoth && tabWhileRunning && tabRetiredAfterDelivery ? 0 : 1,
);
