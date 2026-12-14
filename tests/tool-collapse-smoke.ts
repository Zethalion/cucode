import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43222;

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
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_glob","type":"function","function":{"name":"glob","arguments":""}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"pattern\\":\\"*.txt\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Found them."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":180,"completion_tokens":5,"total_tokens":185}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-tool-collapse-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-tool-collapse-profile-"));
writeFileSync(join(workspace, "a.txt"), "a\n");
writeFileSync(join(workspace, "b.txt"), "b\n");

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

proc.terminal!.write("find txt files\r");
await wait(2500);

// The glob result must render as a collapsed box labelled with the tool name.
const cleanScreen = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const boxShown = cleanScreen.includes("glob ·") && cleanScreen.includes("LMB expand");

// Transcript rows: 1 header, 2 user, 3 blank, 4 tool-call line, 5 blank,
// 6 box top, 7 first content row, 8 box bottom. Click inside the box.
const baseline = output.length;
proc.terminal!.write("\x1b[<0;5;7M\x1b[<0;5;7m");
await wait(300);
const afterExpand = output.slice(baseline).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const expandedShown = afterExpand.includes("LMB collapse");

const baseline2 = output.length;
proc.terminal!.write("\x1b[<0;5;7M\x1b[<0;5;7m");
await wait(300);
const afterCollapse = output.slice(baseline2).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const collapsedAgain = afterCollapse.includes("LMB expand");

proc.terminal!.write("\x03");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("collapsed tool box shown:", boxShown);
console.log("LMB expanded:", expandedShown);
console.log("LMB collapsed again:", collapsedAgain);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(boxShown && expandedShown && collapsedAgain ? 0 : 1);
