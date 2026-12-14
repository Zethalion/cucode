// Paste smoke: a bracketed multi-line paste must land in the input box as a
// single block (no per-line submit), and Enter then sends it as ONE message
// with the newlines preserved.
const encoder = new TextEncoder();
const PORT = 43255;
let lastBody: any = null;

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
    // Session auto-naming fires a small titler call after the first turn;
    // it must not masquerade as the prompt request under test.
    if (!String(body.messages?.[0]?.content ?? "").startsWith("You title coding-agent sessions")) {
      lastBody = body;
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Both lines received."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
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
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

// Bracketed paste of two lines, exactly what Windows Terminal sends.
proc.terminal!.write("\x1b[200~first pasted line\r\nsecond pasted line\x1b[201~");
await new Promise((resolve) => setTimeout(resolve, 300));

const shownInInput = output.includes("first pasted line") && output.includes("second pasted line");
const notSubmittedYet = lastBody === null;

proc.terminal!.write("\r");
await new Promise((resolve) => setTimeout(resolve, 1200));

const oneMessage = (() => {
  const msgs: any[] = lastBody?.messages ?? [];
  const user = msgs.filter((m) => m.role === "user");
  return (
    user.length === 1 &&
    typeof user[0].content === "string" &&
    user[0].content.includes("first pasted line") &&
    user[0].content.includes("second pasted line") &&
    user[0].content.includes("\n")
  );
})();

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("both lines shown in input box:", shownInInput);
console.log("paste did not auto-submit:", notSubmittedYet);
console.log("Enter sent one message with newline:", oneMessage);

process.exit(shownInInput && notSubmittedYet && oneMessage ? 0 : 1);

export {};
