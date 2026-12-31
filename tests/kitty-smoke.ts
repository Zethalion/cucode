// Kitty graphics smoke: with CUCODE_IMAGE_PROTOCOL=kitty, image previews are
// transmitted to the terminal as cached RGBA frames (ESC_Ga=t,d=c,f=32,...),
// placed each frame with ESC_Ga=p,p=1 (after clearing the viewport with
// a=d,d=3), and freed on quit. Runs with stdout as a PIPE, not a pty:
// ConPTY consumes the APC-based kitty escapes, so the raw stream is only
// observable through a redirected handle (real Windows Terminal relays them).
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
const PORT = 43252;
const PNG = "tmp/img-kitty-smoke.png";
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
        encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"kitty test"}}]}\ndata: [DONE]\n\n'),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"path\\":\\"tmp/img-kitty-smoke.png\\"}"}}]}}]}\n\n' +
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
    CUCODE_IMAGE_PROTOCOL: "kitty",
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
await new Promise((resolve) => setTimeout(resolve, 2500)); // turn + PS decode + transmit

const transmitted = /\x1b_Ga=t,d=c,f=32,i=\d+,s=\d+,m=0/.test(output);
const placed = /\x1b_Ga=p,p=1,i=\d+,c=\d+,r=\d+\x1b\\/.test(output);
const cleared = output.includes("\x1b_Ga=d,d=3\x1b\\");
const boxKept = output.includes("image \u00b7");
// The startup wordmark also uses U+2580; only the image region is relevant here.
const noHalfBlocks = !output.slice(output.indexOf("image ·")).includes("\u2580");

const beforeQuit = output.length;
proc.stdin.write("/quit\n");
await proc.exited;
server.stop();
const quitOut = output.slice(beforeQuit);
const cacheFreed = /a=d,i=\d+,d=2/.test(quitOut);

console.log("--- checks ---");
console.log("transmission frames:", transmitted);
console.log("placement escapes:", placed);
console.log("viewport cleared per frame:", cleared);
console.log("box chrome kept:", boxKept);
console.log("half-blocks not used:", noHalfBlocks);
console.log("cache freed on quit:", cacheFreed);

process.exit(
  transmitted && placed && cleared && boxKept && noHalfBlocks && cacheFreed ? 0 : 1,
);

export {};
