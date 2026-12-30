// Empty-reply stall smoke: a local engine that cuts its stream mid-thinking
// (or bleeds the answer into the reasoning channel) returns a reply with
// neither prose nor tool calls. cucode must not stop in silence: it retries
// the request once, then names the stall and arms empty-Enter resume, and the
// next bare Enter continues the work from the context already on the wire.
//
// Flow: prompt -> tool call (executed) -> empty reply -> one silent retry ->
// empty reply again -> stop note. Then Enter in an empty composer resumes:
// the wire carries the "(cucode resume)" nudge and the model answers.
export {};
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43312;

let requestCount = 0;
let emptyServed = 0; // empty no-call replies handed out (expect exactly 2)
let sawResumeNudge = false;
let sawToolResult = false;
let finalAnswerServed = false;

const sse = (chunks: unknown[]) =>
  new Response(
    new ReadableStream({
      async start(c) {
        for (const ch of chunks)
          c.enqueue(encoder.encode(`data: ${JSON.stringify(ch)}\n\n`));
        c.enqueue(encoder.encode("data: [DONE]\n\n"));
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
  );

const stopText = (text: string) =>
  sse([
    { choices: [{ index: 0, delta: { content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]);

// The stall: thinking happened, no text and no calls came out, engine claims
// a clean stop - exactly what the live qwen/nemochonk serves do at deep ctx.
const emptyReply = () =>
  sse([
    { choices: [{ index: 0, delta: { reasoning_content: "Need check how this ends" } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]);

const toolCallReply = () =>
  sse([
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call-1",
                function: { name: "shell", arguments: '{"command":"echo toolran"}' },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    requestCount += 1;
    const msgs = (JSON.parse(await req.text()).messages ?? []) as {
      role: string;
      content?: string;
      tool_calls?: unknown[];
    }[];
    const last = msgs[msgs.length - 1];
    const allText = msgs.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");

    // The auto-titler rides the same endpoint at turn ends; never stall it.
    if (allText.includes("You title coding-agent sessions"))
      return stopText("empty reply smoke");

    if (last?.role === "user" && String(last.content).includes("(cucode resume)")) {
      sawResumeNudge = true;
      finalAnswerServed = true;
      return stopText("resumed and finished the task");
    }
    // The stall: first the request right after the tool round, then the retry
    // whose wire ends on the empty assistant reply - both get the empty answer.
    const followsEmptyTurn =
      last?.role === "tool" ||
      (last?.role === "assistant" && !String(last.content ?? "").trim() && !last.tool_calls);
    if (followsEmptyTurn && emptyServed < 2) {
      if (last.role === "tool") sawToolResult = true;
      emptyServed += 1;
      return emptyReply();
    }
    if (last?.role === "tool") return stopText("unexpected extra tool round");
    if (typeof last?.content === "string" && last.content.includes("do the work"))
      return toolCallReply();
    return stopText(`fallback-${requestCount}`);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-resume-empty-profile-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-resume-empty-ws-"));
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
const waitFor = async (fn: () => boolean, ms = 12_000): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await wait(50);
  }
  return false;
};
// The diff renderer only rewrites changed rows: force a full redraw to read
// the CURRENT screen (anchor on the last full clear, never split by \x1b[2J).
const screenNow = async (): Promise<string> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  return clean(output.slice(output.lastIndexOf("\x1b[2J")));
};
const waitScreen = async (needle: string, ms = 12_000): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if ((await screenNow()).includes(needle)) return true;
    await wait(200);
  }
  return false;
};

await wait(1400);

// --- The stall: tool round, then empty replies until the guard fires ---
proc.terminal!.write("do the work\r");
check("the stop note names the empty reply and the Enter affordance", await waitScreen("empty reply - Enter resumes"));
check("the stall retried exactly once", emptyServed === 2);
check("the tool round really executed before the stall", sawToolResult);

// --- Empty Enter resumes: the nudge rides the wire, the model continues ---
const reqsBeforeResume = requestCount;
proc.terminal!.write("\r"); // Enter in an empty composer
check("empty Enter started a resume request", await waitFor(() => requestCount > reqsBeforeResume));
check("the resume request carried the cucode resume nudge", await waitFor(() => sawResumeNudge));
check("the resumed answer landed in the transcript", await waitScreen("resumed and finished the task"));
check("no further stall after the final answer", finalAnswerServed);

proc.terminal!.write("\x03"); // quit
await wait(400);
proc.kill();
server.stop();

console.log(results.join("\n"));
console.log(`requests=${requestCount} emptyServed=${emptyServed}`);
process.exit(process.exitCode ?? 0);
