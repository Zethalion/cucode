// Shell subtask tab smoke: two backgrounded jobs get header tabs named after
// the task (not the `cd ... &&` boilerplate the agent wraps commands in, and
// not the raw command). Clicking a tab opens that job's own output pane —
// header line, full command, live output — and Esc closes the pane again.
// A job the user never opened retires its tab once the result has been
// delivered, while the inspected one keeps its tab.
export {};
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43293;
let requests = 0;

const toolCall = (index: number, id: string, name: string, args: string) =>
  `data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":${index},"id":"${id}","type":"function","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]}}]}`;

// Long enough that the click (at ~2.5s) lands while BOTH jobs still run:
// the inspected one must keep its tab, the uninspected one must retire after
// its result lands (~6.5s and ~10s).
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
      return new Response(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{"content":"shell tabs"}}]}\ndata: [DONE]\n\n',
        ),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    requests += 1;
    const lines =
      requests === 1
        ? [
            toolCall(0, "c1", "shell", '{"command":"echo A; sleep 6"}'),
            toolCall(1, "c2", "shell", '{"command":"sleep 9"}'),
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}',
            "data: [DONE]",
          ]
        : [
            'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":140,"completion_tokens":1,"total_tokens":141}}',
            "data: [DONE]",
          ];
    return new Response(encoder.encode(lines.join("\n") + "\n"), {
      headers: { "content-type": "text/event-stream" },
    });
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-shelltab-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-shelltab-ws-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
    // Background the tool shells almost immediately.
    CUCODE_SHELL_GRACE: "300",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Strip every CSI sequence, private-mode (?) ones included: the offsets in
// the cleaned text are then real terminal columns.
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
// The diff renderer only rewrites changed rows, so force a full redraw
// (resize) and sample everything after the last clear to read the screen.
const screenNow = async (): Promise<{ head: string; second: string; all: string }> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  const all = clean(output.slice(output.lastIndexOf("\x1b[2J")));
  const lines = all.split("\r\n");
  // Extended session view puts shell tabs on the second bar. Keep `head`
  // as the two tab rows so the existing assertions inspect both strips.
  return { head: lines.slice(0, 2).join("\r\n"), second: lines[1] ?? "", all };
};
// Click a shell tab by its label on the extended session bar (row 2).
const clickTab = async (label: string): Promise<boolean> => {
  const { second } = await screenNow();
  const at = second.indexOf(label);
  if (at < 0) return false;
  const col = at + 2;
  proc.terminal!.write(`\x1b[<0;${col};2M\x1b[<0;${col};2m`);
  await wait(400);
  return true;
};

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("go\r");
await wait(1500);

const first = await screenNow();
check("job tabs are named after the task", first.head.includes("echo A ×") && first.head.includes("sleep ×"), first.head);
check("no tab is named after the cd boilerplate", !first.head.includes("cd "), first.head);

check("clicking a job tab opens its pane", await clickTab("echo A"), "label not found in header");
const pane = await screenNow();
// The pane's hint line is unique to it (the monitor strip also names jobs as
// "shell 1 · echo A", so the header text alone cannot prove the pane is up).
check("the pane shows the job header", pane.all.includes("shell 1 · echo A ·"), pane.all.slice(0, 200));
check("the pane is on screen", pane.all.includes("Press Esc or click a session tab to go back"), pane.all.slice(0, 300));
check("the pane shows the full command", pane.all.includes("$ echo A; sleep 6"), pane.all.slice(0, 200));

await wait(9000); // both jobs finish and deliver their results
const after = await screenNow();
check("the pane shows the finished output", after.all.includes("exit 0"), pane.all.slice(0, 200));
check("uninspected job retires its tab", !after.head.includes("sleep ×"), after.head);
check("inspected job keeps its tab", after.head.includes("echo A ×"), after.head);

proc.terminal!.write("\x1b"); // Esc closes the pane
await wait(500);
const back = await screenNow();
check("Esc returns to the conversation", !back.all.includes("Press Esc or click a session tab to go back"), back.all.slice(0, 300));

// The strip's chip sweeps every finished subtask of the tab in one click.
const swept = await screenNow();
check("the strip offers a sweep chip", swept.all.includes("[ clear 1 completed ]"), swept.all.slice(-400));
// The full redraw positions rows absolutely (no newlines to count), so the
// chip's row comes from the fixed layout: status 30, input 29, strip (one job
// line + the summary row) 27-28. The chip starts at column 3.
const chipRow = 30 - 1 - 1 - 2 + 1;
proc.terminal!.write(`\x1b[<0;5;${chipRow}M\x1b[<0;5;${chipRow}m`);
await wait(600);
const cleared = await screenNow();
check("the chip clears the finished tab", !cleared.head.includes("echo A ×"), cleared.head);
check("the chip confirms", clean(output).includes("Cleared 1 completed shell"));

proc.terminal!.write("/quit\r");
// Never let a stuck child hang the suite: /quit should exit within a second.
await Promise.race([
  proc.exited,
  wait(8000).then(() => {
    if (proc.exitCode === null) {
      results.push("✗ cucode exited on /quit");
      process.exitCode = 1;
      proc.kill();
    }
  }),
]);
server.stop();

for (const line of results) console.log(line);
for (const f of failures) console.log(`  observed: ${f}`);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);
