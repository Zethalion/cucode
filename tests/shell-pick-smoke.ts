// Shell picker smoke: clicking the status row's shell segment opens a
// centered picker; choosing PowerShell updates and saves config.shell (and
// the status row follows), Esc dismisses, and the choice can be flipped
// back. The mock provider never answers, so no turn interferes.
export {};
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43287;
const server = Bun.serve({ port: PORT, fetch: () => new Response("no", { status: 404 }) });

const profile = mkdtempSync(join(tmpdir(), "cucode-shellpick-profile-"));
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
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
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
// Click the shell word wherever it sits on the status row. The redrawn
// screen has no newlines (row updates use cursor positioning), so derive
// the column from the parsed ctx and think widths: speed(11) + sep(5) + ctx
// + sep(5) + think + sep(5).
const clickShellSegment = async (): Promise<void> => {
  const scr = await screenNow();
  const ctxMatch = scr.match(/ctx [\d,]+\/[\d,]+/);
  if (!ctxMatch) throw new Error("no ctx segment on status row");
  const thinkMatch = scr.match(/think [a-z]+/);
  const thinkWidth = thinkMatch ? thinkMatch[0].length + 5 : 0;
  const col = "— tok/s avg".length + 5 + ctxMatch[0].length + 5 + thinkWidth + 2;
  proc.terminal!.write(`\x1b[<0;${col};30M\x1b[<0;${col};30m`);
  await wait(300);
};

await wait(1200);
// Enter on the launch chooser picks the default code surface, which is the
// screen that carries the shell segment on its status row.
proc.terminal!.write("\r");
await wait(400);

await clickShellSegment();
check("click opens the picker", clean(output).includes("┌─ tool shell"));
check("picker marks the current shell", clean(output).includes("▸ Git Bash"));

proc.terminal!.write("\x1b"); // Esc dismisses
await wait(300);
check("esc closes the picker", !(await screenNow()).includes("tool shell"));

await clickShellSegment();
proc.terminal!.write("2"); // PowerShell
await wait(350);
const saved = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("choice 2 saves pwsh to config", saved.shell === "pwsh");
check("info line confirms", clean(output).includes("Tool shell set to pwsh."));
// The info line trails the status row until its notice expires; wait for the
// plain readout to return before sampling it.
await wait(5500);
check("status row follows", (await screenNow()).includes("·  pwsh  ·"));

// Reopen: the picker must be pre-selected on PowerShell now; Enter keeps it.
await clickShellSegment();
check("reopens pre-selected on pwsh", clean(output).includes("▸ PowerShell"));
proc.terminal!.write("\r");
await wait(300);

// And flip back: reopen, arrow wraps to Git Bash, Enter applies.
await clickShellSegment();
proc.terminal!.write("\x1b[B");
await wait(200);
proc.terminal!.write("\r");
await wait(350);
const back = JSON.parse(readFileSync(join(profile, ".cucode", "config.json"), "utf8"));
check("can flip back to bash", back.shell === "bash");

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
