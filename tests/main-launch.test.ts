import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The suite otherwise covers main.ts indirectly at best: this boots the real
// TUI in a scratch home, runs one command, and exits. If a refactor phase
// breaks startup, input, or command dispatch, this fails loudly.
describe("main.ts launch", () => {
  test("boots, answers /help, quits cleanly", async () => {
    const home = mkdtempSync(join(tmpdir(), "cumain-"));
    mkdirSync(join(home, ".cucode"), { recursive: true });
    writeFileSync(join(home, ".cucode", "config.json"), JSON.stringify({
      providerUrl: "http://127.0.0.1:9/v1",
      model: "smoke-model",
      maxContext: 8192,
    }));
    const CR = String.fromCharCode(13);
    const proc = Bun.spawn([process.execPath, "run", "src/main.ts"], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, CUCODE_HOME: home, CUCODE_UPDATE_CHECK: "off" },
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    const textP = new Response(proc.stdout).text();
    const w = proc.stdin;
    await Bun.sleep(2500);
    w.write("/help" + CR);
    await Bun.sleep(2000);
    w.write("/quit" + CR);
    const exited = await Promise.race([
      proc.exited,
      Bun.sleep(20000).then(() => { proc.kill(); return -1; }),
    ]);
    const out = await textP.catch(() => "");
    // help reaches the user, and quit still exits on its own
    const left = await Promise.race([
      proc.exited,
      Bun.sleep(5000).then(() => -2),
    ]);
    expect(out).toContain("cucode");
    expect(out).toContain("ESC config");
    expect([left, exited].includes(-1) || [left, exited].includes(-2)).toBe(false);
  }, 60000);
});
