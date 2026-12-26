// ask_user smoke (bug 7): the model calls ask_user, cucode renders its own
// selectable popup (never the provider), and the answer - pick, digit, or
// dismissal - returns as the tool result on the wire. Three asks, three key
// paths, one session: arrows+Enter, a digit shortcut, and Esc.
export {};
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43291;

const ASKS = [
  { question: "Which colour?", options: ["Red", "Green", "Blue"], expect: "User answered: Green" },
  { question: "Ship it?", options: ["Yes", "No"], expect: "User answered: Yes" },
  { question: "Retry anyway?", options: ["A", "B"], expect: "dismissed" },
];

const bodies: string[] = [];
const answers: Record<string, string> = {}; // question -> tool-result text the model saw
let requestCount = 0;
let continuations = 0; // answer-carrying requests the model has received
let askPhase = 0; // which ask the next matching user prompt drives

const toolCallStream = (index: number) => {
  const args = JSON.stringify({ question: ASKS[index].question, options: ASKS[index].options });
  const call = { index: 0, id: `ask${index}`, function: { name: "ask_user", arguments: args } };
  return new ReadableStream({
    async start(c) {
      c.enqueue(encoder.encode(`data: {"choices":[{"index":0,"delta":{"tool_calls":[${JSON.stringify(call)}]}}]}\n\n`));
      await Bun.sleep(80);
      c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n'));
      c.enqueue(encoder.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
};

const textStream = (text: string) =>
  new ReadableStream({
    async start(c) {
      c.enqueue(encoder.encode(`data: {"choices":[{"index":0,"delta":{"content":"${text}"}}]}\n\n`));
      await Bun.sleep(60);
      c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'));
      c.enqueue(encoder.encode("data: [DONE]\n\n"));
      c.close();
    },
  });

// Requests are classified by CONTENT, never by order: cucode's auto-titler
// rides the same endpoint at turn ends (its last user turn says "You title
// coding-agent sessions"), so an order-parity mock silently mis-serves asks.
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const raw = await req.text();
    bodies.push(raw);
    requestCount += 1;
    const msgs = (JSON.parse(raw).messages ?? []) as { role: string; content?: string; tool_call_id?: string }[];
    const last = msgs[msgs.length - 1];
    if (last?.role === "tool") {
      // Turn continuation after an ask. The freshest answer is the LAST tool
      // message (history replays the older ones); its tool_call_id "askN"
      // names which ask it answers.
      const lastTool = [...msgs].reverse().find((m) => m.role === "tool");
      const idx = Number(String(lastTool?.tool_call_id ?? "").replace(/\D/g, ""));
      if (ASKS[idx]) {
        answers[ASKS[idx].question] = String(lastTool?.content ?? "");
        continuations += 1;
      }
      return new Response(textStream(`ok${requestCount}`), {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      });
    }
    if (typeof last?.content === "string" && last.content.includes("You title coding-agent sessions")) {
      return new Response(textStream("ask user smoke"), {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      });
    }
    if (typeof last?.content === "string") {
      const byPrompt = ["pick a colour", "ship it?", "retry?"][askPhase];
      if (byPrompt && last.content.includes(byPrompt)) {
        const stream = toolCallStream(askPhase);
        askPhase += 1;
        return new Response(stream, {
          headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        });
      }
    }
    return new Response(textStream(`ok${requestCount}`), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-ask-user-profile-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-ask-user-ws-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};
const waitFor = async (fn: () => boolean, ms = 10_000): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await wait(50);
  }
  return false;
};
// The diff renderer only rewrites changed rows: force a full redraw to read
// the CURRENT screen (same trick as shell-pick-smoke). Note the raw stream
// is cumulative - popups that closed still tint old bytes - so every popup
// assertion must go through here, never through `output`.
const screenNow = async (): Promise<string> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  return clean(output.slice(output.lastIndexOf("\x1b[2J")));
};
const waitScreen = async (needle: string, ms = 10_000): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await screenNow()).includes(needle)) return true;
    await wait(200);
  }
  return false;
};
await wait(1400);

// --- Ask 1: arrows move the marker, Enter sends it ---
proc.terminal!.write("pick a colour\r");
const popped1 = await waitScreen("Which colour?");
check("ask 1 opens the popup with the question", popped1);
if (popped1) {
  const scr = await screenNow();
  check("ask 1 lists numbered options, first highlighted", scr.includes("▸ 1. Red") && scr.includes("  2. Green"));
  check("ask 1 shows the key hints", scr.includes("↑↓ select") && scr.includes("1-4 pick"));
  proc.terminal!.write("\x1b[B"); // ArrowDown
  await wait(300);
  check("arrow moves the marker", (await screenNow()).includes("▸ 2. Green"));
  proc.terminal!.write("\r"); // Enter sends the highlighted option
  await wait(450);
  check("Enter closes the popup", !(await screenNow()).includes("┌─ ask"));
}
check("ask 1 answer reached the model", await waitFor(() => (answers["Which colour?"] ?? "").includes(ASKS[0].expect)));

// --- Ask 2: a digit picks immediately ---
proc.terminal!.write("ship it?\r");
const popped2 = await waitScreen("Ship it?");
check("ask 2 popup shows its own question", popped2);
if (!popped2) console.log("DEBUG screen after ask 2 timeout:\n" + (await screenNow()));
proc.terminal!.write("1"); // digit picks without Enter
check("ask 2 digit pick reached the model", await waitFor(() => (answers["Ship it?"] ?? "").includes(ASKS[1].expect)));

// --- Ask 3: Esc dismisses, and the dismissal is an answer ---
proc.terminal!.write("retry?\r");
const popped3 = await waitScreen("Retry anyway?");
check("ask 3 popup shows its own question", popped3);
if (!popped3) console.log("DEBUG screen after ask 3 timeout:\n" + (await screenNow()));
proc.terminal!.write("\x1b"); // Esc
proc.terminal!.write("\r"); // Enter in the empty composer resumes once the turn settles
check("ask 3 dismissal stops the turn", await waitScreen("Ask dismissed"));
check("ask 3 dismissal reached the model", await waitFor(() => (answers["Retry anyway?"] ?? "").includes(ASKS[2].expect)));
check("every answer got its turn continuation", await waitFor(() => continuations >= 3));

proc.terminal!.write("\x03"); // quit
await wait(400);
proc.kill();
server.stop();

console.log(results.join("\n"));
console.log(`requests=${requestCount} continuations=${continuations}`);
process.exit(process.exitCode ?? 0);
