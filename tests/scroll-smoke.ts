import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { decodeKeys } from "../src/keys";

const workspace = mkdtempSync(join(tmpdir(), "cucode-scroll-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-scroll-profile-"));

let output = "";
const main = join(process.cwd(), "src", "main.ts");

const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: "http://127.0.0.1:43220/v1",
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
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

function statusLine(slice: string): string {
  // Take the text of the last positioned line update (the status row is the
  // last row written), falling back to the final newline-delimited line for
  // full redraws.
  const parts = slice.split(/\x1b\[\d+;1H/);
  const last = parts[parts.length - 1] ?? "";
  const clean = last.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const lines = clean.split("\n");
  return lines[lines.length - 1] ?? "";
}

proc.terminal!.write("/help\r");
await wait(500);

const baseline = output.length;
proc.terminal!.write("\x1b[5~");
await wait(200);
const pageUpShown = statusLine(output.slice(baseline)).includes("↑");

const baseline2 = output.length;
proc.terminal!.write("\x1b[1;5F"); // Ctrl+End: chat bottom (End alone moves the input caret)
await wait(200);
const endShown = !statusLine(output.slice(baseline2)).includes("↑");

// The scrollbar lives in the last column, so it only survives if the writer never
// emits ESC[K after a full-width row (that erase eats the bar, or the next row).
const barAfterPageUp = /[│█]/.test(output.slice(baseline, baseline2));
const barAfterEnd = /[│█]/.test(output.slice(baseline2));

const baseline3 = output.length;
proc.terminal!.write("\x1b[1;5H"); // Ctrl+Home: chat top
await wait(200);
const homeShown = statusLine(output.slice(baseline3)).includes("↑");

const baseline4 = output.length;
proc.terminal!.write("\x1b[1;5F"); // Ctrl+End: bottom again
await wait(200);
const endAgainShown = !statusLine(output.slice(baseline4)).includes("↑");

const baseline5 = output.length;
proc.terminal!.write("\x1b[<64;5;10M");
await wait(200);
const wheelUpShown = statusLine(output.slice(baseline5)).includes("↑");

const baseline6 = output.length;
proc.terminal!.write("\x1b[<65;5;10M");
await wait(200);
const wheelDownShown = !statusLine(output.slice(baseline6)).includes("↑");

const legacyWheelUp = decodeKeys("\x1bM\x60\x25\x0a")[0];
const legacyWheelDown = decodeKeys("\x1bM\x61\x25\x0a")[0];
const legacyRelease = decodeKeys("\x1bM\x23\x25\x0a")[0];
const legacyWheelUpParsed =
  legacyWheelUp?.kind === "mouse" && legacyWheelUp.button === 64 && legacyWheelUp.press;
const legacyWheelDownParsed =
  legacyWheelDown?.kind === "mouse" && legacyWheelDown.button === 65 && legacyWheelDown.press;
const legacyReleaseParsed =
  legacyRelease?.kind === "mouse" && legacyRelease.button === 3 && !legacyRelease.press;

proc.terminal!.write("\x03");
await proc.exited;

console.log("--- checks ---");
console.log("PageUp scrolls:", pageUpShown);
console.log("scrollbar drawn after PageUp:", barAfterPageUp);
console.log("scrollbar drawn after End:", barAfterEnd);
console.log("End jumps to bottom:", endShown);
console.log("Home jumps to top:", homeShown);
console.log("End jumps to bottom again:", endAgainShown);
console.log("Mouse wheel up scrolls:", wheelUpShown);
console.log("Mouse wheel down scrolls:", wheelDownShown);
console.log("Legacy X10 wheel up parsed:", legacyWheelUpParsed);
console.log("Legacy X10 wheel down parsed:", legacyWheelDownParsed);
console.log("Legacy X10 release parsed:", legacyReleaseParsed);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
