// Isolated settings home so plugin state is saved into a throwaway config,
// never the developer's real ~/.cucode/config.json.
import { mkdtempSync as mkHome, readFileSync, rmSync as rmHome } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const home = mkHome(join(tmpdir(), "cucode-plugins-smoke-"));
process.env.CUCODE_HOME = home;
process.env.USERPROFILE = home;
process.on("exit", () => {
  try {
    rmHome(home, { recursive: true, force: true });
  } catch {}
});

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_HOME: home,
    USERPROFILE: home,
    CUCODE_UPDATE_CHECK: "off",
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
proc.terminal!.write("/plugins\r");
await wait(600);
proc.terminal!.write("/plugins disable context-compaction\r");
await wait(900);
proc.terminal!.write("/compact\r");
await wait(400);
proc.terminal!.write("/plugins enable context-compaction\r");
await wait(900);

// Disable persona-chat, then open the config menu on its Plugins tab and save:
// chat config rows disappear with that plugin, and saveMenu must still validate.
proc.terminal!.write("/plugins disable persona-chat\r");
await wait(900);
proc.terminal!.write("\x1b");
await wait(200);
proc.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
await wait(50);
for (let i = 0; i < 7; i += 1) {
  proc.terminal!.write("\x1b[C");
  await wait(40);
}
proc.terminal!.write("\r");
await wait(900);
proc.terminal!.write("/quit\r");
await proc.exited;

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const config = JSON.parse(readFileSync(join(home, ".cucode", "config.json"), "utf8"));
console.log("--- checks ---");
console.log("plugins listed:", clean.includes("context-compaction") && clean.includes("persona-chat"));
console.log("disable reported:", clean.includes("Plugin context-compaction disabled"));
console.log("compact unavailable while disabled:", clean.includes('Command "/compact" is not available'));
console.log("plugin state saved:", config.pluginStates?.["context-compaction"] === true);
console.log("enable reported:", clean.includes("Plugin context-compaction enabled"));
console.log("plugins menu tab shown:", clean.includes("Plugins"));
console.log("menu save with chat plugin off succeeded:", clean.includes("Config saved"));
console.log("persona-chat switch saved:", config.pluginStates?.["persona-chat"] === false);

export {};
process.exit(
  clean.includes("context-compaction") &&
    clean.includes("persona-chat") &&
    clean.includes("Plugin context-compaction disabled") &&
    clean.includes('Command "/compact" is not available') &&
    config.pluginStates?.["context-compaction"] === true &&
    clean.includes("Plugin context-compaction enabled") &&
    clean.includes("Plugins") &&
    clean.includes("Config saved") &&
    config.pluginStates?.["persona-chat"] === false
    ? 0
    : 1,
);
