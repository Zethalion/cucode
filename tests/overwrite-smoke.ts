// Overwrite cursor smoke: Insert toggles the mode end-to-end. Insert mode
// must show the native bright-white block cursor (DECSCUSR + OSC 12);
// overwrite mode hides it, paints a blinking ▒ checkerboard over the input,
// and typing replaces the character under the cursor.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43284;
const server = Bun.serve({ port: PORT, fetch: () => new Response("no", { status: 404 }) });

const workspace = mkdtempSync(join(tmpdir(), "cucode-overwrite-ws-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-overwrite-profile-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};
const plain = () => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser into the code composer
await wait(300);

check("insert mode sets bright white block cursor", output.includes("\x1b[1 q") && output.includes("\x1b]12;#FFFFFF"));
// The alt-screen switch resets terminal cursor style/color, and startup
// notices (autoBindProfile) drew a frame on the main screen before it; the
// first alt-screen frame must re-emit the block cursor, not trust the memo.
const afterAlt = output.slice(output.lastIndexOf("\x1b[?1049h"));
check(
  "initial cursor after alt-screen switch is the bright white block",
  afterAlt.includes("\x1b[1 q") && afterAlt.includes("\x1b]12;#FFFFFF"),
);

proc.terminal!.write("abc");
await wait(300);

proc.terminal!.write("\x1b[2~"); // Insert -> overwrite
await wait(700); // allow both blink phases to land one frame each
check("insert key toggles overwrite", plain().includes("Overwrite:"));
check("overwrite hides the terminal cursor", output.includes("\x1b[?25l"));
check("checkerboard block painted", plain().includes("abc▒"));

// Ctrl-Left jumps to the start of the word "abc"; typing X there must
// replace the "a" (Home would scroll the transcript instead).
proc.terminal!.write("\x1b[1;5D");
await wait(200);
proc.terminal!.write("X");
await wait(300);
// The "b" hides behind the blinking ▒ marker, so accept either phase.
check(
  "typing replaces the char under the cursor",
  /❯ X[▒b]c/.test(plain()),
);

const beforeRestore = output.length;
proc.terminal!.write("\x1b[2~"); // Insert -> back to insert mode
await wait(400);
check("second toggle restores insert", plain().includes("Insert:"));
// ConPTY re-encodes ?25h, so assert on the DECSCUSR shape we emit with it.
check("block cursor restored", output.slice(beforeRestore).includes("\x1b[1 q"));

// Home/End drive the input caret now (Ctrl+Home/End scroll the chat):
// jump left, type Z, jump right, type Q -> "ZXbcQ".
proc.terminal!.write("\x1b[H");
await wait(200);
proc.terminal!.write("Z");
await wait(200);
proc.terminal!.write("\x1b[F");
await wait(200);
proc.terminal!.write("Q");
await wait(250);
check("home/end move the input caret", plain().includes("❯ ZXbcQ"));

// Clear the input (backspaces from the end) so /quit is a command, not a
// chat prompt.
proc.terminal!.write("\x7f\x7f\x7f\x7f\x7f");
await wait(200);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

check("quit restores the default cursor", output.includes("\x1b[0 q"));

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
