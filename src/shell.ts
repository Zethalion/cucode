import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { noteSpawnedPid } from "./instances";
import type { ShellChoice } from "./config";
import { TOOL_SLOTS } from "./taskpool";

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

// Approval gate for the shell tool. `auto` mode (the default) only confirms
// commands that are genuinely destructive or irreversible; everything else
// runs without asking. Kill commands are fine as long as they do not target
// a protected process (cucode itself, or the local inference server).
// Verb words must be command words, not fragments: (?<![\w.\-]) rejects
// --format=esm, p.kill(), fs.rmSync-style member/flag text.
const ALWAYS_DANGEROUS = [
  /(?<![\w.\-])(?:format|mkfs)\b/i,
  /(?<![\w.\-])(?:shutdown|Restart-Computer|poweroff)\b/i,
  /\bgit\s+reset\s+--hard\b/i,
];

// Only the recursive flag counts: plain `rm -f file` is a normal delete.
const RECURSIVE_DELETE_RE = [
  /(?<![\w.\-])rm\s+(?:-\S+\s+)*-\w*r\w*\b/i,
  /(?<![\w.\-])(?:del|rd|rmdir)\s+.*\/s\b/i,
  /(?<![\w.\-])Remove-Item\b.*-Recurse\b/i,
];

export const KILL_VERB_RE = /(?<![\w.\-])(?:taskkill|pkill|kill|Stop-Process|Stop-Service)\b/i;

// Heredoc bodies are file content, not commands: writing a script that
// mentions p.kill() or rm -rf via `cat > x <<EOF` must not arm the gate.
// (Trade-off: a destructive command piped *into* an interpreter this way is
// also invisible - same accepted weakness as quoted `bash -c "..."` bodies.)
function stripHeredocs(command: string): string {
  if (!command.includes("<<")) return command;
  const lines = command.split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const at = heredocMarkerStart(lines[i]);
    if (at < 0) {
      kept.push(lines[i]);
      continue;
    }
    kept.push(lines[i].slice(0, at));
    const m = /<<-?[ \t]*(?:(['"])([^'"]+)\1|(\w+))/.exec(lines[i].slice(at));
    const word = m ? (m[2] ?? m[3]) : "";
    let end = lines.length; // unterminated: the rest of the command is content
    if (word) {
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim() === word) {
          end = j;
          break;
        }
      }
    }
    i = end;
  }
  return kept.join("\n");
}

