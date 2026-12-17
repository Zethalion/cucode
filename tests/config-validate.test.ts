import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateConfigText } from "../src/config";

// The startup config gate: a config.json that will not parse must stop
// cucode before anything connects, with a report that says where the
// damage is and how to repair it. Both halves are pinned: the pure text
// diagnosis and the real halt of the shipped entry point.

describe("config text validation", () => {
  test("a well-formed file passes", () => {
    expect(validateConfigText('{\n  "model": "m"\n}')).toEqual([]);
  });

  test("an empty or whitespace-only file is reported as empty", () => {
    expect(validateConfigText("")).toEqual([
      "the file is empty - it holds nothing to load",
    ]);
    expect(validateConfigText("   \n ")).toEqual([
      "the file is empty - it holds nothing to load",
    ]);
  });

  test("valid JSON that is not an object is called out", () => {
    const problems = validateConfigText("[1,2]");
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("single object");
  });

  test("the classics get line numbers and concrete fixes", () => {
    const comma = validateConfigText('{\n  "model": "m",\n}');
    expect(comma.some((p) => /around line 2:.*trailing comma/.test(p))).toBe(true);
    const comment = validateConfigText('{\n  // note\n  "model": "m"\n}');
    expect(comment.some((p) => /around line 2:.*comments are not allowed/.test(p))).toBe(true);
    const quotes = validateConfigText("{'model': 'm'}");
    expect(quotes.some((p) => /around line 1:.*double quotes/.test(p))).toBe(true);
    const unclosed = validateConfigText('{\n  "model": "m\n}');
    expect(unclosed.some((p) => /around line 2:.*never closed/.test(p))).toBe(true);
  });

  test("an unrecognizable file still yields the parser's words", () => {
    const problems = validateConfigText("{,}");
    expect(problems.length).toBeGreaterThanOrEqual(1);
    expect(problems[0]).toContain("the parser stopped at");
  });
});

const spawnWithConfig = async (
  contents: string,
  args: string[],
): Promise<{ code: number; err: string; out: string }> => {
  const home = mkdtempSync(join(tmpdir(), "cucfg-"));
  mkdirSync(join(home, ".cucode"), { recursive: true });
  writeFileSync(join(home, ".cucode", "config.json"), contents);
  const proc = Bun.spawn([process.execPath, "run", "src/main.ts", ...args], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, CUCODE_HOME: home, CUCODE_UPDATE_CHECK: "off" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  proc.stdin.end();
  const errP = new Response(proc.stderr).text();
  const outP = new Response(proc.stdout).text();
  const code = await Promise.race([
    proc.exited,
    Bun.sleep(15000).then(() => {
      proc.kill();
      return -1;
    }),
  ]);
  return { code, err: await errP, out: await outP };
};

describe("startup config gate", () => {
  test("a broken config.json halts before the app starts", async () => {
    const run = await spawnWithConfig('{\n  "model": "m",\n}\n', []);
    expect(run.code).toBe(1);
    expect(run.err).toContain("cucode stopped at startup");
    expect(run.err).toContain("config.json"); // names the file...
    expect(run.err).toContain("around line 2: trailing comma"); // ...and the how
    expect(run.err).toContain("how to fix");
    // ...and it halts before terminal setup: no alt-screen, no mouse modes.
    expect(run.out).not.toContain("[?1049h");
    expect(run.out).not.toContain("[?1000h");
  }, 30000);

  test("a broken file does not hide --help", async () => {
    const run = await spawnWithConfig("not json at all", ["--help"]);
    expect(run.code).toBe(0);
    expect(run.out).toContain("cucode");
  }, 30000);

  test("a missing config file starts normally (first run)", async () => {
    const home = mkdtempSync(join(tmpdir(), "cucfg-"));
    const proc = Bun.spawn([process.execPath, "run", "src/main.ts", "--help"], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, CUCODE_HOME: home, CUCODE_UPDATE_CHECK: "off" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.stdin.end();
    const code = await Promise.race([
      proc.exited,
      Bun.sleep(15000).then(() => {
        proc.kill();
        return -1;
      }),
    ]);
    expect(code).toBe(0);
  }, 30000);
});
