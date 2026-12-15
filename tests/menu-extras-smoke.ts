// Config-menu extras smoke: the live TUI flow for the three interactive
// additions — Space toggling "unlimited" on Max steps (saved as 0), the
// system-prompt edit window (opens pre-selected, Esc closes back to the
// menu), and the selection marker moving through read-only skill rows.
export {};
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43287;

const server = Bun.serve({
  port: PORT,
  async fetch() {
    // POST chat and nothing else: detection probes get 404s, which is fine.
    return new Response("{}", { status: 404 });
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-menu-extras-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-menu-extras-ws-"));
const main = join(process.cwd(), "src", "main.ts");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Quit can race a window that still owns the keyboard, so give /quit a
// moment and fall back to Ctrl-C (which quits from every layer).
async function exitWithin(p: ReturnType<typeof Bun.spawn>, ms = 4000): Promise<void> {
  const exited = await Promise.race([p.exited.then(() => true), wait(ms).then(() => false)]);
  if (exited) return;
  try {
    p.terminal!.write("\x03");
  } catch {
    // already gone
  }
  await Promise.race([p.exited, wait(3000)]);
}
const strip = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;? ]*[A-Za-z]/g, "");

let output = "";
const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 110, rows: 30, data(_t, d) { output += d.toString(); } },
});

// Only what has been drawn since the last call: the screens are diffs.
let mark = 0;
const drawnSince = () => {
  const chunk = output.slice(mark);
  mark = output.length;
  return strip(chunk);
};

const results: string[] = [];
const check = (name: string, pass: boolean) =>
  results.push(`${pass ? "✓" : "✗"} ${name}`);

await wait(1500);
drawnSince();

// --- Agent submenu: Space toggles Max steps to unlimited, Enter saves 0 ---
proc.terminal!.write("\x1b"); // open menu (Connection group, index 0)
await wait(300);
for (let i = 0; i < 7; i += 1) {
  proc.terminal!.write("\x1b[C"); // -> Agent (MCP now sits between Skills and Debug)
  await wait(120);
}
proc.terminal!.write(" "); // Space on Max steps -> "unlimited"
await wait(300);
check("Space toggles Max steps to unlimited", drawnSince().includes("unlimited"));
proc.terminal!.write("\r"); // save
await wait(300);
drawnSince();
proc.terminal!.write("/quit\r");
await exitWithin(proc);
const saved = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("unlimited saved as maxSteps 0", saved.maxSteps === 0);

// --- Context submenu: Space on System prompt opens the edit window ---
{
  let out = "";
  const p2 = Bun.spawn(["bun", main], {
    cwd: workspace,
    env: {
      ...process.env,
      USERPROFILE: profile,
      CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
      CUCODE_MODEL: "mock-model",
      CUCODE_MAX_CONTEXT: "4096",
    },
    terminal: { cols: 110, rows: 30, data(_t, d) { out += d.toString(); } },
  });
  await wait(1500);
  p2.terminal!.write("\x1b"); // open menu
  await wait(300);
  p2.terminal!.write("\x1b[C"); // -> Context
  await wait(200);
  p2.terminal!.write("\x1b[B"); // -> System prompt row
  await wait(200);
  p2.terminal!.write(" "); // open the editor
  await wait(400);
  const editor = strip(out);
  check("editor window opens with its title", editor.includes("system prompt"));
  check("editor shows the prompt text", editor.includes("terminal coding agent"));
  check("editor help strip present", editor.includes("Ctrl-A select all"));
  const beforeClose = out.length;
  p2.terminal!.write("\x1b"); // Esc closes the editor, menu stays
  await wait(400);
  // The menu's own help row is redrawn once the editor is gone.
  check("editor closed back to the menu", strip(out.slice(beforeClose)).includes("←→ submenu"));
  p2.terminal!.write("\x1b"); // Esc closes the menu too
  await wait(200);
  p2.terminal!.write("/quit\r");
  await exitWithin(p2);
}

// --- Skills submenu: the marker moves onto read-only rows ---
{
  let out = "";
  const p3 = Bun.spawn(["bun", main], {
    cwd: workspace,
    env: {
      ...process.env,
      USERPROFILE: profile,
      CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
      CUCODE_MODEL: "mock-model",
      CUCODE_MAX_CONTEXT: "4096",
    },
    terminal: { cols: 110, rows: 30, data(_t, d) { out += d.toString(); } },
  });
  await wait(1500);
  p3.terminal!.write("\x1b");
  await wait(300);
  for (let i = 0; i < 4; i += 1) {
    p3.terminal!.write("\x1b[C"); // -> Skills
    await wait(120);
  }
  p3.terminal!.write("\x1b[B"); // -> Skills home (read-only)
  await wait(300);
  // Only the most recently redrawn rows count: the incremental renderer
  // rewrites just the changed line, so the accumulated stream still holds
  // the older frame where the marker sat on "Skills index".
  const lastFrame = strip(out.slice(-4000));
  const rows = lastFrame
    .split(/[\r\n]/)
    .filter((l) => l.includes("▸") && !l.includes("❯"));
  check(
    "read-only skill row carries the selection marker",
    rows.some((l) => l.includes("Skills home")),
  );
  p3.terminal!.write("\x1b"); // close the menu first: /quit must reach the input line
  await wait(200);
  p3.terminal!.write("/quit\r");
  await exitWithin(p3);
}

server.stop(true);
for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);
rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
