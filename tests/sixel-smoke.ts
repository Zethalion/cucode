// Sixel smoke: with CUCODE_IMAGE_PROTOCOL=sixel (what Windows Terminal gets
// from the probe), image previews are painted as sixel DCS images after the
// frame's text, at the cell grid. Runs with stdout as a pipe: ConPTY swallows
// neither DCS here, but the pty capture path is unreliable for graphics
// sequences, so assert against the raw stream.
import { writeFileSync } from "node:fs";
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
const PORT = 43254;
const PNG = "tmp/img-sixel-smoke.png";
// 1x1 red PNG.
writeFileSync(
  PNG,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

let requestCount = 0;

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
      return new Response(
        encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"sixel test"}}]}\ndata: [DONE]\n\n'),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"path\\":\\"tmp/img-sixel-smoke.png\\"}"}}]}}]}\n\n' +
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
        ),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return new Response(
      encoder.encode(
        'data: {"choices":[{"index":0,"delta":{"content":"a red pixel"}}]}\n\n' +
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}\n\n' +
          "data: [DONE]\n\n",
      ),
      { headers: { "content-type": "text/event-stream" } },
    );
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
    CUCODE_IMAGE_PROTOCOL: "sixel",
  },
  stdin: "pipe",
  stdout: "pipe",
  stderr: "ignore",
});
void (async () => {
  for await (const chunk of proc.stdout) output += Buffer.from(chunk as Uint8Array).toString("utf8");
})();

await new Promise((resolve) => setTimeout(resolve, 1200));
proc.stdin.write("look at the picture\n");
await new Promise((resolve) => setTimeout(resolve, 2500)); // turn + PS decode + encode

const sixelPainted = /\x1b\[\d+;2H\x1bP0;1;0q"1;1;/.test(output); // positioned inside the box
const palette = output.includes("#0;2;49;0;0"); // the fixture's dark-red source color, 0-100 scale
const terminated = output.includes("\x1b\\");
const boxKept = output.includes("image \u00b7");
// The startup wordmark also uses U+2580; only the image region is relevant here.
const noHalfBlocks = !output.slice(output.indexOf("image ·")).includes("\u2580");

// Flicker regression: typing a character while the image is on screen must
// not clear the screen or repaint the sixel - only the touched rows update.
const beforeKeystroke = output.length;
proc.stdin.write("x");
await new Promise((resolve) => setTimeout(resolve, 400));
const keystrokeDelta = output.slice(beforeKeystroke);
const noClearOnKeystroke = !keystrokeDelta.includes("\x1b[2J");
const noRepaintOnKeystroke = !keystrokeDelta.includes("\x1bP");

proc.stdin.write("\b"); // erase the test character again
proc.stdin.write("/quit\n");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("sixel painted at box cell:", sixelPainted);
console.log("palette declares source color:", palette);
console.log("DCS terminated:", terminated);
console.log("box chrome kept:", boxKept);
console.log("half-blocks not used:", noHalfBlocks);
console.log("keystroke clears screen:", noClearOnKeystroke);
console.log("keystroke repaints sixel:", noRepaintOnKeystroke);

process.exit(
  sixelPainted && palette && terminated && boxKept && noHalfBlocks &&
  noClearOnKeystroke && noRepaintOnKeystroke ? 0 : 1,
);

export {};
