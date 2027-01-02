// Memory manager smoke: open the config menu, reach the Memory submenu's
// Records row, Space into the manager, create a record with the keyboard,
// verify it lands in the real sqlite DB, then delete it and verify removal.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const PORT = 43282;
const server = Bun.serve({
  port: PORT,
  fetch: () => new Response("not found", { status: 404 }),
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-memmgr-ws-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-memmgr-profile-"));
const memDir = join(profile, ".cucode");
const dbPath = join(memDir, "memory.db");
const mdPath = join(memDir, "MEMORY.md");

let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_MEMORY_DB: dbPath,
    CUCODE_MEMORY_MD: mdPath,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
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
const clean = (text = output) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const waitFor = async (predicate: () => boolean, timeoutMs = 5000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(50);
  }
  return false;
};

// Dismiss the startup mode chooser only after it has rendered. Plugin startup
// can take longer than a fixed delay on a cold Bun process.
await waitFor(() => clean().includes("choose a mode"));
const modeStart = output.length;
proc.terminal!.write("\r");
await waitFor(() => clean(output.slice(modeStart)).includes("Code mode active"));

// Open the menu, walk to the Memory submenu, select the Records row, Space.
const menuStart = output.length;
proc.terminal!.write("\x1b");
await waitFor(() => clean(output.slice(menuStart)).includes("GitHub"));
proc.terminal!.write("\x1b[A"); // Up selects the submenu name bar.
await wait(50);
for (let i = 0; i < 4; i += 1) {
  proc.terminal!.write("\x1b[C"); // right: About -> Connection -> Files -> Context -> Memory
  await wait(120);
}
proc.terminal!.write("\x1b[B"); // Down selects the first field.
await wait(50);
for (let i = 0; i < 4; i += 1) {
  proc.terminal!.write("\x1b[B"); // down: chat memory -> inject -> scope -> chars -> Records
  await wait(100);
}
await wait(200);
const menuReady = clean().includes("manage…");
proc.terminal!.write(" "); // Space opens the manager
await wait(300);

check("records row reachable in the Memory submenu", menuReady);
check("manager opened from the menu", clean().includes("memory records (0)"));

// Create: n -> form; the content field is focused for new records.
proc.terminal!.write("n");
await wait(250);
check("new-record form shown", clean().includes("memory — new record"));
proc.terminal!.write("buy milk after work");
await wait(250);
proc.terminal!.write("\r"); // save
await wait(350);
check("create confirmed on screen", clean().includes("Created #1"));
check("list now counts one", clean().includes("memory records (1)"));

// The record must be in the real database.
const db1 = new DatabaseSync(dbPath, { readOnly: true });
const got = db1.prepare("select content, kind from memories").get() as
  | { content: string; kind: string }
  | undefined;
db1.close();
check("record persisted in sqlite", got?.content === "buy milk after work" && got?.kind === "note");

// View + delete via keys, then verify the DB is empty again.
proc.terminal!.write("\r"); // Enter on the selected row -> view
await wait(250);
check("view mode shows the record", clean().includes("#1 · note") && clean().includes("buy milk after work"));
proc.terminal!.write("d"); // delete from view
await wait(350);
check("delete confirmed on screen", clean().includes("Deleted #1"));

const db2 = new DatabaseSync(dbPath, { readOnly: true });
const left = (db2.prepare("select count(*) as c from memories").get() as { c: number }).c;
const events = (db2.prepare("select count(*) as c from memory_events where what like 'del%'").get() as { c: number }).c;
db2.close();
check("record removed from sqlite", left === 0);
check("delete logged in memory events", events >= 1);

// Esc closes the manager and leaves the config menu behind it.
const beforeEsc = output.length;
proc.terminal!.write("\x1b");
await wait(250);
check(
  "Esc closed the manager, menu still open",
  !output.slice(beforeEsc).includes("memory records") &&
    output.slice(beforeEsc).includes("[Memory]"),
);

// The config menu is still open: one more Esc closes it, then /quit lands.
proc.terminal!.write("\x1b");
await wait(250);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
