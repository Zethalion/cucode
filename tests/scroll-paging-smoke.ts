// Long-session scrolling: the in-memory transcript window is capped at ~500
// rendered lines; older history pages back in from the append-only .entries
// log on scroll-up, and the full transcript survives resume.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43231;
const server = Bun.serve({ port: PORT, fetch: () => new Response("{}", { status: 200 }) });

const profile = mkdtempSync(join(tmpdir(), "cucode-paging-"));
const sessionDir = join(profile, ".cucode", "sessions");
mkdirSync(sessionDir, { recursive: true });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 40 old entries (paged from the log) + 150 window entries (~750 rendered
// lines, above the 500-line cap, so eviction runs on the first draw).
const OLD_COUNT = 40;
const WINDOW_COUNT = 150;
const oldEntries = Array.from({ length: OLD_COUNT }, (_, i) => ({
  kind: "assistant",
  text: `OLD MARKER ${String(i + 1).padStart(4, "0")}`,
}));
const windowEntries = Array.from({ length: WINDOW_COUNT }, (_, i) => ({
  kind: "assistant",
  text: `recent reply ${String(i + 1).padStart(3, "0")}\nsecond\nthird\nfourth`,
}));

const id = "paging-test";
writeFileSync(
  join(sessionDir, `${id}.entries`),
  [...oldEntries, ...windowEntries].map((e) => JSON.stringify(e)).join("\n") + "\n",
  { encoding: "utf8" },
);
const now = new Date().toISOString();
writeFileSync(
  join(sessionDir, `${id}.json`),
  JSON.stringify({
    id,
    name: "paging test",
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
    pagedBase: OLD_COUNT,
    history: [],
    queue: [],
  }),
  { encoding: "utf8" },
);

const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
};

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts", "--resume", id], {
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

function visible(): string {
  return output.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "");
}

const checks: Record<string, boolean> = {};

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "");
let mark = 0;
function fresh(): string {
  const delta = output.slice(mark);
  mark = output.length;
  return delta;
}

await wait(1200);
checks["resumed: newest reply visible at bottom"] = strip(output).includes("recent reply 150");
fresh();

// Ctrl+Home jumps the chat to the top, paging older entries in from the log
// (plain Home belongs to the input caret; see dispatch.ts). The window
// slides by the scroll amount, so each press moves the view without jumps.
proc.terminal!.write("\x1b[1;5~");
await wait(500);
proc.terminal!.write("\x1b[1;5~");
await wait(500);
proc.terminal!.write("\x1b[1;5~");
await wait(500);
checks["scroll-up pages OLD entries from the log"] = strip(output).includes("OLD MARKER");

proc.terminal!.write("\x1b[1;5~");
await wait(500);
proc.terminal!.write("\x1b[1;5~");
await wait(500);
checks["keeps paging to the oldest entry"] = strip(output).includes("OLD MARKER 0001");
fresh();

// Ctrl+End returns to the live bottom: the redrawn rows must show the newest.
proc.terminal!.write("\x1b[4;5~");
await wait(500);
checks["End returns to the newest reply"] = strip(fresh()).includes("recent reply 150");

proc.terminal!.write("/quit\r");
await wait(1500);
checks["exit dump includes evicted history"] = strip(fresh()).includes("OLD MARKER 0001");

proc.kill();
server.stop();
rmSync(profile, { recursive: true, force: true });

let failed = false;
for (const [name, ok] of Object.entries(checks)) {
  if (!ok) failed = true;
  console.log(`${name}: ${ok}`);
}
process.exit(failed ? 1 : 0);
