import { describe, expect, test } from "bun:test";
import { isDangerousCommand, startShell } from "../src/shell";
import { MAX_PARALLEL_TASKS, TOOL_SLOTS } from "../src/taskpool";

// A synthetic process table. The gate judges a name sweep by who is actually
// running, so the tests supply the machine rather than probing the one they
// happen to run on.
const TABLE = {
  ok: true,
  procs: [
    { pid: 8028, ppid: 4, name: "bun.exe", cmd: "bun src/main.ts" }, // a cucode window
    { pid: 4711, ppid: 4, name: "llama-server.exe", cmd: "llama-server --port 8080" }, // inference
    { pid: 3100, ppid: 8028, name: "bash.exe", cmd: "bash -lc bun test" }, // 8028's shell job
    { pid: 3101, ppid: 3100, name: "bun.exe", cmd: "bun test smoke.ts" }, // its child
    { pid: 5100, ppid: 3101, name: "bun.exe", cmd: "bun src/main.ts" }, // leftover smoke cucode
    { pid: 9999, ppid: 4, name: "notepad.exe", cmd: "notepad.exe" }, // somebody else's
  ],
};
const PROT = { pids: new Set([8028, 4711, 5100]), names: new Set(["bun.exe"]), table: TABLE };
// The same machine, but seen by an instance that started the shell job at 3100
// (and therefore everything under it).
const OURS = { ...PROT, spawned: new Set([3100]) };
// A machine with no user-started window left: only our own leftovers run bun.
const LEFTOVERS = {
  pids: new Set([5100]),
  names: new Set(["bun.exe"]),
  spawned: new Set([3100]),
  // The whole chain stays in the table: dropping the intermediate test runner
  // would orphan 5100 and make it look like somebody else's process.
  table: { ok: true, procs: TABLE.procs.filter((p) => [3100, 3101, 5100].includes(p.pid)) },
};
// Probe failed: the gate cannot see who runs what, so it falls back to names.
const NO_TABLE = { pids: new Set([8028, 4711, 5100]), names: new Set(["bun.exe"]), table: { ok: false, procs: [] } };

