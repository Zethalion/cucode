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
  const clean = slice.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  const lines = clean.split("\n");
  return lines[lines.length - 1] ?? "";
}

proc.terminal.write("/help\r");
await wait(500);

const baseline = output.length;
proc.terminal.write("\x1b[5~");
await wait(200);
const pageUpShown = statusLine(output.slice(baseline)).includes("↑");

const baseline2 = output.length;
proc.terminal.write("\x1b[4~");
await wait(200);
const endShown = !statusLine(output.slice(baseline2)).includes("↑");

const baseline3 = output.length;
proc.terminal.write("\x1b[1~");
await wait(200);
const homeShown = statusLine(output.slice(baseline3)).includes("↑");

const baseline4 = output.length;
proc.terminal.write("\x1b[4~");
await wait(200);
const endAgainShown = !statusLine(output.slice(baseline4)).includes("↑");

const wheelUp = decodeKeys("\x1b[<65;5;10>M")[0];
const wheelDown = decodeKeys("\x1b[<66;5;10>M")[0];
const wheelUpParsed = wheelUp?.kind === "mouse" && wheelUp.button === 65 && wheelUp.press;
const wheelDownParsed = wheelDown?.kind === "mouse" && wheelDown.button === 66 && wheelDown.press;

proc.terminal.write("\x03");
await proc.exited;

console.log("--- checks ---");
console.log("PageUp scrolls:", pageUpShown);
console.log("End jumps to bottom:", endShown);
console.log("Home jumps to top:", homeShown);
console.log("End jumps to bottom again:", endAgainShown);
console.log("Mouse wheel up parsed:", wheelUpParsed);
console.log("Mouse wheel down parsed:", wheelDownParsed);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
