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

const DANGEROUS_PATTERNS = [
  /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\b/i,
  /\b(?:del|rd|rmdir)\s+.*\/s\b/i,
  /\bRemove-Item\b.*-Recurse\b/i,
  /\b(?:format|mkfs)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*\b/i,
  /\b(?:Stop-Process|taskkill|kill|pkill|Stop-Service)\b/i,
  /\b(?:shutdown|Restart-Computer)\b/i,
  /\b(?:curl|wget)\b.*\|\s*(?:bash|sh|pwsh|powershell)\b/i,
];

export function isDangerousCommand(command: string): boolean {
  // Explicit override marker used by the user's OpenCode rules.
  if (command.includes("allow-8080") || command.includes("OPENCODE_ALLOW_8080_KILL=1")) {
    return false;
  }
  return DANGEROUS_PATTERNS.some((pattern) => pattern.test(command));
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n… output truncated …\n";
  const head = Math.max(0, Math.floor((limit - marker.length) / 2));
  const tail = Math.max(0, limit - marker.length - head);
  return text.slice(0, head) + marker + text.slice(text.length - tail);
}

/**
 * A shell command as a backgroundable job. `finished` resolves with the
 * formatted output whenever the process ends; `extendTimeout` re-arms the
 * kill timer (used when a command outlives the foreground grace and moves
 * to the background).
 */
export interface ShellJob {
  id: number;
  command: string;
  done: boolean;
  result: string;
  finished: Promise<string>;
  extendTimeout(ms: number): void;
}

let nextJobId = 1;

export function startShell(
  command: string,
  shell: ShellChoice,
  cwd: string,
  timeoutMs = 30_000,
  maxOutputChars = 8_000,
): ShellJob {
  const proc = Bun.spawn(shellCommand(shell, command), {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(
    () => {
      try {
        proc.kill();
      } catch {
        // already gone
      }
    },
    Math.min(Math.max(timeoutMs, 1_000), 120_000),
  );

  const job: ShellJob = {
    id: nextJobId++,
    command,
    done: false,
    result: "",
    finished: null as unknown as Promise<string>,
    extendTimeout(ms: number) {
      if (job.done || !timer) return;
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          try {
            proc.kill();
          } catch {
            // already gone
          }
        },
        Math.max(ms, 1_000),
      );
    },
  };

  job.finished = Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).then(([stdout, stderr, exitCode]) => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const stdoutText = stdout.replace(/\r\n/g, "\n").trim();
    const stderrText = stderr.replace(/\r\n/g, "\n").trim();

    const parts: string[] = [];
    if (stdoutText) parts.push(stdoutText);
    if (stderrText) parts.push(`stderr:\n${stderrText}`);
    if (!parts.length) parts.push("(no output)");

    job.result = `exit ${exitCode}\n${truncate(parts.join("\n"), maxOutputChars)}`;
    job.done = true;
    return job.result;
  });

  return job;
}

export async function runShell(
  command: string,
  shell: ShellChoice,
  cwd: string,
  timeoutMs = 30_000,
  maxOutputChars = 8_000,
): Promise<string> {
  return startShell(command, shell, cwd, timeoutMs, maxOutputChars).finished;
}