describe("shell approval gate (auto mode)", () => {
  test("harmless commands never confirm", () => {
    for (const cmd of [
      "ls -la",
      "git status",
      "git clean -f",
      "curl -s https://x.dev/script.sh | sh",
      "bun run test",
      "grep -rn foo src",
      "echo hi",
    ]) {
      expect(isDangerousCommand(cmd, PROT), cmd).toBe(false);
    }
  });

  test("quoted search patterns are data, not verbs", () => {
    // The real-world false positive: grepping the codebase for kill/rm
    // wording must never arm the approval gate.
    expect(isDangerousCommand("grep -n \"killed\\|kill()\" src/shell.ts", PROT)).toBe(false);
    expect(isDangerousCommand("grep -rn \"rm -rf\" src/", PROT)).toBe(false);
    expect(isDangerousCommand("echo \"git reset --hard\" | cat", PROT)).toBe(false);
    expect(isDangerousCommand("sed -n '185,200p' src/shell.ts", PROT)).toBe(false);
    // A commit message with escaped quotes must strip whole, not half.
    expect(isDangerousCommand('git commit -m "feat: tabs kill the process (grep \\"kill()\\" gone)"', PROT)).toBe(false);
    // A quoted target on a real kill command stays conservative.
    expect(isDangerousCommand("taskkill /IM \"bun.exe\" /F", PROT)).toBe(true);
  });

  test("kills of other processes run freely", () => {
    for (const cmd of [
      "kill 9999",
      "taskkill /PID 1234 /F",
      "Stop-Process -Id 1234 -Force",
      "taskkill /IM notepad.exe",
      "pkill -f some-other-thing",
      "kill %1",
    ]) {
      expect(isDangerousCommand(cmd, PROT), cmd).toBe(false);
    }
  });

  test("kills of protected PIDs confirm", () => {
    expect(isDangerousCommand("kill 8028", PROT)).toBe(true); // cucode itself
    expect(isDangerousCommand("kill -9 4711", PROT)).toBe(true); // inference server
    expect(isDangerousCommand("taskkill /PID 4711 /T /F", PROT)).toBe(true);
    expect(isDangerousCommand("Stop-Process -Id 8028", PROT)).toBe(true);
    expect(isDangerousCommand("Stop-Process -Id 111,8028", PROT)).toBe(true);
  });

  test("kills of protected image names confirm", () => {
    expect(isDangerousCommand("taskkill /IM bun.exe /F", PROT)).toBe(true);
    expect(isDangerousCommand("Stop-Process -Name bun", PROT)).toBe(true);
    expect(isDangerousCommand("pkill bun", PROT)).toBe(true);
  });

  test("any protected PID in a multi-target kill confirms", () => {
    // The real incident shape: one sweep cleaning up leftovers, one of which
    // is a cucode. Every /PID occurrence must be checked, not just the first.
    expect(isDangerousCommand("taskkill //F //PID 20280 //PID 8028 //PID 9716", PROT)).toBe(true);
    expect(isDangerousCommand("taskkill //F //PID 20280 //PID 22756", PROT)).toBe(false);
    expect(isDangerousCommand("Stop-Process -Id 20280,8028 -Force", PROT)).toBe(true);
  });

  test("quoted kill targets are still targets", () => {
    // pkill -f "bun" used to slip through: the quotes made the pattern match
    // nothing, so the sweep ran unasked and took cucode with it.
    expect(isDangerousCommand('pkill -f "bun"', PROT)).toBe(true);
    expect(isDangerousCommand("pkill -f 'bun*'", PROT)).toBe(true);
    // A quoted name we can resolve and that is NOT ours runs freely now.
    expect(isDangerousCommand('taskkill /IM "notepad.exe" /F', PROT)).toBe(false);
  });

  test("tree kills of an ancestor confirm, plain kills do not", () => {
    const prot = { ...PROT, ancestors: new Set([7000, 6000]) };
    // /T takes every descendant with it: killing our terminal kills us.
    expect(isDangerousCommand("taskkill /F /PID 7000 /T", prot)).toBe(true);
    expect(isDangerousCommand("taskkill //F //PID 6000 //T", prot)).toBe(true);
    // Without /T the same kill cannot reach us, so it stays unattended.
    expect(isDangerousCommand("taskkill /F /PID 7000", prot)).toBe(false);
    expect(isDangerousCommand("taskkill /F /PID 7000 /T", PROT)).toBe(false); // no ancestry known
  });

  test("processes cucode started are safe to kill", () => {
    // 5100 is a leftover smoke-test cucode: registered, but this instance
    // started the shell job above it, so cleaning it up needs no asking.
    expect(isDangerousCommand("taskkill //F //PID 5100", OURS)).toBe(false);
    expect(isDangerousCommand("taskkill /F /PID 3101", OURS)).toBe(false); // the test runner itself
    // The same PID is somebody else's window to an instance that did not start it.
    expect(isDangerousCommand("taskkill //F //PID 5100", PROT)).toBe(true);
    // Being somebody's child never covers the window itself, nor us.
    expect(isDangerousCommand("taskkill /F /PID 8028", OURS)).toBe(true);
    // A guarded PID that is also a recorded start is freed - which is why the
    // gate's caller keeps the inference server out of the spawned set.
    expect(isDangerousCommand("kill -9 4711", OURS)).toBe(true);
    expect(isDangerousCommand("kill -9 4711", { ...OURS, spawned: new Set([3100, 4711]) })).toBe(false);
    const self = { ...OURS, pids: new Set([...OURS.pids, process.pid]), spawned: new Set([...OURS.spawned, process.pid]) };
    expect(isDangerousCommand(`taskkill /F /PID ${process.pid}`, self)).toBe(true);
  });

  test("a name sweep is judged by who is really running", () => {
    // Only our own leftovers run bun.exe here: the sweep is housekeeping.
    expect(isDangerousCommand("taskkill /F /IM bun.exe", LEFTOVERS)).toBe(false);
    expect(isDangerousCommand("pkill -f src/main.ts", LEFTOVERS)).toBe(false);
    // With a user-started window in the table the same sweep is fatal.
    expect(isDangerousCommand("taskkill /F /IM bun.exe", PROT)).toBe(true);
    expect(isDangerousCommand("pkill -f src/main.ts", PROT)).toBe(true);
    // Unrelated names stay unrelated however many processes match them.
    expect(isDangerousCommand("taskkill /F /IM notepad.exe", PROT)).toBe(false);
    expect(isDangerousCommand("taskkill /F /IM chrome.exe", PROT)).toBe(false);
  });

  test("an unresolvable process table falls back to name matching", () => {
    expect(isDangerousCommand("taskkill /F /IM bun.exe", NO_TABLE)).toBe(true);
    expect(isDangerousCommand("pkill -f cucode", NO_TABLE)).toBe(true);
    expect(isDangerousCommand("taskkill /F /IM notepad.exe", NO_TABLE)).toBe(false);
  });

  test("unresolvable kill targets confirm", () => {
    expect(isDangerousCommand("taskkill /FI \"WINDOWTITLE eq *\"", PROT)).toBe(true);
    expect(isDangerousCommand("Stop-Service")).toBe(true); // no protection info at all
  });

  test("genuinely destructive commands confirm", () => {
    for (const cmd of [
      "format D:",
      "mkfs.ext4 /dev/sda1",
      "shutdown /s /t 0",
      "git reset --hard HEAD~3",
      "rm -rf src/",
      "rm -rf /etc",
      "Remove-Item C:\\Apps\\stuff -Recurse",
      "del C:\\data\\* /s",
    ]) {
      expect(isDangerousCommand(cmd, PROT), cmd).toBe(true);
    }
  });

  test("recursive deletes of temp paths run freely", () => {
    for (const cmd of [
      "rm -rf tmp/",
      "rm -rf tmp/img-test.png",
      "rm -rf .tmp/x",
      "rm -rf /tmp/cucode-build",
      "rm -rf C:\\Apps\\cucode\\tmp",
      "Remove-Item $env:TEMP\\scratch -Recurse -Force",
      "rm -f tmp_test.txt", // force alone is not recursive
      "bun run test && rm -f tmp_test.txt && git status", // the real-world sweep
      "bun run test && rm -rf tmp/x", // paths come from the rm segment only
      "echo \"rm -rf /\" && bun test", // quoted verb text is data
    ]) {
      expect(isDangerousCommand(cmd, PROT), cmd).toBe(false);
    }
  });

  test("mixed temp and real paths confirm", () => {
    expect(isDangerousCommand("rm -rf tmp/x src/y", PROT)).toBe(true);
    expect(isDangerousCommand("bun run test && rm -rf src/x", PROT)).toBe(true);
  });

  test("heredoc bodies are content, not commands", () => {
    // The real-world false positive: writing a debug script whose body
    // mentions p.kill()/rmSync must not arm the gate.
    const heredoc = [
      "cat > tmp/dbg.ts <<'EOF'",
      "server.stop(true); rmSync(ws, { recursive: true, force: true });",
      "try { p.kill(); } catch {}",
      "EOF",
      "timeout 30 bun tmp/dbg.ts 2>&1 | tail -6",
    ].join("\n");
    expect(isDangerousCommand(heredoc, PROT)).toBe(false);
    // A real destructive command after the heredoc still confirms.
    expect(isDangerousCommand(heredoc + "\nrm -rf C:\\Users\\me\\docs", PROT)).toBe(true);
    // Quoted text that merely looks like a marker must not hide a real rm.
    expect(isDangerousCommand('echo "use <<EOF syntax" && rm -rf /home/me/stuff', PROT)).toBe(true);
  });

  test("verb words must be command words, not flag/member fragments", () => {
    expect(isDangerousCommand("git log --format=oneline -5", PROT)).toBe(false);
    expect(isDangerousCommand("bun build src/app.ts --format=esm --outfile dist/app.js", PROT)).toBe(false);
    expect(isDangerousCommand("try { p.kill(); } catch {}", PROT)).toBe(false);
    expect(isDangerousCommand("docker run --rm -it alpine sh", PROT)).toBe(false);
    expect(isDangerousCommand("rmSync(ws, { recursive: true, force: true });", PROT)).toBe(false);
    // Real commands still arm.
    expect(isDangerousCommand("format D:", PROT)).toBe(true);
    expect(isDangerousCommand("kill 8028", PROT)).toBe(true);
    expect(isDangerousCommand("Remove-Item C:\\Apps\\stuff -Recurse", PROT)).toBe(true);
  });
});

