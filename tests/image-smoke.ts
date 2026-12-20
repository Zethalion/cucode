// Image preview smoke: read_file on a PNG renders a half-block truecolor
// thumbnail box in the chat; clicking it expands a popup over the chat;
// Esc closes the popup (and does NOT open the config menu). The model gets a
// text note instead of binary garbage.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43242;
// Isolated settings home. Without it this smoke writes its mock sessions - and
// any settings-menu keystroke its mock provider/model/maxContext - into the
// developer's real ~/.cucode, where a live cucode reloads them mid-session
// (a reloaded 4096-token window is what made a 250k-token session compact).
const HOME = mkdtempSync(join(tmpdir(), "cucode-image-smoke-"));
const PNG = "tmp/img-smoke.png";
// 1x1 red PNG.
writeFileSync(
  PNG,
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

let requestCount = 0;
const toolResults: string[] = [];

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    for (const m of body.messages ?? []) {
      if (m.role !== "tool") continue;
      // With imageVision on (the default), the tool result rides as OpenAI
      // content parts (text + image_url), not a bare string: flatten the
      // parts so the note check sees the text in either shape.
      const text = Array.isArray(m.content)
        ? m.content.map((part: { text?: string }) => part?.text ?? "").join(" ")
        : String(m.content ?? "");
      toolResults.push(text);
    }
    requestCount += 1;
    if (requestCount === 1) {
      return new Response(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"path\\":\\"tmp/img-smoke.png\\"}"}}]}}]}\n\n' +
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
    CUCODE_HOME: HOME,
    USERPROFILE: HOME,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    // The checks below assert half-block glyphs; pin the renderer so a
    // kitty-capable terminal (the probe would upgrade it) cannot change them.
    CUCODE_IMAGE_PROTOCOL: "blocks",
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
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

proc.terminal!.write("look at the picture\r");
await wait(6000); // tool call + PS decode + redraw (PowerShell decode is slow here)

// Locate the thumbnail box: find the last "image ·" header in the RAW stream
// and read its absolute screen row from the preceding cursor-position escape.
const raw = output;
const headerPos = raw.lastIndexOf("image \u00b7");
let boxRow = -1;
if (headerPos >= 0) {
  const before = raw.slice(0, headerPos);
  const rows = [...before.matchAll(/\x1b\[(\d+);1H/g)];
  if (rows.length) boxRow = Number(rows[rows.length - 1][1]);
}
const thumbRendered = raw.includes("\x1b[38;2;");
const expandHint = clean(raw).includes("LMB expand");
// modelGotNote is evaluated at check time instead: the follow-up request
// carries the tool result, and it lands only after the (slow) vision encode
// of the picture. Sampling it here raced the encode.

// Click the thumbnail row (press + release) to expand.
if (boxRow > 0) {
  proc.terminal!.write(`\x1b[<0;50;${boxRow + 1}M\x1b[<0;50;${boxRow + 1}m`);
}
await wait(3500); // popup kick + PS decode of the full-fit preview (slow here)
const afterClick = clean(output.slice(raw.length));
const popupShown = afterClick.includes("Esc / click to close");

// "+" zooms: the footer switches to the zoomed hint (head survives truncation).
const beforeZoom = output.length;
proc.terminal!.write("+");
await wait(3000); // zoom re-decodes the crop via PowerShell
const afterZoom = clean(output.slice(beforeZoom));
const zoomShown = afterZoom.includes("arrows pan");

// "0" resets to fit: footer goes back to the plain hint. The reset
// re-decodes the full-fit preview via PowerShell, same cost as the popup
// open, so it needs the same budget before the final footer lands.
const beforeReset = output.length;
proc.terminal!.write("0");
await wait(3500);
const afterReset = clean(output.slice(beforeReset));
const resetShown = afterReset.includes("o open · Esc");

// Esc closes the popup without opening the config menu.
const beforeEsc = output.length;
proc.terminal!.write("\x1b");
await wait(800);
const afterEsc = clean(output.slice(beforeEsc));
const menuNotOpened = !afterEsc.includes("Provider URL");

// Clear any window before quitting: if the popup never opened, the Esc above
// opened the config menu instead, and /quit would type into the menu and hang
// the exit. The model-side check evaluates now — by this point the follow-up
// request carrying the tool result has definitely landed.
proc.terminal!.write("\x1b");
await wait(300);
const modelGotNote = toolResults.some((t) => t.includes("shown to the user"));

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();
rmSync(HOME, { recursive: true, force: true });

console.log("--- checks ---");
const boxFound = boxRow > 0;
console.log("thumbnail box rendered:", boxFound);
console.log("truecolor pixels present:", thumbRendered);
console.log("expand hint:", expandHint);
console.log("model received note, not binary:", modelGotNote);
console.log("click expanded popup:", popupShown);
console.log("plus zoomed (pan hint):", zoomShown);
console.log("zero reset to fit:", resetShown);
console.log("esc closed popup (no menu):", menuNotOpened);

export {};
process.exit(
  boxFound && thumbRendered && expandHint && modelGotNote && popupShown && zoomShown && resetShown && menuNotOpened
    ? 0
    : 1,
);
