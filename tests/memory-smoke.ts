import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43221;
const requests: any[] = [];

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
    // Session titler and startup capacity probe are side calls; neither
    // belongs in the request log under test.
    const tailText = String(body.messages?.at(-1)?.content ?? "");
    if (tailText.startsWith("You title coding-agent sessions")) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"titled"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":1,"total_tokens":11}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }
    if (tailText.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    requests.push(body);
    const messages = body.messages ?? [];
    const hasTool = messages.some((m: any) => m.role === "tool");
    const lastUser = [...messages].reverse().find((m: any) => m.role === "user")?.content ?? "";

    if (!hasTool && String(lastUser).includes("remember this")) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_mem","type":"function","function":{"name":"remember","arguments":"{\\"content\\":\\"Tests run with bun test\\",\\"kind\\":\\"fact\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"memory reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":150,"completion_tokens":5,"total_tokens":155}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-memory-"));
const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_MEMORY_DB: join(profile, ".cucode", "memory.db"),
  CUCODE_MEMORY_MD: join(profile, ".cucode", "MEMORY.md"),
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function spawnSession() {
  let output = "";
  const proc = Bun.spawn(["bun", "src/main.ts"], {
    cwd: process.cwd(),
    env,
    terminal: {
      cols: 100,
      rows: 30,
      data(_term, data) {
        output += data.toString();
      },
    },
  });
  return { proc, output: () => output };
}

// Session 1: write memory through the slash command and the remember tool.
const first = spawnSession();
await wait(1200); // startup attach input
first.proc.terminal!.write('/memory add "Never restart the provider on 127.0.0.1:8080" --kind=fact --pin --tags=provider\r');
await wait(400);
first.proc.terminal!.write("/memory list\r");
await wait(300);
first.proc.terminal!.write("please remember this\r");
await wait(1500);
first.proc.terminal!.write("/quit\r");
await first.proc.exited;

// Session 2: a brand-new process and session must start with the same memory in context.
const second = spawnSession();
await wait(1200); // startup attach input before the first prompt
second.proc.terminal!.write("second session prompt\r");
await wait(1200);
second.proc.terminal!.write("/memory search provider\r");
await wait(300);
second.proc.terminal!.write("/quit\r");
await second.proc.exited;
// Session 3: exercise the rest of the command surface against the same store.
const third = spawnSession();
await wait(1200); // startup attach input before the command loop
for (const command of [
  "/memory",
  "/memory stats",
  "/memory path",
  "/memory show 1",
  '/memory note 1 "extra line from the third session"',
  "/memory set 1 tags=provider,infra",
  "/memory unpin 1",
  "/memory pin 1",
  "/memory list boguskind",
  "/memory add",
  "/memory export",
  "/memory del 2",
  "/memory limit 500",
  "/memory off",
  "/memory on",
  "/status",
]) {
  third.proc.terminal!.write(`${command}\r`);
  await wait(220);
}
third.proc.terminal!.write("/quit\r");
await third.proc.exited;
server.stop();

const systemOf = (index: number): string =>
  String(requests[index]?.messages?.find((m: any) => m.role === "system")?.content ?? "");

const cleanFirst = first.output().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const cleanSecond = second.output().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const cleanThird = third.output().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const mdPath = env.CUCODE_MEMORY_MD;
const dbPath = env.CUCODE_MEMORY_DB;
const md = existsSync(mdPath) ? readFileSync(mdPath, "utf8") : "";

console.log("--- checks ---");
console.log("memory db created:", existsSync(dbPath));
console.log("slash add saved:", cleanFirst.includes("Saved memory #1"));
console.log("slash list shows entry:", cleanFirst.includes("Never restart the provider"));
// The frozen head only carries session-start memories; a memory added while
// the tab lives lands at the end of the chat as a user notice, so the first
// request still carries it in context.
const firstRequestText = requests[0]?.messages?.map((m: any) => String(m.content ?? "")).join("\n") ?? "";
console.log("injected into first session prompt:", firstRequestText.includes("Never restart the provider"));
// The remember tool's result is an internal (hidden) entry by design, so
// verify it where it lands: the tool message of the follow-up request.
const toolResultMsg = requests[1]?.messages?.find((m: any) => m.role === "tool")?.content ?? "";
console.log("remember tool saved:", String(toolResultMsg).includes("Saved memory #2"));
// A mid-session memory never rewrites the frozen system head; it stays in the
// conversation tail (the tool result) that the next request carries.
const afterTool = requests[1]?.messages?.map((m: any) => String(m.content ?? "")).join("\n") ?? "";
console.log("tool memory injected mid-turn:", afterTool.includes("Tests run with bun test"));
console.log("injected across sessions:", systemOf(requests.length - 1).includes("Never restart the provider"));
console.log("cross-session search finds it:", cleanSecond.includes("match"));
console.log("MEMORY.md snapshot generated:", md.includes("GENERATED") && md.includes("Never restart the provider"));
console.log("MEMORY.md marks pinned:", md.includes("[pinned]"));
console.log("note appended to snapshot:", md.includes("extra line from the third session"));
const savedConfig = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
console.log("memory settings persisted:", savedConfig.memoryMaxChars === 500 && savedConfig.memoryEnabled === true);
console.log("limit command:", cleanThird.includes("Memory injection budget set to 500"));
console.log("toggle commands:", cleanThird.includes("disabled") && cleanThird.includes("enabled"));
console.log("status shows memory:", cleanThird.includes("memory: on (1 entries, 500 chars)"));
console.log("no unknown command:", !cleanThird.includes("Unknown command"));

rmSync(profile, { recursive: true, force: true });
