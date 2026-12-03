import { existsSync } from "node:fs";
import type { ShellChoice } from "./config";

function findFirst(candidates: Array<string | undefined>, fallback: string): string {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return fallback;
}

/**
 * Git Bash is required for the "bash" tool, as requested.
 * On Windows the installed Git Bash is preferred over WSL's bash.exe.
 */
export function gitBashPath(): string {
  if (process.platform === "win32") {
    const candidates = [
      process.env.CUCODE_GIT_BASH,
      "C:\\Program Files\\Git\\bin\\bash.exe",
      "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
      "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    ];
    for (const candidate of candidates) {
      if (candidate && existsSync(candidate)) return candidate;
    }
    throw new Error(
      "Git Bash not found. Install Git for Windows or set CUCODE_GIT_BASH to its bash.exe path.",
    );
  }

  return findFirst(
    [process.env.CUCODE_BASH, "/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"],
    "bash",
  );
}

export function pwshPath(): string {
  if (process.platform === "win32") {
    return findFirst(
      [
        process.env.CUCODE_PWSH,
        "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
        "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ],
      "pwsh",
    );
  }
  return findFirst([process.env.CUCODE_PWSH, "/usr/bin/pwsh", "/usr/local/bin/pwsh"], "pwsh");
}

export function shellCommand(shell: ShellChoice, command: string): string[] {
  if (shell === "bash") {
    return [gitBashPath(), "-lc", command];
  }
  return [pwshPath(), "-NoProfile", "-Command", command];
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit) + "\n… output truncated …";
}

export async function runShell(
  command: string,
  shell: ShellChoice,
  cwd: string,
  timeoutMs = 30_000,
): Promise<string> {
  const proc = Bun.spawn(shellCommand(shell, command), {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: Math.min(Math.max(timeoutMs, 1_000), 120_000),
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    proc.stdout.text(),
    proc.stderr.text(),
    proc.exited,
  ]);

  const stdoutText = stdout.replace(/\r\n/g, "\n").trim();
  const stderrText = stderr.replace(/\r\n/g, "\n").trim();

  const parts: string[] = [];
  if (stdoutText) parts.push(stdoutText);
  if (stderrText) parts.push(`stderr:\n${stderrText}`);
  if (!parts.length) parts.push("(no output)");

  return `exit ${exitCode}\n${truncate(parts.join("\n"), 8_000)}`;
}
