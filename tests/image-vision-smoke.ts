import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// End-to-end image vision: the model calls read_file on a real PNG; the
// follow-up request must carry the picture as an OpenAI image_url content
// part (the vision tower's input), next to the measured text summary.
// With CUCODE_IMAGE_VISION=off the summary stays but no image is attached.

const encoder = new TextEncoder();
const PORT = 43292;

// Canonical 1x1 red PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const toolCall = (imgPath: string) =>
  sse([
    `data: ${JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "",
            tool_calls: [
              { index: 0, id: "call_img", type: "function", function: { name: "read_file", arguments: "" } },
            ],
          },
        },
      ],
    })}`,
    "\n",
    `data: ${JSON.stringify({
      choices: [
        { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ path: imgPath }) } }] } },
      ],
    })}`,
    "\n",
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
    })}`,
    "\n",
    "data: [DONE]\n",
  ]);

const plain = () =>
  sse([
    'data: {"choices":[{"index":0,"delta":{"content":"a red pixel"}}]}',
    "\n",
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1400,"completion_tokens":5,"total_tokens":1405}}',
    "\n",
    "data: [DONE]\n",
  ]);

async function runScenario(vision: boolean, imgPath: string) {
  const profile = mkdtempSync(join(tmpdir(), "cucode-vision-"));
  const chatRequests: any[] = [];
  const server = Bun.serve({
    port: PORT,
    async fetch(req) {
      if (req.method !== "POST") return new Response("not found", { status: 404 });
      const body = await req.json();
      // Only real agent turns send the tool definitions; the context probe
      // (GET) and the title/compaction calls (empty tools) must not count.
      if (!Array.isArray(body.tools) || body.tools.length === 0) {
        return new Response("{}", { status: 404 });
      }
      chatRequests.push(body);
      return chatRequests.length === 1 ? toolCall(imgPath) : plain();
    },
  });

  const proc = Bun.spawn(["bun", "src/main.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      USERPROFILE: profile,
      CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
      CUCODE_MODEL: "mock-model",
      CUCODE_MAX_CONTEXT: "4096",
      CUCODE_ALLOW_OUTSIDE_WORKSPACE: "1",
      CUCODE_IMAGE_VISION: vision ? "on" : "off",
    },
    terminal: { cols: 100, rows: 30, data() {} },
  });

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(600); // startup + graphics probe
  proc.terminal!.write("look at the image\r");
  await wait(6000); // two model calls + pwsh decode + vision encode
  proc.terminal!.write("/quit\r");
  await wait(500);
  proc.kill();
  server.stop();
  rmSync(profile, { recursive: true, force: true });
  return chatRequests;
}

const profile0 = mkdtempSync(join(tmpdir(), "cucode-vision-img-"));
const imgPath = join(profile0, "vision-test.png");
writeFileSync(imgPath, PNG);

const on = await runScenario(true, imgPath);
const off = await runScenario(false, imgPath);
rmSync(profile0, { recursive: true, force: true });

const toolMsg = (requests: any[]) =>
  requests.at(-1)?.messages?.find((m: any) => m.role === "tool");

const onMsg = toolMsg(on);
const offMsg = toolMsg(off);
const textPart = Array.isArray(onMsg?.content)
  ? onMsg.content.find((p: any) => p.type === "text")?.text
  : onMsg?.content;
const imagePart = Array.isArray(onMsg?.content)
  ? onMsg.content.find((p: any) => p.type === "image_url")
  : undefined;

console.log("--- checks ---");
console.log("vision on: two chat requests:", on.length >= 2);
console.log("tool result carries measured summary:", typeof textPart === "string" && textPart.includes("1x1 PNG"));
console.log("tool result asks for vision analysis:", typeof textPart === "string" && textPart.includes("vision"));
console.log("image_url part attached:", !!imagePart?.image_url?.url?.startsWith("data:image/jpeg;base64,"));
console.log("off: summary still present:", typeof offMsg?.content === "string" && offMsg.content.includes("1x1 PNG"));
console.log("off: no image attached:", offMsg && !Array.isArray(offMsg.content));
