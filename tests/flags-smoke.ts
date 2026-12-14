// Startup flag validation: unknown flags are reported with a "did you mean"
// hint but do not block launch; known resume flags (--resume, -r, = forms)
// never warn.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const profiles: string[] = [];
let lastRaw = ""; // raw (unstripped) output of the most recent runWith

function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

// Each run gets its own profile: otherwise later runs resume the earlier
// runs' saved sessions, and a resumed transcript (with its warning entry)
// would skew the checks.
async function runWith(args: string[], quitKeys = "/quit\r"): Promise<string> {
  const profile = mkdtempSync(join(tmpdir(), "cucode-flags-"));
  profiles.push(profile);
  let output = "";
  const proc = Bun.spawn(["bun", "src/main.ts", ...args], {
    cwd: process.cwd(),
    env: { ...process.env, USERPROFILE: profile, CUCODE_PROVIDER_URL: "http://127.0.0.1:43218/v1", CUCODE_MODEL: "mock-model", CUCODE_MAX_CONTEXT: "4096" },
    terminal: {
      cols: 100,
      rows: 30,
      data(_term, data) {
        output += data.toString();
      },
    },
  });
  await wait(700);
  try {
    proc.terminal!.write(quitKeys); // already gone for --help runs
  } catch {
    // ignore
  }
  await proc.exited;
  lastRaw = output;
  return stripAnsi(output);
}

// 1. Typo: warned with a suggestion, app still starts.
const typo = await runWith(["--resum"]);
// 2. Valid long form: no warning; empty profile proves the resume ran.
const long = await runWith(["--resume", "last"]);
// 3. Valid short forms (= form and bare): no warning.
const short = await runWith(["-r=last"]);
const bare = await runWith(["-r"]);
// 4. Help flags: usage on plain stdout, no TUI, clean exit.
const help = await runWith(["--help"]);
const helpShort = await runWith(["-h"]);
// 5. Typo toward help still gets a suggestion.
const helpTypo = await runWith(["--hep"]);
// 6. Version flag: prints the package.json version, no TUI.
const pkgVersion = JSON.parse(readFileSync("package.json", "utf8")).version as string;
const version = await runWith(["--version"]);
const versionShort = await runWith(["-v"]);
// 7. Typo toward version still gets a suggestion.
const versionTypo = await runWith(["--versio"]);
// 8. Positional prompt: seeds the input box, does not auto-send. Ctrl-C
//    quits without appending to the seeded text.
const seeded = await runWith(["fix", "the", "build"], "\x03");
// 9. The --resume id is consumed by the flag, never seeded as a prompt.
const resumeNotSeeded = await runWith(["--resume", "last"]);
// 10. Unicode seed: accents, quotes, and a wide emoji render at launch, and
//     one backspace deletes the surrogate pair whole (no U+FFFD orphan).
const uni = await runWith(['héllo "world" 🚀'], "\x7f\x03"); // backspace, then quit

// 11. CJK + ZWJ family + combining accent seed: renders whole at launch, the
//     cursor lands on the correct display column (15, not the code-unit count
//     22 the old width math produced), and three backspaces delete the
//     accented character, the space, and the family as single units.
const SEED2 = "你好 🚀 \u{1F468}\u200D\u{1F469}\u200D\u{1F467} é";
const uni2 = await runWith([SEED2], "\x7f\x7f\x7f\x03");
const lastBox = uni2.slice(uni2.lastIndexOf("❯ "));
const firstCursor = (lastRaw.match(/\x1b\[\d+;\d+H/) ?? ["(none)"])[0];

console.log("--- checks ---");
console.log("typo warned:", typo.includes("Ignoring unknown flag"));
console.log("typo suggests --resume:", typo.includes("did you mean --resume?"));
console.log("typo still starts:", typo.includes("❯"));
console.log("--resume last: no warning:", !long.includes("Ignoring unknown flag"));
console.log("--resume last: resume attempted:", long.includes("No saved sessions found."));
console.log("-r=last: no warning:", !short.includes("Ignoring unknown flag"));
console.log("bare -r: no warning:", !bare.includes("Ignoring unknown flag"));
console.log("--help prints usage:", help.includes("Usage: cucode") && help.includes("-r, --resume"));
console.log("--help skips the TUI:", !help.includes("❯"));
console.log("-h prints usage:", helpShort.includes("Usage: cucode"));
console.log("--hep suggests --help:", helpTypo.includes("did you mean --help?"));
console.log("--version prints version:", version.includes(`cucode ${pkgVersion}`));
console.log("--version skips the TUI:", !version.includes("❯"));
console.log("-v prints version:", versionShort.includes(`cucode ${pkgVersion}`));
console.log("--versio suggests --version:", versionTypo.includes("did you mean --version?"));
console.log("positional seeds input box:", seeded.includes("❯ fix the build"));
console.log("positional not auto-sent:", !seeded.includes("user     ›"));
console.log("--resume id not seeded:", !resumeNotSeeded.includes("❯ last"));
console.log("unicode seed renders:", uni.includes('❯ héllo "world" 🚀'));
console.log("unicode backspace clean:", !uni.includes("\uFFFD") && uni.includes('héllo "world"'));
console.log("cjk/zwj seed renders:", uni2.includes("❯ " + SEED2));
console.log("cjk cursor column correct:", firstCursor === "\x1b[29;15H");
console.log("clusters delete whole:", lastBox.includes("你好 🚀") && !lastBox.includes("👨") && !lastBox.includes("\u0301"));
console.log("no replacement glyphs:", !uni2.includes("\uFFFD"));

for (const profile of profiles) rmSync(profile, { recursive: true, force: true });
