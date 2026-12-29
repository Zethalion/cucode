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
const PORT = 43202;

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
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"confirm test"}}]}', "data: [DONE]\n"]);
    }
    const hasTool = (body.messages ?? []).some((m: any) => m.role === "tool");
    if (!hasTool) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_shell","type":"function","function":{"name":"shell","arguments":"{\\"command\\":\\"echo hello from confirm\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Command finished."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":150,"completion_tokens":8,"total_tokens":158}}',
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
    CUCODE_SHELL_MODE: "confirm",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

const waitFor = async (fn: () => boolean, ms = 6000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return fn();
};
await new Promise((resolve) => setTimeout(resolve, 1200));
proc.terminal!.write("\r"); // dismiss the startup chooser
await new Promise((resolve) => setTimeout(resolve, 300));
proc.terminal!.write("Run the confirm test.\r");
await waitFor(() => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").includes("Run shell command?"), 5000);
proc.terminal!.write("y\r");
await waitFor(() => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").includes("hello from confirm"), 5000);
await waitFor(() => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").includes("Command finished."), 6000);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
console.log(clean.split("\n").slice(-30).join("\n"));
console.log("--- checks ---");
console.log("confirmation shown:", clean.includes("Run shell command?"));
console.log("shell executed:", clean.includes("hello from confirm"));
console.log("final content:", clean.includes("Command finished."));

export {};