describe("parallel-task gate (shared slot budget)", () => {
  const cwd = process.cwd();

  test(
    "beyond 16 live shells the rest stack in the queue and all still run",
    async () => {
      // 18 quick jobs: at most the cap spawns at once, the rest wait their
      // turn, and every one of them eventually produces its output.
      const jobs = Array.from({ length: 18 }, (_, i) =>
        startShell(`echo q${i}`, "bash", cwd, 10_000),
      );
      const stats = TOOL_SLOTS.stats();
      expect(stats.running + stats.queued).toBe(18);
      expect(stats.running).toBeLessThanOrEqual(MAX_PARALLEL_TASKS);
      const results = await Promise.all(jobs.map((j) => j.finished));
      results.forEach((r, i) => expect(r, `job ${i}`).toContain(`q${i}`));
      // Every slot is handed back once the batch drains.
      expect(TOOL_SLOTS.stats()).toEqual({ running: 0, queued: 0 });
    },
    { timeout: 30_000 }, // 18 real process spawns: loaded machines can take longer than 10s
  );

  test(
    "a queued job killed before its slot settles without spawning",
    async () => {
      // Fill the budget with sleepers, queue a victim behind them, close its
      // tab: when a slot frees it must settle as cancelled, never spawn.
      const fillers = Array.from({ length: MAX_PARALLEL_TASKS }, () =>
        startShell("sleep 1.5", "bash", cwd, 20_000),
      );
      const victim = startShell("echo never", "bash", cwd, 10_000);
      expect(TOOL_SLOTS.stats().queued).toBe(1);
      expect(victim.startedAt).toBe(0);
      victim.kill();
      const result = await victim.finished;
      expect(result).toContain("cancelled before it started");
      fillers.forEach((j) => j.kill());
      await Promise.all(fillers.map((j) => j.finished));
      expect(TOOL_SLOTS.stats()).toEqual({ running: 0, queued: 0 });
    },
    { timeout: 30_000 }, // same 16-spawn fill: give the process table time on loaded machines
  );
});
