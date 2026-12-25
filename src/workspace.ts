// Workspace boundary. cucode was called for one folder: inside it the model
// acts freely, and anything it would WRITE outside that folder needs the user's
// explicit permission first (reads stay free, with one notice per new
// directory). The rules live here, apart from the tools that enforce them, so
// the tool layer, the prompt text and the tests all read the same answer.

import { dirname, relative, resolve, sep } from "node:path";

// Git Bash uses /c/... for C:. Node's Windows path resolver treats that as
// C:\c\..., which makes an inside path look outside. These are MSYS roots,
// not drive letters, and must remain POSIX-style paths.
const MSYS_ROOTS = new Set([
  "tmp", "usr", "var", "etc", "home", "opt", "dev", "proc", "sys", "run",
  "mnt", "media", "root", "bin", "sbin", "lib", "lib64", "boot", "srv",
]);

/** Normalize a Git Bash drive path when cucode is running on Windows. */
export function normalizePath(path: string): string {
  if (process.platform !== "win32") return path;
  const match = /^\/([a-zA-Z])(?:\/|$)/.exec(path);
  if (!match || MSYS_ROOTS.has(match[1].toLowerCase())) return path;
  return `${match[1].toUpperCase()}:/${path.slice(3)}`;
}

/** How a path came to sit outside the workspace. */
export interface OutsideTarget {
  /** Absolute path that would be touched. */
  path: string;
  /** Short phrase for the prompt: "output redirect", "cp", "cd". */
  how: string;
}

