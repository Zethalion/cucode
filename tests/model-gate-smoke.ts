// Drives the served-model decision gate end to end: the mock provider
// answers /v1/models with an id DIFFERENT from CUCODE_MODEL, so every
// turn start pops the modal confirmation. Bare Enter (n/Y) continues on
// the new engine; n/Esc pauses the tab and spends no request. Each run
// gets a fresh HOME: the real ~/.cucode tabs.json would otherwise restore
// old transcripts into the captured terminal. Confirmation is a cell-
// addressed modal line, so blocking is proven through the two transcript
// markers that only render AFTER the modal resolves.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const encoder = new TextEncoder();
const PORT = 43209;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function json(obj: unknown): Response {
  return new Response(JSON.stringify(obj), { headers: { "content-type": "application/json" } });
}

function sse(lines: string[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/v1/models") return json({ object: "list", data: [{ id: "swapped-in-engine" }] });
    if (path === "/props" || path === "/v1/props") return json({ model_alias: "swapped-in-engine" });
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return json({ choices: [{ message: { content: "ok" } }] });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"gate test"}}]}', "data: [DONE]\n"]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Model is back."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":4,"total_tokens":24}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

async function run(answerKey: string): Promise<string> {
  let output = "";
  const home = mkdtempSync(join(tmpdir(), "cucode-gate-"));
  const proc = Bun.spawn(["bun", "src/main.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
      CUCODE_MODEL: "mock-model",
      CUCODE_MAX_CONTEXT: "4096",
      CUCODE_DEBUG: "0",
    },
    terminal: {
      cols: 100,
      rows: 30,
      data(_term, data) {
        output += data.toString();
      },
    },
  });
  await sleep(1200);
  proc.terminal!.write("\r"); // dismiss the startup chooser
  await sleep(300);
  proc.terminal!.write("Say something.\r");
  await sleep(1500); // turn starts: probe lands, gate modal opens
  proc.terminal!.write(answerKey);
  await sleep(1800);
  proc.terminal!.write("/quit\r");
  await proc.exited;
  return output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

const cleanA = await run("\r"); // bare Enter = yes on an n/Y prompt
const cleanB = await run("n");
server.stop();

// Wrapping at 100 columns splits long phrases over lines; compare on
// whitespace-flattened copies.
const flat = (s: string): string => s.replace(/\s+/g, " ");
const flatA = flat(cleanA);
const flatB = flat(cleanB);

const checks = {
  "gate blocks, continue on Enter":
    flatA.includes('Served engine "swapped-in-engine" adopted and saved as the default model.') &&
    flatA.includes("Model is back."),
  "gate blocks, n pauses without spending the turn":
    flatB.includes("Paused: served model") &&
    !flatB.includes("Model is back.") &&
    !flatB.includes('Served engine "swapped-in-engine" adopted'),
};
// Informative only: cell-addressed modal text need not appear as a
// contiguous run in the data stream.
console.log(
  "popup suffix rendered (informational):",
  flatA.includes("[n/Y]") || cleanA.includes("[n/Y]") || flatA.includes("Provider now serves"),
);
console.log("--- checks ---");
for (const [name, ok] of Object.entries(checks)) console.log(`${name}: ${ok}`);
const pass = Object.values(checks).every(Boolean);
console.log(pass ? "GATE SMOKE PASS" : "GATE SMOKE FAIL");
process.exit(pass ? 0 : 1);

export {};
