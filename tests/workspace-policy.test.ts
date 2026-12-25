import { describe, expect, test } from "bun:test";
import { resolve, sep } from "node:path";
import {
  displayPath,
  grantDirFor,
  isGranted,
  isOutside,
  neededPermission,
  shellOutsideTargets,
} from "../src/workspace";

// Platform-neutral absolute paths: resolve() folds them into whatever this OS
// calls absolute, and every expectation is written the same way.
const CWD = resolve("/apps/project");
const OUT = resolve("/apps/other");
const p = (...parts: string[]) => resolve(CWD, ...parts);
const o = (...parts: string[]) => resolve(OUT, ...parts);

const outsidePaths = (command: string) => shellOutsideTargets(command, CWD).map((t) => t.path);

describe("isOutside", () => {
  test("the folder itself and anything under it are inside", () => {
    expect(isOutside(CWD, CWD)).toBe(false);
    expect(isOutside(CWD, p("src", "main.ts"))).toBe(false);
    expect(isOutside(CWD, p("a", "b", "c"))).toBe(false);
  });
  test("parents, siblings and other drives are outside", () => {
    expect(isOutside(CWD, p(".."))).toBe(true);
    expect(isOutside(CWD, resolve("/apps"))).toBe(true);
    expect(isOutside(CWD, resolve("/apps/project-x"))).toBe(true);
    expect(isOutside(CWD, o("x.txt"))).toBe(true);
  });
});

describe("grants", () => {
  test("an 'always' answer covers its own directory, not look-alike names", () => {
    const dir = grantDirFor(o("notes.md"));
    expect(isGranted([dir], o("todo.md"))).toBe(true);
    expect(isGranted([dir], o("deep", "todo.md"))).toBe(true);
    expect(isGranted([dir], resolve("/apps/other-notes", "x.md"))).toBe(false);
  });
  test("matching is case- and separator-insensitive the way the OS is", () => {
    const dir = grantDirFor(o("a", "b.txt"));
    expect(isGranted([dir.replace(/\\/g, "/").toLowerCase()], o("A", "c.txt"))).toBe(true);
  });
  test("a granted root also covers files written straight into it", () => {
    expect(isGranted([OUT], o("x.md"))).toBe(true);
  });
});

describe("displayPath", () => {
  test("inside paths are relative, outside paths stay absolute", () => {
    expect(displayPath(CWD, p("src", "ui.ts"))).toBe(`src${sep}ui.ts`.replace(/\\/g, "/"));
    expect(displayPath(CWD, o("x.md"))).toBe(o("x.md"));
  });
});

