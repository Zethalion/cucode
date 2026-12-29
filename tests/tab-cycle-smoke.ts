// Slash-command Tab completion: consecutive Tabs must walk the matches in
// alphabetical order and wrap around (round trip). Drives the real TUI.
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
const PORT = 43213;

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
    if (req.method !== "POST") return new Response("{}", { status: 200 });
    const body = await req.json().catch(() => ({}));
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"tab cycle"}}]}', "data: [DONE]\n"]);
    }
    return sse(['data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}', "data: [DONE]\n"]);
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
const clean = (text: string) =>
  text
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z@]/g, "");

let fails = 0;
// Only what the terminal printed since the last step: the redrawn input row
// lives there, and older frames must not leak into the assertion.
async function step(label: string, keys: string, expect: string[], forbid: string[] = []): Promise<void> {
  const mark = output.length;
  proc.terminal!.write(keys);
  await wait(180);
  const frame = clean(output.slice(mark));
  const ok = expect.every((s) => frame.includes(s)) && forbid.every((s) => !frame.includes(s));
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}`);
  if (!ok) {
    fails += 1;
    console.log("  frame:", JSON.stringify(frame.slice(-220)));
  }
}

const backspaces = (n: number) => "\x7f".repeat(n);

// Let the app finish its startup render first: keystrokes sent before the
// first frame lands are buffered and show up in a later step's diff instead.
await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser into the code composer
await wait(300);

// 1. Empty prefix: the first Tab picks the alphabetically first command.
await step('"/" + Tab -> /actions (alphabetically first)', "/", ["/"]);
await step("Tab on empty prefix", "\t", ["/actions"]);
await step("clear", backspaces(20), []);

// 2. Partial prefix: Tab completes to the first match; further Tabs cycle and wrap.
// Current command list sorts mode, model, models.
await step('"/mo" + Tab -> /mode', "/mo\t", ["/mode"], ["/model"]);
await step("second Tab -> /model (next alphabetically)", "\t", ["/model"]);
await step("third Tab -> /models", "\t", ["/models"]);
await step("fourth Tab wraps back to /mode (round trip)", "\t", ["/mode"], ["/model"]);
await step("clear", backspaces(20), []);

// 3. Prefix collision (the old bug): "compact" is itself a command and a
// prefix of "compactcfg"; the cycle must still round trip between them.
// The first Tab lands on /compact itself: the text is unchanged, so the
// render diff prints nothing and only the absence of /compactcfg is provable.
await step('"/compact" + Tab -> /compact (unchanged)', "/compact\t", [], ["/compactcfg"]);
await step("second Tab -> /compactcfg", "\t", ["/compactcfg"]);
await step("third Tab wraps back to /compact (was stuck before)", "\t", ["/compact"], ["/compactcfg"]);

// Clear the input first: "/quit" typed after a completed command would
// otherwise join it ("/compact/quit"), never quit, and hang this test.
proc.terminal!.write(backspaces(20) + "/quit\r");
await Promise.race([proc.exited, wait(5000).then(() => proc.kill())]);
server.stop();
console.log(fails === 0 ? "ALL PASS" : `${fails} FAILURES`);
process.exit(fails === 0 ? 0 : 1);

export {};
