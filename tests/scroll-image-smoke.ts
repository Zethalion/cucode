// Mouse-wheel scrolling with images in the transcript.
//
// A preview box used to change height after the fact: 3 chrome lines while its
// pixels decode (PowerShell + System.Drawing, ~0.5s) and 3 + rows once they
// land. Wheeling up pages older entries in from the .entries log, so a notch
// reveals an image at its loading height and moments later the decode lands:
// the box grows ~16 lines, every line under it reflows, and the view jumps
// with no keypress behind it. A ~27-line PgUp swallows the same shove, which
// is why only the wheel reads as broken. The fix is the fixed-height preview
// well in ui.ts (renderFileReadEntry): IMAGE_THUMB_H / 2 cell rows in every
// graphics mode and every decode state, so a finishing decode repaints rows
// the layout already reserved instead of adding lines.
//
// Invariant under test: after a wheel notch settles, no transcript text moves
// without a keypress. Asserted on content — marker lines in the repaint — not
// on the ↑ readout: a line-count change unrelated to the viewport (the
// full/narrow width flip re-wrapping text) legitimately moves the offset
// number while leaving the visible lines exactly where they were.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";

const PORT = 43261;
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("{}", { status: 200 });
    const body = await req.json().catch(() => ({}));
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"scroll image"}}]}\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return new Response("{}", { status: 200 });
  },
});

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 8;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

/** Solid-color 8-bit truecolor PNG (the shape System.Drawing always accepts). */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y += 1) {
    const o = y * (1 + w * 3);
    raw[o] = 0; // filter: none
    for (let x = 0; x < w; x += 1) {
      raw[o + 1 + x * 3] = rgb[0];
      raw[o + 2 + x * 3] = rgb[1];
      raw[o + 3 + x * 3] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// 100px square on purpose. The decode script computes
// `[Math]::Min($maxW / $srcW, $maxH / $srcH)`, and PowerShell resolves that
// overload from the FIRST argument: when maxW/srcW is an exact integer the
// fractional second argument is coerced to int and truncates to 0, collapsing
// the thumbnail to 1x1. A 64px fixture hits exactly that (64/64 = 1), so it
// would grow the box by one row and hide the bug. 100 keeps both quotients
// fractional: scale 0.32 -> 32x32 px -> 16 half-block rows.
const TMP = mkdtempSync(join(tmpdir(), "cucode-scroll-img-"));
const HOME = join(TMP, "home");
mkdirSync(join(HOME, ".cucode", "sessions"), { recursive: true });
const IMAGES = ["alpha", "beta", "gamma", "delta"].map((name, i) => {
  const path = resolve(TMP, `img-${name}.png`);
  writeFileSync(path, png(100, 100, [200 - i * 40, 40 + i * 40, 90]));
  return path;
});

// Oldest first: image boxes interleaved with text markers, so paging pulls an
// image in every other notch. The window is kept just over one screen tall so a
// handful of notches reaches the boundary where older entries page in.
// Image entries must carry the shape the app writes (turn.ts:69-75): the
// preview box is rendered by renderFileReadEntry, which only runs for entries
// flagged fileRead — a bare tool entry with an imagePath renders as nothing.
const oldEntries = IMAGES.flatMap((path, i) => [
  {
    kind: "tool",
    text: `[image: ${path} — shown to the user as a thumbnail in the chat.]`,
    fileRead: true,
    imagePath: path,
    collapsed: true,
  },
  { kind: "assistant", text: `OLD MARKER ${String(i + 1).padStart(4, "0")}` },
]);
const windowEntries = Array.from({ length: 8 }, (_, i) => ({
  kind: "assistant",
  text: `recent reply ${String(i + 1).padStart(3, "0")}\nsecond\nthird\nfourth`,
}));

const id = "scroll-image-test";
writeFileSync(
  join(HOME, ".cucode", "sessions", `${id}.entries`),
  [...oldEntries, ...windowEntries].map((e) => JSON.stringify(e)).join("\n") + "\n",
  { encoding: "utf8" },
);
const now = new Date().toISOString();
writeFileSync(
  join(HOME, ".cucode", "sessions", `${id}.json`),
  JSON.stringify({
    id,
    name: "scroll image test",
    createdAt: now,
    updatedAt: now,
    model: "mock-model",
    providerUrl: `http://127.0.0.1:${PORT}/v1`,
    tokensUsed: 100,
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "ok" },
    ],
    entries: windowEntries,
    pagedBase: oldEntries.length,
    history: [],
    queue: [],
  }),
  { encoding: "utf8" },
);

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts", "--resume", id], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_HOME: HOME,
    USERPROFILE: HOME,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    // Deterministic text rendering of the previews: half-block rows in the grid,
    // no graphics protocol, so the box height change is a plain line-count
    // change the scroll bookkeeping has to survive.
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

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "");

