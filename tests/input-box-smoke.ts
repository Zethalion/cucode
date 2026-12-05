import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const profile = mkdtempSync(join(tmpdir(), "cucode-input-box-"));
let output = "";

const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: "http://127.0.0.1:43218/v1",
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: {
    cols: 60,
    rows: 20,
    data(_term, data) {
      output += data.toString();
    },
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

proc.terminal.write("x".repeat(150));
await wait(400);
proc.terminal.write("\x03");
await proc.exited;

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const backgroundCount = (output.match(/\x1b\[48;5;236m/g) ?? []).length;

console.log("--- checks ---");
console.log("input box borderless:", !clean.includes("┌") && !clean.includes("└"));
console.log("dark gray background:", backgroundCount >= 3);
console.log("multi-line box:", backgroundCount >= 3);

rmSync(profile, { recursive: true, force: true });
