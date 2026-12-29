// KV-cache fidelity smoke: the local engine parks a KV checkpoint at the end of
// every reply and reuses it when the next request replays that reply. Reuse only
// works if the replayed assistant turn is byte-identical to what the engine
// generated. This drives two turns against a mock serve, records each request
// body, and checks (a) the assistant turn comes back verbatim and (b) request 2's
// message prefix is the exact JSON prefix of request 1 plus the reply.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "cucode-wire-replay-"));
process.env.CUCODE_HOME = home;
process.env.USERPROFILE = home;
process.on("exit", () => {
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    // temp cleaner's problem
  }
});

const encoder = new TextEncoder();
const PORT = 43241;
const bodies: any[] = [];
let turn = 0;

const REPLY_1 = "first reply from the engine";
const REPLY_2 = "second reply from the engine";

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
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse([
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "title" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
        "data: [DONE]\n\n",
      ]);
    }
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    bodies.push(body);
    const reply = turn === 0 ? REPLY_1 : REPLY_2;
    turn += 1;
    return sse([
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: reply } }] })}\n\n`,
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 },
      })}\n\n`,
      "data: [DONE]\n\n",
    ]);
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: () => {} },
});

await wait(1500);
proc.terminal!.write("first message\r");
await wait(2500);
proc.terminal!.write("second message\r");
await wait(2500);
proc.terminal!.write("/quit\r");
await wait(1200);
proc.kill();
server.stop();

const checks: Record<string, boolean> = {};
checks["two prompt requests captured"] = bodies.length >= 2;

for (const [index, body] of bodies.entries()) {
  console.log(
    `--- body ${index} (model=${body.model} tools=${body.tools?.length ?? 0}) ---`,
  );
  for (const message of body.messages ?? []) {
    const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
    console.log(
      `  ${message.role}: ${JSON.stringify(content.slice(0, 70))}${message.tool_calls ? ` tool_calls=${JSON.stringify(message.tool_calls).slice(0, 70)}` : ""}`,
    );
  }
}

if (bodies.length >= 2) {
  const [b1, b2] = bodies;
  const msgs1: any[] = b1.messages;
  const msgs2: any[] = b2.messages;
  // The engine's reply must come back verbatim as the assistant turn.
  const assistant = msgs2.find((m) => m.role === "assistant");
  checks["assistant reply replayed verbatim"] = assistant?.content === REPLY_1;
  // The previous request's messages must be a byte-exact prefix of this one.
  const p1 = JSON.stringify(msgs1);
  const p2 = JSON.stringify(msgs2.slice(0, msgs1.length));
  checks["request 2 replays request 1 byte-identically"] = p1 === p2;
  // Tool definitions ride in the body; a changed list diverges the whole prompt.
  checks["tool list stable across turns"] =
    JSON.stringify(b1.tools) === JSON.stringify(b2.tools);
  if (p1 !== p2) {
    let k = 0;
    while (k < p1.length && k < p2.length && p1[k] === p2[k]) k += 1;
    console.log(`prefix diverges at char ${k}/${p1.length}`);
    console.log(`  r1: ${JSON.stringify(p1.slice(Math.max(0, k - 60), k + 60))}`);
    console.log(`  r2: ${JSON.stringify(p2.slice(Math.max(0, k - 60), k + 60))}`);
  }
  if (assistant && assistant.content !== REPLY_1) {
    console.log(`  replayed assistant: ${JSON.stringify(assistant.content)}`);
    console.log(`  engine generated  : ${JSON.stringify(REPLY_1)}`);
  }
}

let failed = false;
for (const [name, ok] of Object.entries(checks)) {
  if (!ok) failed = true;
  console.log(`${name}: ${ok}`);
}
process.exit(failed ? 1 : 0);
