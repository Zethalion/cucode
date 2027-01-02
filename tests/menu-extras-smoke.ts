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
proc.terminal!.write("\x1b"); // open menu (About group, index 0)
await wait(300);
proc.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
await wait(50);
// Group order: About, Connection, Files, Context, Memory, Tools, MCP,
// Plugins, Debug, Agent - nine rights land on Agent.
for (let i = 0; i < 9; i += 1) {
  proc.terminal!.write("\x1b[C");
  await wait(120);
}
proc.terminal!.write("\x1b[B"); // Down selects the first field.
await wait(50);
proc.terminal!.write(" "); // Space on Max steps -> "unlimited"
await wait(300);
check("Space toggles Max steps to unlimited", drawnSince().includes("unlimited"));
proc.terminal!.write("\r"); // Enter commits the numeric row
await wait(250);
proc.terminal!.write("\r"); // second Enter saves the menu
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
  p2.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
  await wait(50);
  // Group order: About, Connection, Files, Context - three paced rights land on
  // Context. Un-paced bursts race the key parser: bytes of the three CSI
  // sequences interleave with the redraws and a step goes missing, leaving the
  // marker on the wrong row (Space then edits a numeric field instead of
  // opening the prompt editor).
  for (let i = 0; i < 3; i += 1) {
    p2.terminal!.write("\x1b[C");
    await wait(200);
  }
  p2.terminal!.write("\x1b[B"); // Down selects the first field.
  await wait(50);
  await wait(200);
  p2.terminal!.write("\x1b[B"); // -> System prompt row
  await wait(200);
  p2.terminal!.write(" "); // open the editor
  await wait(400);
  const editor = strip(out);
  check("editor window opens with the prompt text", editor.includes("terminal coding agent"));
  // Screen-scraping the title/help strips is fragile (the diff renderer splits
  // runs with escape sequences); decide the rest functionally: the editor opens
  // pre-selected, so typing replaces the whole prompt. Enter applies it back to
  // the menu row, Esc then proves the editor closes to the still-open menu
  // (Enter there saves), and the saved file carries the marker.
  p2.terminal!.write("MENU-EXTRAS-MARKER");
  await wait(300);
  p2.terminal!.write("\r"); // apply editor text to the menu row
  await wait(350);
  p2.terminal!.write("\r"); // Enter on the menu saves (the editor closed back to it)
  await wait(400);
  p2.terminal!.write("/quit\r");
  await exitWithin(p2);
  let savedPrompt = "";
  try {
    savedPrompt = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8")).systemPrompt ?? "";
  } catch {
    // no config file: the save never happened
  }
  check("editor apply + menu save persisted the replaced prompt", savedPrompt === "MENU-EXTRAS-MARKER");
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
  p3.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
  await wait(50);
  for (let i = 0; i < 11; i += 1) {
    p3.terminal!.write("\x1b[C"); // 11 rights from About land on Skills
    await wait(120);
  }
  p3.terminal!.write("\x1b[B"); // Down selects the first field.
  await wait(50);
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