// Index of a heredoc marker (`<<WORD`, `<<'WORD'`, `<<-WORD`) that is not
// inside a quoted string on that line, or -1. `<<<` (herestring) is skipped.
function heredocMarkerStart(line: string): number {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (
      ch === "<" &&
      line[i + 1] === "<" &&
      line[i + 2] !== "<" &&
      line[i + 2] !== "&" &&
      /<<-?[ \t]*(?:(['"])([^'"]+)\1|(\w+))/.test(line.slice(i))
    ) {
      return i;
    }
  }
  return -1;
}

// Paths under a tmp/temp directory are throwaway by convention; deleting
// those recursively is harmless and must not prompt.
const TEMP_PATH_RE =
  /^(?:\.?tmp[\\/]|\.?tmp$|\/tmp\/|\/var\/tmp\/|[A-Za-z]:[\\/][^|;&]{0,120}[\\/](?:tmp|temp)(?:[\\/]|$)|%TEMP%[\\/]|[$]env:\s*(?:TMPDIR|TEMP|TMP)[\\/]|[$]\{(?:TMPDIR|TEMP)\}[\\/])/i;

const DELETE_VERBS = /^(?:rm|del|rd|rmdir|remove-item)$/i;

/** Split a command line into pipeline/chain segments, respecting quotes. */
function commandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (quote === '"' && ch === "\\" && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    const next = command[i + 1];
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      segments.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === "\n") {
      segments.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

function deletePathArgs(command: string): string[] {
  const paths: string[] = [];
  // Only the segment that actually runs a delete verb contributes paths:
  // in `bun test && rm -rf tmp/x` the words "bun test" are not delete targets.
  for (const segment of commandSegments(command)) {
    const verbs = segment.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
    if (!/\b(?:rm|del|rd|rmdir|remove-item)\b/i.test(verbs)) continue;
    const unix = /\brm\b/i.test(verbs);
    for (const raw of segment.trim().split(/\s+/)) {
      const token = raw.replace(/^["'`]+|["'`;|&)]+$/g, "");
      if (!token || /^\d+$/.test(token) || token.startsWith("-")) continue;
      if (DELETE_VERBS.test(token)) continue;
      if (!unix && /^\/[a-z]$/i.test(token)) continue; // del /s /q flags
      paths.push(token);
    }
  }
  return paths;
}

export interface ProtectedTargets {
  pids: Set<number>;
  names: Set<string>; // lowercase image names, e.g. "bun.exe"
  /**
   * PIDs whose process tree contains cucode (its parent, grandparent, ...).
   * A tree kill (taskkill /T) also kills every descendant, so taking one of
   * these down takes cucode with it. Only consulted for /T commands.
   */
  ancestors?: Set<number>;
  /**
   * PIDs cucode started itself - shell jobs, MCP servers, and the instances
   * they in turn launched. Killing one of those is cucode cleaning up after
   * itself, so it never needs asking, even when the target is a cucode
   * process (a leftover smoke-test window).
   */
  spawned?: Set<number>;
  /**
   * Process table override. Supplied by tests; production leaves it unset and
   * the gate probes the live table, which is what lets a name sweep be judged
   * by who is actually running rather than by a guess.
   */
  table?: { procs: ProcessInfo[]; ok: boolean };
}

/**
 * Does a kill command ask for the whole process tree? taskkill spells it /T;
 * in Git Bash the model writes //T because MSYS would eat a single slash.
 */
export function isTreeKillCommand(command: string): boolean {
  return /(?:^|\s)\/{1,2}t(?:\s|$)/i.test(command);
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  name: string; // lowercase image name, e.g. "bun.exe"
  cmd: string; // full command line, lowercase
}

interface ProcessTable {
  procs: ProcessInfo[];
  ok: boolean; // false when the probe failed: the gate stays conservative
  at: number;
}

let processTableCache: ProcessTable | null = null;
const TABLE_TTL_MS = 5000;

/**
 * Split ConvertTo-Csv output into rows. CommandLine carries commas and
 * quotes, so this honours quoting and doubled-quote escapes, and keeps a
 * quoted newline inside its record instead of breaking the line.
 */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') (field += '"'), (i += 1);
      else quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") (row.push(field)), (field = "");
    else if (ch === "\n") (row.push(field)), rows.push(row), (row = []), (field = "");
    else if (ch !== "\r") field += ch;
  }
  if (field || row.length) (row.push(field)), rows.push(row);
  return rows;
}

function readProcessTableSync(): ProcessTable {
  const now = Date.now();
  if (processTableCache && now - processTableCache.at < TABLE_TTL_MS) return processTableCache;
  const procs: ProcessInfo[] = [];
  let ok = false;
  try {
    if (process.platform === "win32") {
      const result = Bun.spawnSync({
        cmd: [
          pwshPath(),
          "-NoProfile",
          "-Command",
          // CSV keeps this free of quotes and interpolation, which would have
          // to survive two layers of escaping here.
          "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Csv -NoTypeInformation",
        ],
        stdout: "pipe",
        stderr: "ignore",
        timeout: 8000,
      });
      for (const row of parseCsvRows(result.stdout?.toString() ?? "")) {
        if (row.length < 2) continue;
        const pid = Number(row[0]);
        const ppid = Number(row[1]);
        if (!Number.isInteger(pid) || pid <= 0) continue;
        procs.push({
          pid,
          ppid: Number.isInteger(ppid) && ppid > 0 ? ppid : 0,
          name: (row[2] ?? "").toLowerCase(),
          cmd: (row[3] ?? "").toLowerCase(),
        });
      }
      ok = procs.length > 0;
    } else {
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        const pid = Number(entry);
        try {
          const stat = readFileSync(join("/proc", entry, "stat"), "utf8");
          // comm may contain spaces and parens: count fields from the last ")".
          const tail = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
          const ppid = Number(tail[1]);
          const cmdline = readFileSync(join("/proc", entry, "cmdline"), "utf8").replace(/\0/g, " ");
          procs.push({
            pid,
            ppid: Number.isInteger(ppid) && ppid > 0 ? ppid : 0,
            name: (tail[0] ?? "").replace(/[()]/g, "").toLowerCase(),
            cmd: cmdline.trim().toLowerCase(),
          });
        } catch {
          // the process raced away between listing and reading
        }
      }
      ok = procs.length > 0;
    }
  } catch {
    ok = false;
  }
  processTableCache = { procs, ok, at: now };
  return processTableCache;
}

/** Every visible process, or an empty table with ok=false when unresolvable. */
export function processTable(): ProcessTable {
  return readProcessTableSync();
}

/** Async variant for the startup lineage probe; refreshes the shared cache. */
export async function refreshProcessTable(): Promise<ProcessTable> {
  processTableCache = null;
  try {
    if (process.platform !== "win32") return readProcessTableSync();
    const proc = Bun.spawn({
      cmd: [
        pwshPath(),
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Csv -NoTypeInformation",
      ],
      stdout: "pipe",
      stderr: "ignore",
    });
    const text = await new Response(proc.stdout).text();
    const procs: ProcessInfo[] = [];
    for (const row of parseCsvRows(text)) {
      if (row.length < 2) continue;
      const pid = Number(row[0]);
      const ppid = Number(row[1]);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      procs.push({
        pid,
        ppid: Number.isInteger(ppid) && ppid > 0 ? ppid : 0,
        name: (row[2] ?? "").toLowerCase(),
        cmd: (row[3] ?? "").toLowerCase(),
      });
    }
    processTableCache = { procs, ok: procs.length > 0, at: Date.now() };
    return processTableCache;
  } catch {
    processTableCache = { procs: [], ok: false, at: Date.now() };
    return processTableCache;
  }
}

/** PIDs above a process, parent by parent; a /T kill on any of them kills it. */
export function ancestorChain(pid: number): number[] {
  const byPid = new Map(processTable().procs.map((p) => [p.pid, p.ppid]));
  const chain: number[] = [];
  let current = byPid.get(pid) ?? 0;
  for (let depth = 0; depth < 12 && current > 0; depth += 1) {
    if (chain.includes(current)) break; // a cycle would spin forever
    chain.push(current);
    current = byPid.get(current) ?? 0;
  }
  return chain;
}

/**
 * Everything below the given roots. A shell job is recorded as its bash PID,
 * but the process the model actually wants to kill sits two or three levels
 * down that tree, so the gate expands the recorded starts before deciding a
 * target is somebody else's.
 */
export function descendantClosure(
  roots: Iterable<number>,
  table?: { procs: ProcessInfo[]; ok: boolean },
): Set<number> {
  const closure = new Set<number>(roots);
  const procs = table ?? processTable();
  if (!procs.ok) return closure;
  const children = new Map<number, number[]>();
  for (const proc of procs.procs) {
    const list = children.get(proc.ppid);
    if (list) list.push(proc.pid);
    else children.set(proc.ppid, [proc.pid]);
  }
  const queue = [...closure];
  while (queue.length) {
    for (const child of children.get(queue.pop() as number) ?? []) {
      if (closure.has(child)) continue;
      closure.add(child);
      queue.push(child);
    }
  }
  return closure;
}

/** Does a kill pattern select this process? `*` is the only wildcard. */
function killPatternMatches(proc: ProcessInfo, pattern: string, wholeCmd: boolean): boolean {
  const target = wholeCmd ? proc.cmd : proc.name;
  if (!target) return false;
  if (pattern.includes("*")) {
    const re = new RegExp(
      `^${pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`,
    );
    return re.test(target) || (!wholeCmd && re.test(`${target}.exe`));
  }
  if (wholeCmd) return target.includes(pattern);
  return target === pattern || target === `${pattern}.exe`;
}

// Does a kill-family command target one of the protected processes? A kill
// with no resolvable target (filter strings, broad patterns) stays dangerous.
function killTargetsProtected(command: string, prot: ProtectedTargets): boolean {
  if (/\bkill\s+%\d/.test(command)) return false; // job specs are the agent's own shell jobs
  const selfNames = [...prot.names];
  const haystack = [process.execPath ?? "", process.argv.join(" ")].map((s) => s.toLowerCase());
  // A tree kill reaches our whole ancestry, so those PIDs count as protected.
  const guarded = new Set(prot.pids);
  if (prot.ancestors && isTreeKillCommand(command)) for (const pid of prot.ancestors) guarded.add(pid);

  // Our own children are exempt, even when they are cucode processes: the
  // closure expansion costs a process-table probe, so only pay it on a hit.
  // Two seeds matter: the starts we recorded (and everything under them), and
  // the live children of any instance, which need no recording at all.
  const table = prot.table ?? processTable();
  let closure: Set<number> | null = null;
  const startedByUs = (pid: number): boolean => {
    if (pid === process.pid) return false; // we are never our own child
    if (prot.spawned?.has(pid)) return true;
    if (closure === null) {
      closure = descendantClosure(prot.spawned ?? [], table);
      const underInstances = descendantClosure(prot.pids, table);
      for (const instance of prot.pids) underInstances.delete(instance);
      for (const pid2 of underInstances) closure.add(pid2);
      closure.delete(process.pid);
    }
    return closure.has(pid);
  };
  const atRisk = (pid: number): boolean => guarded.has(pid) && !startedByUs(pid);

  let foundTarget = false;
  for (const match of command.matchAll(/(?:\/pid\b|--pid\b|-id\b)\s*[:=]?\s*([\d,\s]+)/gi)) {
    foundTarget = true;
    for (const part of match[1].split(/[,\s]+/)) {
      const pid = Number(part);
      if (Number.isFinite(pid) && pid > 0 && atRisk(pid)) return true;
    }
  }
  const bareKill = command.match(/\bkill\b\s+(?:-\S+\s+)*?(\d+)/i);
  if (bareKill) {
    foundTarget = true;
    if (atRisk(Number(bareKill[1]))) return true;
  }
  const nameTargets: Array<{ raw: string; wholeCmd: boolean }> = [
    ...[...command.matchAll(/(?:\/im\b|--image\b|-name\b)\s+["']?([\w.*-]+)["']?/gi)].map((match) => ({
      raw: match[1],
      wholeCmd: false,
    })),
    // pkill matches the process name, or the whole command line under -f.
    ...[...command.matchAll(/\bpkill\b\s+((?:-\S+\s+)*)(\S+)/gi)].map((match) => ({
      raw: match[2],
      wholeCmd: /(?:^|\s)-{1,2}(?:f|full)(?:\s|$)/.test(match[1]),
    })),
  ];
  for (const target of nameTargets) {
    // Quotes are wrapping, not part of the target: pkill -f "cucode" still
    // names cucode. Strip them before matching or the kill slips through.
    const pattern = target.raw.toLowerCase().replace(/^["'`]+|["'`;|&)]+$/g, "").trim();
    if (!pattern || pattern.startsWith("-")) continue;
    foundTarget = true;
    if (table.ok) {
      // The table says exactly who this name would hit: a sweep over leftover
      // children of ours is cleanup, one that reaches a user-started window is
      // not. A name matching nothing at all cannot hurt anything.
      for (const proc of table.procs) {
        if (killPatternMatches(proc, pattern, target.wholeCmd) && atRisk(proc.pid)) return true;
      }
      continue;
    }
    // No table: fall back to matching the pattern against our own image names
    // and command line, and stay conservative when it looks like us.
    const stem = pattern.replace(/\*.*$/, "");
    if (!stem) continue;
    for (const name of selfNames) {
      const base = name.replace(/\.exe$/, "");
      if (name.startsWith(stem) || stem.startsWith(base)) return true;
    }
    if (stem.length > 2 && haystack.some((text) => text.includes(stem))) return true;
  }
  return !foundTarget; // kill verb with no PID or name we can reason about: confirm
}

export function isDangerousCommand(command: string, prot?: ProtectedTargets): boolean {
  // Heredoc bodies are content, not commands; blank them before any scan.
  const scanned = stripHeredocs(command);
  // Quoted arguments are data, not verbs: grepping for "kill" or "rm -rf"
  // must not read as a destructive command. The verb patterns match with
  // quoted strings blanked (backslash-escaped quotes inside "..." included,
  // so a commit message like -m "grep \"kill()\" gone" strips whole); path/
  // PID/name extraction still sees the (heredoc-stripped) command, so a
  // quoted target (taskkill /IM "bun.exe") stays conservative.
  const verbs = scanned.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
  if (ALWAYS_DANGEROUS.some((pattern) => pattern.test(verbs))) return true;
  if (RECURSIVE_DELETE_RE.some((pattern) => pattern.test(verbs))) {
    const paths = deletePathArgs(scanned);
    if (paths.length === 0 || !paths.every((path) => TEMP_PATH_RE.test(path))) return true;
  }
  if (KILL_VERB_RE.test(verbs)) {
    if (!prot) return true; // no protection info: stay conservative
    return killTargetsProtected(scanned, prot);
  }
  return false;
}

/**
 * PID of the process listening on a local TCP port (netstat on Windows, ss
 * elsewhere); null when it cannot be determined.
 */
export function findListeningPid(port: number): number | null {
  try {
    if (process.platform === "win32") {
      const result = Bun.spawnSync({ cmd: ["netstat", "-ano", "-p", "tcp"], stdout: "pipe", stderr: "ignore" });
      for (const line of (result.stdout?.toString() ?? "").split(/\r?\n/)) {
        const match = line.match(/\s(\S+:\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
        if (match && match[1].endsWith(`:${port}`)) return Number(match[2]);
      }
      return null;
    }
    const result = Bun.spawnSync({ cmd: ["ss", "-ltnH", `sport = :${port}`], stdout: "pipe", stderr: "ignore" });
    const match = (result.stdout?.toString() ?? "").match(/\spid=(\d+)/);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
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
  /** True when the user closed the job's tab; suppresses result delivery. */
  killed: boolean;
  /** Last non-empty output line produced so far. Updated as the streams
   * arrive, so the owning tab can show a live monitor strip. */
  tail: string;
  /**
   * Date.now() when the process actually spawned; 0 while the job is still
   * queued behind the parallel-task cap. The monitor shows elapsed time
   * from this point (or "queued" while it is 0).
   */
  startedAt: number;
  /** Date.now() when the process exited; 0 while running. The monitor
   * freezes the elapsed readout at this point for finished jobs. */
  endedAt: number;
  /** Terminate the process; the finished promise still settles (exit code). */
  kill(): void;
}

let nextJobId = 1;

export function startShell(
  command: string,
  shell: ShellChoice,
  cwd: string,
  timeoutMs = 30_000,
  maxOutputChars = 8_000,
): ShellJob {
  // The process spawns only once a shared task slot frees (see
  // src/taskpool.ts): beyond the parallel-task cap, jobs stack in the
  // queue with startedAt still 0. The kill timer is armed at spawn, but
  // extendTimeout may re-arm it earlier — the value simply carries over.
  let proc: any;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timeoutValue = Math.min(Math.max(timeoutMs, 1_000), 120_000);
  const killProc = () => {
    try {
      proc?.kill();
    } catch {
      // already gone
    }
  };

  const job: ShellJob = {
    id: nextJobId++,
    command,
    done: false,
    result: "",
    finished: null as unknown as Promise<string>,
    killed: false,
    tail: "",
    startedAt: 0,
    endedAt: 0,
    kill() {
      job.killed = true;
      killProc();
    },
    extendTimeout(ms: number) {
      if (job.done) return;
      timeoutValue = Math.max(ms, 1_000);
      if (timer) {
        clearTimeout(timer);
        timer = setTimeout(killProc, timeoutValue);
      }
    },
  };

  // Stream both pipes incrementally: the final texts are assembled as
  // before, but every arriving chunk refreshes job.tail so the owning
  // tab's monitor strip shows progress while the job runs.
  let live = "";
  const note = (chunk: string): void => {
    live += chunk;
    if (live.length > 8_000) live = live.slice(-4_000);
    const lines = live.replace(/\r\n/g, "\n").split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (line) {
        job.tail = line.length > 100 ? `${line.slice(0, 100)}…` : line;
        return;
      }
    }
  };
  const collect = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunk = decoder.decode(value, { stream: true });
      text += chunk;
      note(chunk);
    }
    return text;
  };

  job.finished = TOOL_SLOTS.acquire().then((release) => {
    if (job.killed) {
      // The user closed the tab while the job was still queued: settle it
      // without ever spawning, and hand the slot to the next waiter.
      release();
      job.result = "exit -1\n(cancelled before it started)";
      job.done = true;
      job.endedAt = Date.now();
      return job.result;
    }
    job.startedAt = Date.now();
    proc = Bun.spawn(shellCommand(shell, command), {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    // Trace the child: the approval gate uses this to tell cucode's own
    // leftovers (safe to kill) from somebody else's process.
    noteSpawnedPid(proc.pid);
    timer = setTimeout(killProc, timeoutValue);
    return Promise.all([
      collect(proc.stdout as unknown as ReadableStream<Uint8Array>),
      collect(proc.stderr as unknown as ReadableStream<Uint8Array>),
      proc.exited,
    ])
      .then(([stdout, stderr, exitCode]) => {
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
        job.endedAt = Date.now();
        return job.result;
      })
      .finally(release);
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