/** Case-folded, separator-normalized, no trailing slash: what a grant stores. */
export function grantKey(path: string): string {
  const trimmed = normalizePath(path).replace(/[\\/]+$/, "");
  const normalized = trimmed.replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** True when `abs` is outside `cwd`. `abs === cwd` counts as inside. */
export function isOutside(cwd: string, abs: string): boolean {
  const rel = relative(normalizePath(cwd), normalizePath(abs));
  if (rel === "") return false;
  return (
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    /^[a-zA-Z]:[\\/]/.test(rel) ||
    rel.startsWith("/") ||
    rel.startsWith("\\\\")
  );
}

/** The directory an "always" answer covers for this path. */
export function grantDirFor(abs: string): string {
  const trimmed = normalizePath(abs).replace(/[\\/]+$/, "");
  return dirname(trimmed) || trimmed;
}

/** True when `abs` is inside (or equal to) one of the granted directories. */
export function isGranted(grants: readonly string[], abs: string): boolean {
  const key = grantKey(abs);
  const dir = grantKey(grantDirFor(abs));
  return grants.some((g) => {
    const root = grantKey(g);
    if (!root) return false;
    return key === root || dir === root || key.startsWith(`${root}/`) || dir.startsWith(`${root}/`);
  });
}

/**
 * A path the user can actually read: inside paths come back relative, home
 * paths as `~/…`, and anything else keeps its absolute form.
 */
export function displayPath(cwd: string, abs: string): string {
  const root = normalizePath(cwd);
  const target = normalizePath(abs);
  const rel = relative(root, target);
  if (rel && !isOutside(root, target)) return rel.replace(/\\/g, "/");
  const home = normalizePath((process.env.USERPROFILE ?? process.env.HOME ?? "").replace(/[\\/]+$/, ""));
  if (home) {
    const fromHome = relative(home, target);
    if (fromHome && !isOutside(home, target) && !/^[a-zA-Z]:/.test(fromHome)) {
      return `~/${fromHome.replace(/\\/g, "/")}`;
    }
  }
  return target;
}

/**
 * Programs that write. Not exhaustive: an unknown verb naming an outside path
 * still asks (see segmentTargets), so this set only has to be right about the
 * common ones. All lowercase: the verb is folded before the lookup.
 */
const WRITE_VERBS = new Set([
  "cp", "copy", "mv", "move", "rename", "rm", "del", "erase", "rmdir", "mkdir", "md", "touch",
  "tee", "dd", "install", "ln", "chmod", "chown", "rsync", "scp", "tar", "zip", "unzip", "7z",
  "patch", "truncate", "shred", "mkfs", "git", "hg", "svn", "npm", "pnpm", "yarn", "bun", "cargo",
  "dotnet", "msbuild", "nuget", "mvn", "gradle", "make", "cmake", "docker", "podman", "python",
  "python3", "node", "pwsh", "powershell", "cmd", "bash", "sh", "zsh", "ruby", "perl", "php",
  "go", "cargo", "sed", "awk", "set-content", "add-content", "out-file", "new-item", "md",
  "remove-item", "ri", "move-item", "mi", "copy-item", "ci", "ni", "del", "write-output",
]);

/**
 * Subcommands that only report. Version controls write when they commit, add,
 * checkout or merge - but `git -C ../other status` must not be read as a plan
 * to touch a file called `status`, which is how a routine inspection turns
 * into a permission prompt.
 */
const READ_SUBCOMMANDS = new Set([
  "status", "log", "diff", "show", "blame", "grep", "ls-files", "ls-tree", "rev-parse",
  "rev-list", "describe", "config", "cat-file", "shortlog", "whatchanged", "reflog",
  "show-ref", "merge-base", "cherry", "annotate", "count-objects", "verify-pack",
  "verify-object", "list", "info", "version", "help", "search", "list",
]);

/** Programs that only read: no ask, however many outside paths they name. */
const READ_VERBS = new Set([
  "ls", "dir", "ll", "cat", "head", "tail", "less", "more", "bat", "stat", "file", "du", "df",
  "find", "fd", "grep", "rg", "ag", "wc", "sort", "uniq", "cut", "jq", "tree", "which", "where",
  "whoami", "pwd", "echo", "printf", "date", "env", "printenv", "ps", "top", "iftop", "ifconfig",
  "ip", "test", "[", "[[", "diff", "cmp", "comm", "md5sum", "sha1sum", "sha256sum", "basename",
  "dirname", "realpath", "readlink", "type", "command", "alias", "history", "uptime", "id",
  "hostname", "uname", "lsof", "netstat", "traceroute", "ping", "curl", "wget", "objdump", "nm",
  "strings", "column", "tr", "xargs", "sed", "awk", "get-content", "gc", "get-childitem", "gci",
  "get-item", "get-itemproperty", "select-string", "sls", "measure-object", "get-childitem",
  "resolve-path", "split-path", "get-command", "get-help", "select-object", "foreach-object",
  "where-object", "sort-object",
]);

/** Split on shell control operators, keeping quotes and `\` escapes intact. */
function segments(command: string): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let token = "";
  let quote: '"' | "'" | null = null;

  const pushToken = () => {
    if (token !== "") {
      current.push(token);
      token = "";
    }
  };
  const pushSegment = () => {
    pushToken();
    if (current.length) out.push(current);
    current = [];
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      // Inside double quotes, a backslash still escapes a quote, another
      // backslash, and the shell's own sigils; `"from \"../x\""` is ONE word,
      // and closing the word at that inner quote is how a grep pattern turned
      // into a stray verb naming an outside path. Single quotes escape
      // nothing: only the matching quote ends them.
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === "\\" && /["\\$`]/.test(command[i + 1] ?? "")) {
        token += command[i + 1];
        i += 1;
      } else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    // Only quotes and whitespace are shell-escapable in practice. A backslash
    // before anything else stays put, because on Windows it is a path
    // separator: dropping it turns `C:\apps\x` into `C:appsx`.
    if (ch === "\\" && /["' \t\n]/.test(command[i + 1] ?? "")) {
      token += command[i + 1];
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    if (ch === "|" || ch === ";" || ch === "&" || ch === "\n") {
      const next = command[i + 1];
      if ((ch === "|" && next === "|") || (ch === "&" && next === "&")) {
        pushSegment();
        i += 1;
        continue;
      }
      // `&>` and `2>&1`: a redirection, not a control operator.
      if (ch === "&" && (next === ">" || next === "&")) {
        token += ch;
        continue;
      }
      pushSegment();
      continue;
    }
    if (ch === ">") {
      // A redirect starts where the previous token ends; `2>` folds the fd in.
      pushToken();
      let op = ">";
      if (current.length && /^\d+$/.test(current[current.length - 1])) {
        op = `${current.pop()}>`;
      }
      if (command[i + 1] === ">") {
        op += ">";
        i += 1;
      }
      current.push(op);
      continue;
    }
    token += ch;
  }
  pushSegment();
  return out;
}

/** Redirect operators the tokenizer can emit: `>`, `>>`, `2>`, `2>>`, `&>`, `&>>`. */
const REDIRECT_RE = /^(?:\d*&?>&?\d*|\d*>>?|&>>?)$/;

/** Paths that are not files the user cares about protecting. */
const SINKS = new Set(["/dev/null", "nul", "nul:", "/dev/stdout", "/dev/stderr", "/dev/tty"]);

function isSink(token: string): boolean {
  return SINKS.has(token.toLowerCase().replace(/\\/g, "/"));
}

const WINDOWS_FLAG_RE = /^\/{1,2}([A-Za-z][A-Za-z0-9]*)(?:$|[?:=])/;

/**
 * Windows options such as /T and /FI are not POSIX absolute paths. Git Bash
 * doubles the slash (//PID, //F, //T) so MSYS does not turn the flag into a
 * path argument; those doubled forms are flags too, not C:\PID / C:\F.
 */
function isWindowsFlag(token: string): boolean {
  if (process.platform !== "win32") return false;
  const match = WINDOWS_FLAG_RE.exec(token);
  return !!match && !MSYS_ROOTS.has(match[1].toLowerCase());
}

/** Keep heredoc commands, but do not parse their bodies as shell commands. */
function stripHeredocBodies(command: string): string {
  if (!command.includes("<<")) return command;
  const lines = command.split("\n");
  const kept = [...lines];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /<<-?\s*(?:(['"])([^'"]+)\1|([A-Za-z_][A-Za-z0-9_]*))/.exec(lines[i]);
    if (!match) continue;
    const delimiter = match[2] ?? match[3];
    if (!delimiter) continue;
    kept[i] = lines[i].slice(0, match.index);
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      kept[j] = "";
      if (lines[j].trim() === delimiter) {
        end = j;
        break;
      }
    }
    i = end;
  }
  return kept.join("\n");
}

/** Expand `~/`, resolve against the running cwd, and report it if outside. */
function outsideOf(token: string, here: string, cwd: string): string | null {
  if (!token || token === "-") return null;
  if (token.startsWith("-") && !token.startsWith("~/")) return null;
  const home = normalizePath((process.env.USERPROFILE ?? process.env.HOME ?? "").replace(/[\\/]+$/, ""));
  const expanded =
    token === "~" || token.startsWith("~/")
      ? resolve(home || token, token === "~" ? "" : token.slice(2))
      : token;
  const normalized = normalizePath(expanded);
  if (isWindowsFlag(normalized)) return null;
  if (!/^[a-zA-Z]:[\\/]/.test(normalized) && !normalized.startsWith("/") && !normalized.startsWith("\\\\")) {
    // Relative: only interesting when the shell has moved outside already.
    const abs = resolve(normalizePath(here), normalized);
    return isOutside(cwd, abs) ? abs : null;
  }
  const abs = resolve(normalized);
  return isOutside(cwd, abs) ? abs : null;
}

function verbOf(tokens: string[]): { verb: string; rest: string[] } {
  let i = 0;
  while (
    i < tokens.length &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) ||
      /^(sudo|doas|command|time|nohup|env|busybox|start)$/i.test(tokens[i]))
  ) {
    i += 1;
  }
  const raw = tokens[i] ?? "";
  const verb = (raw.split(/[\\/]/).pop() ?? "").replace(/\.exe$/i, "").toLowerCase();
  return { verb, rest: tokens.slice(i + 1) };
}

/**
 * Outside paths one segment could touch, and how. A segment writes when it
 * redirects a stream to a file, names a mutating verb (or an unknown verb plus
 * an outside path), edits in place, or moves the working directory - after a
 * `cd`/`-C` outside, every relative path in the rest of the line lands outside
 * too, so the moved directory itself is reported.
 */
function segmentTargets(
  tokens: string[],
  cwd: string,
  cwdHere: string,
): { targets: OutsideTarget[]; cwdHere: string } {
  const targets: OutsideTarget[] = [];
  let here = cwdHere;
  if (!tokens.length) return { targets, cwdHere: here };

  // Redirections first: `cat x > ../y` is a write whatever the verb is.
  for (let i = 0; i < tokens.length; i += 1) {
    if (!REDIRECT_RE.test(tokens[i])) continue;
    if (tokens[i].includes("&") && !tokens[i + 1]) continue;
    const file = tokens[i + 1] ?? "";
    if (!file || isSink(file) || /^\d+$/.test(file) || file.startsWith("&")) continue;
    const hit = outsideOf(file, here, cwd);
    if (hit) targets.push({ path: hit, how: "output redirect" });
  }

  const { verb, rest } = verbOf(tokens);
  // `sed -i` and friends read like filters but rewrite the file in place.
  const inPlace = rest.some((t) => /^-[0-9]*i(\.|in-place|$)/.test(t) || t === "--in-place");

  // A directory move redefines what "outside" means for everything after it.
  const moverIndex = rest.findIndex((t, i) =>
    (t === "-C" || t === "--directory" || t === "--prefix" || t === "--work-dir" ||
      (t === "-d" && /^(unzip|7z|zip)$/i.test(verb)) || (t === "--cd" && verb === "make")) &&
    rest[i + 1],
  );
  if (verb === "cd" || moverIndex >= 0) {
    const moved = verb === "cd" ? (rest[0] ?? "") : (rest[moverIndex + 1] ?? "");
    const home = normalizePath((process.env.USERPROFILE ?? process.env.HOME ?? "").replace(/[\\/]+$/, ""));
    const expanded = normalizePath(
      moved === "~" || moved.startsWith("~/")
        ? resolve(home || normalizePath(here), moved === "~" ? "" : moved.slice(2))
        : moved,
    );
    here = resolve(normalizePath(here), expanded);
    if (isOutside(cwd, here)) {
      targets.push({
        path: here,
        how: verb === "cd" ? "cd (later paths land there)" : `${verb} --directory`,
      });
    }
  }

  // A reporting subcommand reads, whatever its arguments look like: `git -C
  // ../other status` must not come back as a plan to touch a file named
  // `status`. In-place editing is still a write even for these verbs.
  const subcommand = rest.find((t) => !t.startsWith("-")) ?? "";
  const reportingOnly =
    /^(git|hg|svn|npm|pnpm|yarn|bun|cargo|dotnet|mvn|gradle|make)$/i.test(verb) &&
    READ_SUBCOMMANDS.has(subcommand.toLowerCase());

  if (READ_VERBS.has(verb) && !inPlace) return { targets, cwdHere: here };
  if (reportingOnly && !inPlace) return { targets, cwdHere: here };

  // Unknown verbs count as writers: an unexpected question is a keystroke, an
  // unexpected write outside the project is the user's work.
  const mutating = WRITE_VERBS.has(verb) || inPlace || !!(verb && !READ_VERBS.has(verb));

  if (!mutating) return { targets, cwdHere: here };

  for (const t of rest) {
    if (REDIRECT_RE.test(t) || isSink(t)) continue;
    const hit = outsideOf(t, here, cwd);
    if (hit) targets.push({ path: hit, how: verb || "command" });
  }
  // The cwd moved outside and the command writes: a relative target is enough.
  if (targets.length === 0 && isOutside(cwd, here)) {
    targets.push({ path: here, how: `${verb || "command"} runs there` });
  }
  return { targets, cwdHere: here };
}

/**
 * Outside paths a shell command could touch. Empty means it stays inside the
 * workspace and runs without asking. Unknown verbs count as writers: a stray
 * question costs a keystroke, a silent write outside the project costs the
 * user's work.
 */
export function shellOutsideTargets(command: string, cwd: string): OutsideTarget[] {
  const seen = new Map<string, OutsideTarget>();
  const root = normalizePath(cwd);
  let here = root;
  for (const tokens of segments(stripHeredocBodies(command))) {
    const result = segmentTargets(tokens, root, here);
    here = result.cwdHere;
    for (const target of result.targets) {
      const key = grantKey(target.path);
      if (!seen.has(key)) seen.set(key, target);
    }
  }
  return [...seen.values()];
}

/**
 * What a file tool needs from the user, if anything: null when the path is
 * inside the workspace, already granted for this tab, or the session allows
 * outside work (`/outside allow`).
 */
export function neededPermission(input: {
  cwd: string;
  abs: string;
  allowOutside: boolean;
  grants: readonly string[];
}): OutsideTarget | null {
  if (input.allowOutside) return null;
  if (!isOutside(input.cwd, input.abs)) return null;
  if (isGranted(input.grants, input.abs)) return null;
  return { path: normalizePath(input.abs), how: "file tool" };
}