describe("shellOutsideTargets", () => {
  test("read-only commands never ask, whatever they name", () => {
    expect(outsidePaths("ls -la ..")).toEqual([]);
    expect(outsidePaths(`cat ${o("README.md")}`)).toEqual([]);
    expect(outsidePaths(`grep -rn TODO ${resolve("/apps")} | head -20`)).toEqual([]);
    expect(outsidePaths("git status")).toEqual([]);
    expect(outsidePaths("du -sh ..")).toEqual([]);
  });
  test("writes inside the workspace never ask", () => {
    expect(outsidePaths("echo hi > notes.md")).toEqual([]);
    expect(outsidePaths(`echo hi > ${p("tmp", "x.txt")}`)).toEqual([]);
    expect(outsidePaths("mkdir -p build/out && cp a.txt build/out/a.txt")).toEqual([]);
    expect(outsidePaths("sed -i 's/a/b/' src/main.ts")).toEqual([]);
  });
  test("a redirect into a relative parent path asks", () => {
    expect(outsidePaths("echo hi > ../scratch/note.md")).toEqual([resolve(CWD, "..", "scratch", "note.md")]);
    expect(outsidePaths(`echo hi >> ${o("log.txt")}`)).toEqual([o("log.txt")]);
  });
  test("stderr redirects are writes too, /dev/null is not", () => {
    expect(outsidePaths("bun test 2> ../logs/run.log")).toEqual([resolve(CWD, "..", "logs", "run.log")]);
    expect(outsidePaths("bun test > /dev/null 2>&1")).toEqual([]);
    expect(outsidePaths("bun test 2>&1 | tail -5")).toEqual([]);
  });
  test("mutating verbs that name an outside path ask", () => {
    expect(outsidePaths(`cp notes.md ${o("backup.md")}`)).toEqual([o("backup.md")]);
    expect(outsidePaths(`mv ${o("a.md")} ${o("b.md")}`)).toEqual([o("a.md"), o("b.md")]);
    expect(outsidePaths(`rm -rf ${resolve("/tmp", "scratch")}`)).toEqual([resolve("/tmp", "scratch")]);
    expect(outsidePaths(`sed -i 's/a/b/' ${o("f.txt")}`)).toEqual([o("f.txt")]);
  });
  test("a quoted Windows-style outside path is still one path", () => {
    const quoted = `"${resolve("/apps/My Docs", "b.txt")}"`;
    expect(outsidePaths(`cp a.txt ${quoted}`)).toEqual([resolve("/apps/My Docs", "b.txt")]);
  });
  test("a cd outside redefines the rest of the line", () => {
    const targets = shellOutsideTargets("cd ../baseline && touch newfile.txt", CWD);
    expect(targets.map((t) => t.path)).toContain(resolve(CWD, "..", "baseline"));
    expect(targets.some((t) => t.how.includes("cd"))).toBe(true);
  });
  test("--directory / -C / -d moves count as reaching outside", () => {
    expect(shellOutsideTargets("git -C ../other status", CWD).map((t) => t.path)).toContain(
      resolve(CWD, "..", "other"),
    );
    expect(shellOutsideTargets("tar -C /apps/other -czf out.tgz .", CWD).length).toBeGreaterThan(0);
    expect(shellOutsideTargets("unzip pkg.zip -d ../vendor", CWD).map((t) => t.path)).toContain(
      resolve(CWD, "..", "vendor"),
    );
  });
  test("a real worktree command from the field asks exactly once per outside path", () => {
    const command =
      "git worktree add ../cucode-baseline 33acdfc0 2>&1 | tail -1 && cd ../cucode-baseline && bun tests/image-smoke.ts";
    const targets = shellOutsideTargets(command, CWD);
    expect(targets.map((t) => t.path)).toContain(resolve(CWD, "..", "cucode-baseline"));
    expect(new Set(targets.map((t) => grantKeyOf(t.path))).size).toBe(targets.length);
  });
  test("a pipeline that stays inside stays silent", () => {
    expect(outsidePaths("bun run typecheck 2>&1 | tail -2 && echo done")).toEqual([]);
    expect(outsidePaths('printf "%s\\n" "a > b" > tmp/x.txt')).toEqual([]);
  });
  test("unknown verbs that name an outside path still ask", () => {
    expect(outsidePaths(`widget --emit ${o("out.bin")}`)).toEqual([o("out.bin")]);
  });

  test("a quoted grep pattern is one word, not a verb plus an outside path", () => {
    // The real shape that fooled the gate: the pattern contains an escaped
    // double quote and a pipe, so closing the word at the inner quote made a
    // stray `from` verb name an outside path built from the leftovers.
    const grep =
      `cd ${CWD} && ls tests/ && grep -ln "from \\"../src/sessions\\"\\|from '../src/sessions'" tests/*.ts | head`;
    expect(outsidePaths(grep)).toEqual([]);
  });
  test("Git Bash doubled-slash Windows flags are flags, not outside paths", () => {
    if (process.platform !== "win32") return;
    // MSYS doubles the slash so taskkill receives /PID and /F: //PID must not
    // resolve to C:\PID and //F must not resolve to C:\F.
    expect(outsidePaths("taskkill //PID 28184 //F 2>&1 | head -10")).toEqual([]);
    expect(outsidePaths("taskkill //IM bun.exe //T //F")).toEqual([]);
  });
});

function grantKeyOf(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

describe("neededPermission", () => {
  test("inside paths and granted paths need nothing", () => {
    expect(
      neededPermission({ cwd: CWD, abs: p("src", "a.ts"), allowOutside: false, grants: [] }),
    ).toBeNull();
    expect(
      neededPermission({ cwd: CWD, abs: o("a.md"), allowOutside: false, grants: [OUT] }),
    ).toBeNull();
  });
  test("an outside path needs the ask unless /outside allow is set", () => {
    expect(
      neededPermission({ cwd: CWD, abs: o("a.md"), allowOutside: false, grants: [] }),
    ).not.toBeNull();
    expect(
      neededPermission({ cwd: CWD, abs: o("a.md"), allowOutside: true, grants: [] }),
    ).toBeNull();
  });
});