// Content, not the offset number, is what the user sees. A line-count change
// that is unrelated to the viewport (the full/narrow width flip re-wrapping
// text) *should* move the ↑ readout while leaving the visible lines exactly
// where they were, so an offset-only assertion fails on correct behavior. The
// markers are the ground truth: if a marker line appears in a frame the user
// never poked, the view moved under them.
const MARKER = /(?:recent reply \d{3}|OLD MARKER \d{4})/g;
const markerCount = (s: string) => [...s.matchAll(MARKER)].length;

let mark = 0;
function fresh(): string {
  const delta = output.slice(mark);
  mark = output.length;
  return delta;
}

/** The live scroll offset: the status row prints `↑<offset>` whenever scrolled. */
function currentOffset(): number {
  const all = [...strip(output).matchAll(/↑(\d+)/g)];
  return all.length ? Number(all[all.length - 1][1]) : 0;
}

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
const checks: Record<string, boolean> = {};
checks["resumed with the newest reply at the bottom"] = strip(output).includes("recent reply 008");

fresh(); // drop the boot paint: its rows are not a response to a notch

const stepDeltas: number[] = [];
const settleDeltas: number[] = [];
const stepMarkers: number[] = [];
const settleMarkers: number[] = [];

for (let notch = 0; notch < 12; notch += 1) {
  const before = currentOffset();
  proc.terminal!.write("\x1b[<64;5;10M"); // wheel up one notch (SGR press)
  await wait(300);
  const stepped = currentOffset();
  const stepFrame = strip(fresh());
  // The PowerShell decode of anything this notch paged in lands in this window:
  // a redraw with no keypress behind it.
  await wait(1200);
  const settleFrame = strip(fresh());
  stepDeltas.push(stepped - before);
  settleDeltas.push(currentOffset() - stepped);
  stepMarkers.push(markerCount(stepFrame));
  settleMarkers.push(markerCount(settleFrame));
}

// Non-vacuity: jump to the oldest content and prove the fixtures really decode
// tall here (half-block rows on screen) and that paging happened.
proc.terminal!.write("\x1b[1;5H"); // Ctrl+Home
const decodeDeadline = Date.now() + 6000;
while (Date.now() < decodeDeadline && !strip(output).includes("\u2580")) await wait(150);
const top = strip(output);
checks["older entries paged in from the log"] = top.includes("OLD MARKER");
checks["a decoded image box painted half-block rows"] = top.includes("\u2580");

proc.terminal!.write("/quit\r");
await wait(1200);
proc.kill();
server.stop();

checks["wheel up reveals older content"] = stepMarkers.some((n) => n > 0);
// The bug proper: transcript text entering the view in a frame the user never
// poked — the decode landing and dragging the view with it.
checks["no transcript text moves without a keypress"] = settleMarkers.every((n) => n === 0);

console.log("--- checks ---");
console.log("step offsets: ", stepDeltas.join(" "));
console.log("settle offsets:", settleDeltas.join(" "));
console.log("markers per notch:", stepMarkers.join(" "));
console.log("markers per settle:", settleMarkers.join(" "));
for (const [name, ok] of Object.entries(checks)) console.log(`${name}: ${ok}`);

// Artifact for inspection: the plain-text stream, so a failing run can be read
// row by row instead of re-theorized about.
writeFileSync("tmp/scroll-image-dump.txt", strip(output), { encoding: "utf8" });

rmSync(TMP, { recursive: true, force: true });
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
