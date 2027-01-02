import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43211;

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

const profile = mkdtempSync(join(tmpdir(), "cucode-config-screen-"));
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

await wait(900); // wait for startup to install terminal input handling
proc.terminal!.write("\x1b"); // open config menu
await wait(200);
proc.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
await wait(50);

// Switch to the Compaction submenu; plugin-owned config groups (Compaction)
// are appended after the core tabs, so it sits ten groups to the right.
// compact trigger is its first field.
for (let i = 0; i < 10; i += 1) {
  proc.terminal!.write("\x1b[C");
  await wait(30);
}
proc.terminal!.write("\x1b[B"); // Down selects the first field.
await wait(50);

// Replace "80" with "75": Enter commits the edited numeric row, a second Enter
// saves the menu (the numeric edit keeps the menu open after committing).
proc.terminal!.write("\x7f\x7f");
await wait(100);
proc.terminal!.write("75\r");
await wait(350);
proc.terminal!.write("\r");
await wait(700);

// Reopen the menu and navigate to Compact instr (third row in Compaction):
// Space should open the full-screen editor instead of inline single-line edit.
proc.terminal!.write("\x1b");
await wait(250);
proc.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
await wait(50);
for (let i = 0; i < 10; i += 1) {
  proc.terminal!.write("\x1b[C");
  await wait(30);
}
proc.terminal!.write("\x1b[B"); // Down selects the first field.
await wait(50);
for (let i = 0; i < 2; i += 1) {
  proc.terminal!.write("\x1b[B");
  await wait(30);
}
proc.terminal!.write(" ");
await wait(500);
proc.terminal!.write("edited compact instructions");
await wait(250);
proc.terminal!.write("\r"); // apply editor text back to the menu row
await wait(450);
proc.terminal!.write("\r"); // save the menu
await wait(700);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const configPath = join(profile, ".cucode", "config.json");
const saved = JSON.parse(readFileSync(configPath, "utf8"));
const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const checks = [
  ["compact trigger updated from menu", saved.compactTriggerPercent === 75],
  ["menu shows compact fields", clean.includes("Compact trigger")],
  ["menu shows debug tab", clean.includes("Debug")],
  ["config saved message", clean.includes("Config saved")],
  ["compaction instructions editor opened", clean.includes("compaction instructions")],
  [
    "compaction instructions applied back to menu",
    clean.includes("Compaction instructions applied to the menu row"),
  ],
  [
    "compaction instructions saved from editor",
    saved.compactInstructions === "edited compact instructions",
  ],
];
console.log("--- checks ---");
for (const [name, pass] of checks) console.log(`${pass ? "true" : "false"} ${name}`);
console.log("editor title shown:", clean.includes("compaction instructions"));

rmSync(profile, { recursive: true, force: true });
process.exit(checks.every(([, pass]) => pass) ? 0 : 1);
