// Busy-path shell smoke: a backgrounded shell that finishes WHILE the model
// is still streaming must not land in the user queue. It waits in the tab's
// pending-shell list and is injected into the context at the next step
// boundary. The footer queue counter must never tick, and Shift+Up must not
// pull the tool result into the input box.
export {};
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
const PORT = 43265;

const userMessages: string[] = [];
let requestCount = 0;

function sse(lines: string[]): Response {
  return new Response(encoder.encode(lines.join("\n") + "\n"), {
    headers: { "content-type": "text/event-stream" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("x", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"shell busy"}}]}', "data: [DONE]\n"]);
    }
    for (const m of body.messages ?? []) {
      if (m.role === "user") userMessages.push(String(m.content ?? ""));
    }
    requestCount += 1;
    if (requestCount === 1) {
      // Ask for a slow command: backgrounds after the 1s grace, finishes ~2s.
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":"{\\"command\\":\\"sleep 2; echo late-output; echo line3; echo line4; echo line5; echo line6; echo line7; echo line8; echo line9; echo line10; echo line11; echo line12; echo line13; echo line14; echo line15; echo line16; echo line17; echo line18; echo line19; echo line20\\"}"}}]}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]",
      ]);
    }
    if (requestCount === 2) {
      // Hold the stream open ~2.5s: the shell lands (~2s) mid-turn.
      await new Promise((r) => setTimeout(r, 2500));
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"still streaming"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
        "data: [DONE]",
      ]);
    }
    // Third request: the boundary drain must have injected the shell result.
    const saw = userMessages.some((t) => t.includes("late-output"));
    return sse([
      `data: {"choices":[{"index":0,"delta":{"content":"saw=${saw ? "late" : "none"}"}}]}`,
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
    CUCODE_SHELL_GRACE: "1000",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const results: { name: string; pass: boolean }[] = [];
function check(name: string, pass: boolean): void {
  results.push({ name, pass });
  console.log(`${pass ? "✓" : "✗"} ${name}`);
}

try {
  await wait(1200);
  proc.terminal!.write("\r"); // dismiss the startup chooser
  await wait(300);
  proc.terminal!.write("run the slow thing\r");
  await wait(2600); // shell finished (~2s) while request 2 is still streaming
  const midClean = clean(output);
  check(
    "shell finished mid-turn as a capped box",
    midClean.includes("shell ·") && midClean.includes("echo line3"),
  );
  check("queue counter never ticked for tool result", !/·\s*queue \d/.test(midClean));

  proc.terminal!.write("\x1b[1;2A"); // Shift+Up: must fall through to history, not "recover" a tool result
  await wait(300);
  check("Shift+Up did not recover a shell result", !clean(output).includes("Recovered queued message"));

  await wait(2500); // turn ends, boundary drain, third request answers
  const finalClean = clean(output);
  check("shell result injected at boundary", finalClean.includes("late-output"));
  check(
    "busy-path shell result collapses into a capped box while turn streams",
    finalClean.includes("shell ·") && finalClean.includes("LMB expand ·"),
  );
  check("model saw the injected result", finalClean.includes("saw=late"));
} finally {
  // Shift+Up above filled the input box with the previous prompt, so "/quit"
  // typed on top of it would submit "run the slow thing/quit" as a chat prompt
  // and hang this test. Clear the input first (17 backspaces), then quit.
  proc.terminal!.write("\x7f".repeat(17) + "/quit\r");
  await Promise.race([proc.exited, wait(5000).then(() => proc.kill())]);
  server.stop(true);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
