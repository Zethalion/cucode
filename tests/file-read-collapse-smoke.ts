import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43219;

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
    const hasTool = (body.messages ?? []).some((message: any) => message.role === "tool");

    if (!hasTool) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_read","type":"function","function":{"name":"read_file","arguments":""}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"big.txt\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Read complete."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":180,"completion_tokens":8,"total_tokens":188}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-file-read-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-file-read-profile-"));
writeFileSync(
  join(workspace, "big.txt"),
  Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
);

let output = "";
const main = join(process.cwd(), "src", "main.ts");

const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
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

proc.terminal!.write("read big.txt\r");
await wait(2500);

const topY = 6;
const cleanScreen = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const collapsedShown = cleanScreen.includes("LMB expand");
const baseline = output.length;

proc.terminal!.write(`\x1b[<0;5;${topY}M\x1b[<0;5;${topY}m`);
await wait(300);
const afterExpand = output.slice(baseline);
const expandedShown = afterExpand.includes("LMB collapse");

const baseline2 = output.length;
proc.terminal!.write(`\x1b[<0;5;${topY}M\x1b[<0;5;${topY}m`);
await wait(300);
const afterCollapse = output.slice(baseline2);
const collapsedAgain = afterCollapse.includes("LMB expand");

proc.terminal!.write("\x03");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("collapsed 8-line box shown:", collapsedShown);
console.log("LMB expanded:", expandedShown);
console.log("LMB collapsed again:", collapsedAgain);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
