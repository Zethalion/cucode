// KV-cache fidelity smoke, thinking-reply variant.
//
// A local engine parks a KV checkpoint at the end of every reply it generates,
// and reuses it when the next request replays that reply. Reuse only works if
// the replayed assistant turn tokenizes like the reply the engine actually
// produced. A thinking engine generates its reasoning channel as part of that
// reply, so if the client replays the turn without it, the parked checkpoint can
// never match and the engine re-reads the whole previous reply on every turn.
//
// This drives a reply that carries a reasoning channel, then inspects what the
// next request replays for that assistant turn.
//
// The guard for the KV-cache invariant: the assistant turn must come back with
// the reasoning the engine generated, in its own field. If the last check flips
// to false, something started dropping the channel again — a folded/trimmed copy
// inside `content` does not count, because it re-tokenizes and the engine can no
// longer match the checkpoint it parked at the end of that reply.
// Run it explicitly; `bun test` skips it, since it is a *-smoke.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "cucode-wire-replay-reasoning-"));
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
const PORT = 43243;
const bodies: any[] = [];
let turn = 0;

const REASONING = "pondering the user request very carefully indeed";
const CONTENT = "the visible reply text";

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
    turn += 1;
    return sse([
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: REASONING } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: CONTENT } }] })}\n\n`,
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 },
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
await wait(3000);
proc.terminal!.write("second message\r");
await wait(3000);
proc.terminal!.write("/quit\r");
await wait(1500);
proc.kill();
server.stop();

const checks: Record<string, boolean> = {
  "two prompt requests captured": bodies.length >= 2,
};

if (bodies.length >= 2) {
  const replayed: any[] = bodies[1].messages;
  const assistant = replayed.find((m) => m.role === "assistant");
  console.log(`engine generated : reasoning=${JSON.stringify(REASONING)} content=${JSON.stringify(CONTENT)}`);
  console.log(
    `replayed turn    : ${JSON.stringify(assistant?.content ?? null)}${
      assistant?.reasoning_content ? ` reasoning=${JSON.stringify(assistant.reasoning_content)}` : ""
    }`,
  );
  checks["assistant turn replayed"] = !!assistant;
  checks["visible text replayed verbatim"] = assistant?.content === CONTENT;
  // The engine tokenized its reasoning as part of the reply. If the replayed
  // turn drops it, the parked checkpoint for that reply cannot match.
  const carriesReasoning =
    typeof assistant?.reasoning_content === "string" &&
    assistant.reasoning_content.includes(REASONING);
  checks["replayed turn carries the generated reasoning"] = carriesReasoning;
}

let failed = false;
for (const [name, ok] of Object.entries(checks)) {
  if (!ok) failed = true;
  console.log(`${name}: ${ok}`);
}
process.exit(failed ? 1 : 0);
