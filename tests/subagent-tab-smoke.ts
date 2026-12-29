// Subagent worker tab smoke: a delegated read task gets its own yellow header
// tab on the extended session bar (after Chat and Stats), and clicking that tab
// opens the worker's own pane — the brief, the rounds, and what it read — while
// it is still running. The tab survives the report because the user watched it.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const encoder = new TextEncoder();
const PORT = 43341;
let workerRequests = 0;

const toolCall = (index: number, id: string, name: string, args: string) =>
  `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":${index},"id":"${id}","type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]}}]}`;

const sse = (lines: string[]) =>
  new Response(encoder.encode(lines.join("\n") + "\n"), {
    headers: { "content-type": "text/event-stream" },
  });

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    // Declared capacity: two conversations at once, so one worker slot exists
    // and the subagent tool is offered.
    if (req.method === "GET") {
      const path = new URL(req.url).pathname;
      if (path === "/metrics" || path === "/props") {
        return new Response(JSON.stringify({ batch_slots: 2 }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("[]", { headers: { "content-type": "application/json" } });
    }
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"worker tab"}}]}', "data: [DONE]"]);
    }
    if (tail.startsWith("survey the batch launcher")) {
      // The worker's own request: hold it open so the tab is live and clickable
      // mid-run, then answer with its report.
      workerRequests += 1;
      await new Promise((resolve) => setTimeout(resolve, 4000));
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"Report: the launcher is run-nemochonk-batch2.bat"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":12,"total_tokens":132}}',
        "data: [DONE]",
      ]);
    }
    // The main thread's turn: delegate, then wrap up after the report lands.
    if (workerRequests > 0) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"done"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":160,"completion_tokens":2,"total_tokens":162}}',
        "data: [DONE]",
      ]);
    }
    return sse([
      toolCall(0, "c1", "subagent", '{"task":"survey the batch launcher in this repo","scope":".","maxSteps":2}'),
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}',
      "data: [DONE]",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-wtab-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-wtab-ws-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "8192",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const results: string[] = [];
const failures: string[] = [];
const check = (name: string, pass: boolean, observed = "") => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) {
    process.exitCode = 1;
    failures.push(`${name}\n    ${observed}`);
  }
};
// The diff renderer rewrites single rows with cursor-position escapes, so a
// full redraw is forced with a resize and the newest frame is taken from the
// last row-1 repaint ("cucode ") onward. Rows may arrive joined in that
// segment; the second bar is located by its "Chat" anchor instead of by line.
const frameNow = async () => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(350);
  // The last stretch of raw output holds the newest full repaint (the resize
  // above forced one) plus any later single-row updates. The second bar is
  // located by its "Chat" anchor, not by line splitting: the diff renderer
  // joins rows in that segment.
  const rawSeg = output.slice(-9_000);
  const seg = clean(rawSeg);
  const chatAt = seg.lastIndexOf("Chat");
  const bar = chatAt >= 0 ? seg.slice(chatAt, chatAt + 220) : "";
  // The raw slice of the second bar: from the "Stats" anchor to the worker
  // label, where the band colour would have to appear.
  const statsRawAt = rawSeg.lastIndexOf("Stats");
  const labelRawAt = rawSeg.lastIndexOf("survey the batch l");
  const rawBar = statsRawAt >= 0 && labelRawAt > statsRawAt ? rawSeg.slice(statsRawAt, labelRawAt + 30) : "";
  return {
    seg,
    bar,
    rawBar,
    // Screen column of a label on the second bar: "Chat" sits at column 2 of
    // that row (one leading space), so its offset in the bar slice + 2 is x.
    colOf: (label: string) => {
      const at = bar.indexOf(label);
      return at < 0 ? -1 : at + 2;
    },
  };
};
const clickBarTab = async (label: string): Promise<boolean> => {
  const f = await frameNow();
  const col = f.colOf(label);
  if (col < 0) return false;
  proc.terminal!.write(`\x1b[<0;${col + 1};2M\x1b[<0;${col + 1};2m`);
  await wait(400);
  return true;
};

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("delegate a read task\r");

// The delegation lands within ~2s; the worker then runs for ~4s. Sample the
// strip while it is still working.
await wait(2600);
const live = await frameNow();
check("the worker gets a tab named after its brief", live.bar.includes("survey the batch l"), live.bar.slice(0, 120));
check("the worker tab is a yellow band", /48;5;226/.test(live.rawBar), live.rawBar.slice(0, 200));

check("clicking the worker tab opens its pane", await clickBarTab("survey the batch l"), "label not found on the bar");
const pane = await frameNow();
check("the pane shows the worker's header", pane.seg.includes("subagent 1 · survey the batch l"), pane.seg.slice(0, 300));
check("the pane shows the brief", pane.seg.includes("survey the batch launcher in this repo"), pane.seg.slice(0, 300));
check("the pane is a real pane", pane.seg.includes("go back to the conversation"), pane.seg.slice(0, 300));

await wait(6000); // the report lands and the turn finishes
const after = await frameNow();
check("the pane shows the worker's report", after.seg.includes("the launcher is run-nemochonk-batch2.bat"), after.seg.slice(0, 400));
check("the watched worker keeps its tab after finishing", after.bar.includes("survey the batch l"), after.bar.slice(0, 120));

proc.terminal!.write("/quit\r");
await Promise.race([proc.exited, wait(5000).then(() => proc.kill())]);
server.stop(true);

for (const line of results) console.log(line);
for (const f of failures) console.log(`\n${f}`);
rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
process.exit(failures.length ? 1 : 0);
