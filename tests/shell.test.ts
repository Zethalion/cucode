import { describe, expect, test } from "bun:test";
import { isDangerousCommand, startShell } from "../src/shell";
import { MAX_PARALLEL_TASKS, TOOL_SLOTS } from "../src/taskpool";

const PROT = { pids: new Set([8028, 4711]), names: new Set(["bun.exe"]) };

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

  test("beyond 16 live shells the rest stack in the queue and all still run", async () => {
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
  });

  test("a queued job killed before its slot settles without spawning", async () => {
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
  });
});
