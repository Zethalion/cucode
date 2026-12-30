// Thinking-level picker smoke: clicking the status row's think segment opens a
// centered picker with the available levels; choosing one updates and saves
// config.thinkingLevel (and the status row follows), Esc dismisses, and the
// choice can be flipped back. The mock provider never answers, so no turn
// interferes.
export {};
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43288;
const server = Bun.serve({ port: PORT, fetch: () => new Response("no", { status: 404 }) });

const profile = mkdtempSync(join(tmpdir(), "cucode-thinkpick-profile-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};
// The diff renderer only rewrites changed rows, so to read the CURRENT
// screen force a full redraw (resize) and sample after the last clear.
const screenNow = async (): Promise<string> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  return clean(output.slice(output.lastIndexOf("\x1b[2J")));
};
// Click the think word wherever it sits on the status row. The redrawn
// screen has no newlines (row updates use cursor positioning), so derive
// the column from the parsed ctx width: speed(11) + sep(5) + ctx + sep(5).
// A status-row info note lives 4000 + 40ms/char (see info()), so a fixed
// sleep can sample the row while the note still covers it. Poll instead:
// the readout is back the moment the note expires.
const waitStatusRow = async (): Promise<string> => {
  for (let i = 0; i < 40; i += 1) {
    const scr = await screenNow();
    if (/ctx [\d,]+\/[\d,]+/.test(scr)) return scr;
    await wait(250);
  }
  return screenNow();
};
const clickThinkSegment = async (): Promise<void> => {
  const scr = await waitStatusRow();
  const ctxMatch = scr.match(/ctx [\d,]+\/[\d,]+/);
  if (!ctxMatch) {
    console.log("DEBUG screen tail:", JSON.stringify(scr.split(/[\r\n]+/).slice(-4)));
    throw new Error("no ctx segment on status row");
  }
  const col = "— tok/s avg".length + 5 + ctxMatch[0].length + 5 + 2;
  proc.terminal!.write(`\x1b[<0;${col};30M\x1b[<0;${col};30m`);
  await wait(300);
};

await wait(1200);
// Enter on the launch chooser picks the default code surface, which is the
// screen that carries the think segment on its status row.
proc.terminal!.write("\r");
await wait(400);

await clickThinkSegment();
check("click opens the picker", clean(output).includes("┌─ thinking level"));
check("picker marks the current level", clean(output).includes("▸ auto"));

proc.terminal!.write("\x1b"); // Esc dismisses
await wait(300);
check("esc closes the picker", !(await screenNow()).includes("thinking level"));

await clickThinkSegment();
proc.terminal!.write("5"); // high (auto, none, low, medium, high, max)
await wait(350);
const saved = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("choice 5 saves high to config", saved.thinkingLevel === "high");
check("info line confirms", clean(output).includes("Thinking level set to high."));
// The info line trails the status row until its notice expires; wait for the
// plain readout to return before sampling it.
// The info note trails the status row for 4000 + 40ms/char (~6.2s here);
// waitStatusRow polls until the plain readout is back instead of guessing.
check("status row follows", (await waitStatusRow()).includes("think high"));
check("status row paints high in orange", output.includes("\x1b[38;2;255;165;0mthink high"));

// Reopen: the picker must be pre-selected on high now; Enter keeps it.
await clickThinkSegment();
check("reopens pre-selected on high", clean(output).includes("▸ high"));
proc.terminal!.write("\r");
await wait(300);

// Flip to max with the wheel, then apply.
await clickThinkSegment();
proc.terminal!.write("\x1b[<65;50;20M\x1b[<65;50;20m"); // wheel down
await wait(200);
proc.terminal!.write("\r");
await wait(350);
const maxSaved = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("wheel moves to max and Enter applies", maxSaved.thinkingLevel === "max");

// And flip back to auto with digit 1.
await clickThinkSegment();
proc.terminal!.write("1");
await wait(350);
const autoSaved = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("digit 1 flips back to auto", autoSaved.thinkingLevel === "auto");
check("status row follows auto", (await waitStatusRow()).includes("think auto"));
check("status row paints auto bright white", output.includes("\x1b[97mthink auto"));

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
