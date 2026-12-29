import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43214;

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
    await req.json();
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-config-mouse-"));
let output = "";

const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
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
const click = (x: number, y: number) => `\x1b[<0;${x};${y}M`; // SGR left-button press

proc.terminal!.write("\r"); // dismiss the start chooser into code mode
await wait(500);

proc.terminal!.write("\x1b"); // open config menu (starts on About, tab row 4)
await wait(1000);

// Menu starts on screen row 3; the tab row is row 4. About-first tabs pack
// one space between labels, so Memory sits at columns 39-44.
proc.terminal!.write(click(40, 4)); // click the "Memory" submenu tab
await wait(200);
const afterTab = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const tabSwitched = afterTab.includes("Memory inject") && afterTab.includes("Memory chars");

// Memory group field rows start at screen row 6: inject=6, scope=7,
// chars=8, records=9, ops=10.
proc.terminal!.write(click(40, 8)); // click the "Memory chars" field row
await wait(200);

// Replace the default "4000" with "2500" and save.
proc.terminal!.write("\x7f\x7f\x7f\x7f");
await wait(100);
proc.terminal!.write("2500\r");
await wait(300);

// Reopen the menu (Enter saved and closed it) and switch to Debug.
proc.terminal!.write("\x1b");
await wait(500);
// Debug tab sits at columns 71-75. Click it on the tab row (y=4).
proc.terminal!.write(click(72, 4)); // click the "Debug" submenu tab
await wait(200);
const afterDebugTab = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const debugTabSwitched =
  afterDebugTab.includes("Debug log") && afterDebugTab.includes("append protocol events");

// Click the "Debug log" switch pill: the Debug group's first field is on
// screen row 6, and its pill spans x 25-28. Clicking it flips "off" to "on";
// typing is ignored on switch rows. Save with Enter.
proc.terminal!.write(click(27, 6));
await wait(200);
proc.terminal!.write("\r");
await wait(300);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const configPath = join(profile, ".cucode", "config.json");
const saved = JSON.parse(readFileSync(configPath, "utf8"));
const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

console.log("--- checks ---");
console.log("click on tab switches submenu:", tabSwitched);
console.log("click on field selects it for editing:", saved.memoryMaxChars === 2500);
console.log("click on Debug tab switches submenu:", debugTabSwitched);
console.log("debug log toggled on:", saved.debugEnabled === true);
const coreChannels = ["api", "stream", "tool", "compaction", "queue", "turn"];
console.log("debug channels preserved:", Array.isArray(saved.debugChannels) && coreChannels.every((c) => saved.debugChannels.includes(c)));
console.log("config saved message:", clean.includes("Config saved"));

rmSync(profile, { recursive: true, force: true });
