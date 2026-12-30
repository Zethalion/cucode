import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { toolEnabled, type Config, type ShellChoice } from "./config";
import { AgentMode, CucodeMode, isWriteTool, modeAllowsTool, modeDisabledMessage } from "./mode";
import { pluginToolByName, runPluginTool, surfaceFor } from "./surfaces";
import { startShell, type ShellJob } from "./shell";
import { MAX_PARALLEL_TASKS } from "./taskpool";
import {
  displayPath,
  grantDirFor,
  isGranted,
  isOutside,
  shellOutsideTargets,
  type OutsideTarget,
} from "./workspace";

// How long a shell command may run in the foreground before it is moved to
// the background so the model keeps working; the output is injected into the
// conversation when it lands. Overridable for tests via CUCODE_SHELL_GRACE.
export const SHELL_GRACE_MS = Math.max(
  0,
  Number(process.env.CUCODE_SHELL_GRACE ?? 5_000) || 0,
);
import { addMemory, searchMemories, MEMORY_KINDS } from "./memory";
import { loadSkill } from "./skills";
import { SUBAGENT_LOG_CHARS, SUBAGENT_TOOLS, newSubagentWorker, runSubagent, subagentBudget, type SubagentResult, type SubagentWorker } from "./subagents";
import { displayToolArguments } from "./text";
import { diffBlock } from "./diff";
import { analyzeImage, formatImageStats, isImagePath, parseImageCrop, type ImageCrop } from "./image";

export const IMAGE_READ_NOTE =
  "The file is an image: it is shown to the user as a thumbnail in the chat (they can click it to expand). Its pixels are not returned as text — describe what you need to see, or ask the user.";

/** Uppercase format tag for the image summary, taken from the extension. */
function imageFormat(path: string): string {
  const m = path.match(/\.(\w+)$/);
  return (m?.[1] ?? "image").toUpperCase();
}

/**
 * read_file result for an image path: a thumbnail notice for the user plus a
 * measured content summary (dimensions, brightness, dominant colors) for the
 * model. With image vision on, main.ts also attaches the picture itself to
 * the tool message so the model's vision tower analyses the content: a
 * low-res overview first (visionLowRes), then high-res crops the model
 * requests itself via the crop argument — its own magnifying glass.
 */
export async function imageReadResult(
  abs: string,
  config: Config,
  crop?: ImageCrop | null,
): Promise<string> {
  const thumb = "Shown to the user as a clickable thumbnail in the chat (click to expand; s sends a zoomed view back).";
  const stats = await analyzeImage(abs, crop);
  const region = crop ? `crop ${crop.w}x${crop.h} at (${crop.x},${crop.y}) of ` : "";
  const head = stats
    ? `[image: ${abs} — ${region}${formatImageStats(stats, imageFormat(abs))}. ${thumb}`
    : `[image: ${abs} — image file; the pixels could not be decoded, so no summary is available. ${thumb}`;
  let tail: string;
  if (!config.imageVision) {
    tail = "Its pixels are not sent to you (image vision is off) — describe what you need to see, or ask the user.";
  } else if (config.visionPrompt.trim()) {
    // User-supplied instruction replaces the built-in overview/crop wording.
    tail = config.visionPrompt.trim();
  } else if (crop) {
    tail = "This region is attached at full detail resolution: describe the details visible in it.";
  } else if (config.visionLowRes) {
    tail =
      "A low-resolution overview is attached for a quick first read: analyse the whole scene, " +
      "then call read_file again on this path with crop {x,y,w,h} (source pixels, see the dimensions above) " +
      "to inspect any point of interest at full detail.";
  } else {
    tail = "The picture is attached to this result: analyse its content with your vision before answering.";
  }
  return `${head} ${tail}]`;
}

export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read a UTF-8 text file and return numbered lines. Images show the user a thumbnail and return a measured summary (dimensions, brightness, dominant colors); a low-res copy is attached for vision — re-read with crop and/or maxSide for high-res detail of a region.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path." },
          offset: { type: "integer", description: "1-based first line to read. Default 1." },
          limit: { type: "integer", description: "Maximum lines. Default 200." },
          crop: {
            type: "object",
            description:
              "Images only: source-pixel region {x,y,w,h} (top-left + size) to view at full detail; keep it roughly square and inside the image.",
            properties: {
              x: { type: "integer" },
              y: { type: "integer" },
              w: { type: "integer" },
              h: { type: "integer" },
            },
            required: ["x", "y", "w", "h"],
          },
          maxSide: {
            type: "integer",
            description: "Images only: long side in px of the attached picture (128-1536), overriding the default tier.",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Write a complete UTF-8 text file, creating parent directories automatically.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path." },
          content: { type: "string", description: "Full file content to write." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace an exact snippet in a text file. Use this for targeted edits instead of rewriting whole files.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path." },
          old_string: { type: "string", description: "Exact text to replace." },
          new_string: { type: "string", description: "Replacement text." },
          replace_all: { type: "boolean", description: "Replace every occurrence. Default false." },
        },
        required: ["path", "old_string", "new_string"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "glob",
      description: "Find files matching a glob pattern.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Glob pattern, e.g. '**/*.ts'." },
          path: { type: "string", description: "Directory to search. Default '.'." },
          max_results: { type: "integer", description: "Maximum results. Default 200." },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grep",
      description: "Search file contents with a regular expression.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Regular expression to search for." },
          path: { type: "string", description: "Directory to search. Default '.'." },
          glob: { type: "string", description: "File glob to limit search. Default '**/*'." },
          case_sensitive: { type: "boolean", description: "Use case-sensitive matching. Default true." },
          max_results: { type: "integer", description: "Maximum matching lines. Default 100." },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell",
      description:
        "Run a shell command in the workspace using Git Bash or pwsh, and return stdout, stderr, and exit code. Parallel tool calls run up to 16 at once; commands slower than a few seconds move to the background automatically (their output arrives later as a system message — never re-run a backgrounded command); calls beyond the cap queue until a slot frees.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Command to execute." },
          shell: { type: "string", enum: ["bash", "pwsh"], description: "Override the configured shell." },
          timeout: { type: "integer", description: "Timeout in ms. Default 30000; backgrounded jobs get >=10 min." },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remember",
      description:
        "Save a durable fact, preference, or decision to the cross-session memory store (~/.cucode/memory.db). " +
        "Future sessions carry ONE index line per record - the id, kind, topic and your summary - and use `recall` " +
        "to read the full text, so write the first sentence to stand alone as that line: the rest is kept, not " +
        "shown. A near-duplicate of an existing record merges into it instead of being filed twice, and naming " +
        "`replaces` retires an older fact (it stays for audit, out of the index). Do not store anything the repo " +
        "already records.",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "The fact to remember, one or two sentences." },
          kind: {
            type: "string",
            enum: ["note", "preference", "decision", "fact", "reference"],
            description: "Memory kind. Default note.",
          },
          title: { type: "string", description: "Short label for the memory. Optional." },
          tags: { type: "string", description: "Comma-separated tags, e.g. build,test. Optional." },
          pin: { type: "boolean", description: "Pin so it is always listed first. Default false." },
          summary: {
            type: "string",
            description: "The index line (120 chars). Derived from the first sentence when omitted.",
          },
          topic: {
            type: "string",
            description: "Grouping key for the index. Defaults to the first tag.",
          },
          replaces: {
            type: "integer",
            description: "Id of a record this one supersedes; it stops being injected, both stay on disk.",
          },
          valid_until: {
            type: "string",
            description: "ISO date this fact stops being carried (engine versions, ports, served model ids).",
          },
        },
        required: ["content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "recall",
      description:
        "Read the cross-session memory store: the system prompt carries only one index line per record, so this " +
        "is where the full text lives. Search words are ranked by where they match (title, tags and topic first, " +
        "then the summary, then the body), so a query in different words still reaches the record.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Text to search across all memories." },
          kind: {
            type: "string",
            enum: ["note", "preference", "decision", "fact", "reference", "all"],
            description: "Limit to one kind. Default all.",
          },
          topic: { type: "string", description: "Limit to one topic, e.g. strata. Optional." },
          include_stale: {
            type: "boolean",
            description: "Include superseded, expired and set-aside records. Default false.",
          },
          limit: { type: "integer", description: "Maximum matches to return. Default 10." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "skill",
      description:
        "Load one skill's full instructions on demand. The system prompt carries only a compact index (name + description); call with the exact name when a task clearly matches an available skill, then follow the returned instructions.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Exact skill name from the index." },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Pause the turn and put a concrete choice to the person: a question plus two to six short options, rendered as a selectable popup. cucode appends a final row - \"you decide, proceed on your own judgment\" - and the input box stays live, so the person can type their own answer instead of picking a row; whatever comes back is this tool's result. Esc closes the popup and STOPS the turn: the person took the floor back, so do not pick a course, re-ask, or carry on. Keep each option to one short clause: the box wraps a long one across rows, but a choice that needs a sentence of explanation belongs in the question. Use it when a decision genuinely belongs to the person and the options are known; ask in prose when the answer is open-ended.",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "The question, one line." },
          options: {
            type: "array",
            items: { type: "string" },
            description: "Two to six short answer options; the person picks one of these.",
          },
        },
        required: ["question", "options"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "subagent",
      description:
        "Hand one bounded reading task to a fresh conversation and take back only its report. The worker " +
        "starts with no memory of this chat, reads with its own tools (read_file, glob, grep, shell) and " +
        "cannot write, so the grep output and file scrolls it wades through never enter this " +
        "conversation's prompt. cucode offers it only while the provider decodes two or more " +
        "conversations at once - it reads the server's own slot count, and one spare slot means one " +
        "worker at a time. Use it for \"where is X handled\", \"which of these files writes Y\", or a " +
        "survey whose raw output you would rather not carry: not for a change you are about to make " +
        "yourself. The brief must be self-contained - the worker cannot see this conversation - so name " +
        "the paths, the question and the shape of the answer.",
      parameters: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "The whole brief: what to find out, and what the report should say.",
          },
          scope: {
            type: "string",
            description: "Paths, symbols or names to start from (optional).",
          },
          maxSteps: {
            type: "integer",
            description: "Tool rounds the worker may use (default 12, ceiling 24).",
          },
        },
        required: ["task"],
      },
    },
  },
] as const;

/** Every built-in tool name, in registry order. */
export const BUILTIN_TOOL_NAMES: string[] = TOOL_DEFINITIONS.map((tool) => tool.function.name);

/**
 * The built-ins to offer the model: everything except the tools switched off in
 * settings (config menu, Tools tab). MCP servers bring their own enabled flag,
 * handled where their tools are collected.
 *
 * `subagent` answers to the provider as well as to settings: it is offered only
 * while the server has a decode slot to run a worker in (two or more at once,
 * this thread keeping one). A model that is never shown the tool cannot call it,
 * which is the point - on a single-slot server a "worker" would only queue behind
 * this conversation and slow both.
 */
export function enabledToolDefinitions(config: Config, mode: AgentMode = "build") {
  return TOOL_DEFINITIONS.filter((tool) => {
    const name = tool.function.name;
    if (!toolEnabled(config, name) || !modeAllowsTool(mode, name)) return false;
    if (name === "subagent") return subagentBudget(config) >= 1;
    return true;
  });
}

/**
 * The built-ins a config switches off, in registry order. TOOL_DEFINITIONS is
 * read inside the call, not from a module-level derived const: the prompt
 * builder reaches this during a circular-import pass (tools -> ui -> plugins ->
 * a plugin -> main -> sessions, whose top-level applySystemPrompt runs before
 * this module's body has finished), and a derived const would still sit in the
 * temporal dead zone at that moment.
 */
export function disabledToolNames(config: Config): string[] {
  return TOOL_DEFINITIONS.filter((tool) => !toolEnabled(config, tool.function.name)).map(
    (tool) => tool.function.name,
  );
}

/**
 * What a switched-off tool answers when it is called anyway: a sentence for the
 * model to read, not a stack trace. A model that hallucinates a call for a tool
 * it was never offered gets this back and changes course.
 */
export function toolDisabledMessage(name: string): string {
  return (
    `Tool "${name}" is switched off in cucode's settings (config menu, Tools tab), ` +
    "so it is unavailable this session. Work without it, or ask the user to enable it."
  );
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = "\n… output truncated …\n";
  const head = Math.max(0, Math.floor((limit - marker.length) / 2));
  const tail = Math.max(0, limit - marker.length - head);
  return text.slice(0, head) + marker + text.slice(text.length - tail);
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export function parseArguments(raw: string): Record<string, unknown> {
  if (!raw || raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON tool arguments: ${raw.slice(0, 300)}`);
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1 && keys[0] === "incomplete_arguments" && typeof obj.incomplete_arguments === "string") {
      const inner = obj.incomplete_arguments;
      if (!inner || inner.trim() === "") return {};
      try {
        const unwrapped = JSON.parse(inner);
        if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
          return unwrapped as Record<string, unknown>;
        }
        return {};
      } catch {
        throw new Error(`Invalid JSON tool arguments: ${inner.slice(0, 300)}`);
      }
    }
    return obj;
  }
  return {};
}

function resolvePath(cwd: string, path: string): string {
  // Reads are not gated: the model may look anywhere on this machine (the turn
  // loop notes a new outside directory once). Writes go through
  // authorizeOutside, which asks the user before anything lands outside.
  return resolve(cwd, path);
}

/** What the user answers when a write would lands outside the workspace. */
export type OutsideAnswer = "once" | "always" | "deny" | "deny_all";

/**
 * How a session supplies permission. The TUI wires this to its confirm prompt
 * and keeps "always" grants on the tab, so they die with it; the web surface
 * has no approver and leaves `ask` unset, which turns an outside write into a
 * refusal the model can read.
 */
export interface OutsidePolicy {
  /** Directories the user has already approved for this tab. */
  grants: readonly string[];
  /** The prompt itself. `others` counts further outside paths in the same call. */
  ask?: (req: { tool: string; path: string; how: string; others: number }) => Promise<OutsideAnswer>;
  /** Records an "always" answer for the target's directory. */
  grant?: (dir: string) => void;
}

/**
 * The workspace gate for one call: inside paths and already-approved
 * directories pass silently, a new outside directory is asked about once, and a
 * refusal comes back as words the model can act on rather than a stack trace.
 */
export async function authorizeOutside(
  tool: string,
  cwd: string,
  targets: OutsideTarget[],
  config: Config,
  outside?: OutsidePolicy,
): Promise<void> {
  if (config.allowOutsideWorkspace || targets.length === 0) return;
  // Inside paths are the whole point of the workspace: they never ask, however
  // many of them one call names.
  const fresh = targets.filter(
    (target) => isOutside(cwd, target.path) && !isGranted(outside?.grants ?? [], target.path),
  );
  if (!fresh.length) return;
  const first = fresh[0];
  if (!outside?.ask) {
    throw new Error(
      `${tool} would touch ${displayPath(cwd, first.path)}, outside the workspace ` +
        `(${cwd}), and this surface cannot ask the user. Work inside the ` +
        "workspace, or have the user run /outside allow.",
    );
  }
  const answer = await outside.ask({
    tool,
    path: first.path,
    how: first.how,
    others: fresh.length - 1,
  });
  if (answer === "always") {
    outside.grant?.(grantDirFor(first.path));
    return;
  }
  if (answer === "deny") {
    throw new Error(
      `The user declined this write outside the workspace: ${displayPath(cwd, first.path)} ` +
        `(${first.how}). Keep the change inside the workspace (${cwd}), or ask the ` +
        "user to approve that path or run /outside allow.",
    );
  }
}

/**
 * Read a file referenced from the prompt with `@path`, numbered like read_file.
 * Keeps the injected content bounded by the configured tool-output limit.
 */
export function readFileForPrompt(path: string, config: Config, cwd: string): string {
  const abs = resolvePath(cwd, path);
  if (isImagePath(abs)) {
    return `[image: ${abs} — shown to the user as a thumbnail in the chat. ${IMAGE_READ_NOTE}]`;
  }
  const content = readFileSync(abs, "utf8");
  const lines = content.split(/\r?\n/);
  const shownCount = Math.min(lines.length, 1_000);
  const numbered = lines.slice(0, shownCount).map((line, i) => `${i + 1}\t${line}`);
  return truncate(
    `path: ${abs}\nlines 1-${shownCount} of ${lines.length}\n${numbered.join("\n")}`,
    Math.max(200, config.maxToolOutputChars),
  );
}

/**
 * Hooks the calling surface (the TUI's turn loop) installs so a delegated
 * worker appears as a subtask the user can watch: a yellow header tab plus its
 * own pane. `tools.ts` stays the only place a worker runs; these callbacks only
 * report what it is doing, and `started` hands back nothing because the record
 * itself is the live view - the pane reads it while the run is still going.
 */
export interface SubagentHooks {
  /** The worker exists and may start: open its tab. */
  started: (worker: SubagentWorker) => void;
  /** One step of progress, already folded into the worker's record. */
  progress: (worker: SubagentWorker) => void;
  /** The run is over (report, refusal, stop or failure). */
  finished: (
    worker: SubagentWorker,
    outcome: { report?: string; error?: string; cancelled?: boolean },
  ) => void;
}

export async function runTool(
  name: string,
  rawArguments: string,
  config: Config,
  cwd: string,
  onShellBackground?: (job: ShellJob) => void,
  outside?: OutsidePolicy,
  mode: AgentMode = "build",
  askUser?: (question: string, options: string[]) => Promise<string | null>,
  cucodeMode: CucodeMode = "code",
  signal?: AbortSignal,
  subagent?: SubagentHooks,
): Promise<string> {
  const surface = surfaceFor(cucodeMode);
  if (surface?.toolPolicy === "none") {
    throw new Error(
      surface.toolUnavailableMessage?.(name) ??
        `Tool "${name}" is unavailable on ${surface.label}; ${surface.label} offers no tools.`,
    );
  }
  // The settings' tool switches apply here too, not just to the tool list: a
  // model that calls a switched-off tool anyway gets words it can act on
  // instead of the tool's real work.
  if (!toolEnabled(config, name)) {
    throw new Error(toolDisabledMessage(name));
  }
  // Plan mode is read-only: write tools are refused the same way, so a call
  // that arrives anyway (a hallucinated name, or a turn built before the
  // switch) answers in words instead of writing.
  if (mode === "plan" && isWriteTool(name)) {
    throw new Error(modeDisabledMessage(name, mode));
  }
  const args = parseArguments(rawArguments);
  const outputLimit = Math.max(200, config.maxToolOutputChars);
  // Plugin tools run before the built-in switch: a plugin registers its tool
  // definition and executor together, and only surfaces that offer it reach here.
  const pluginTool = pluginToolByName(name, cucodeMode);
  if (pluginTool) {
    return await runPluginTool(name, args, { config, cwd, mode, cucodeMode });
  }

  switch (name) {
    case "read_file": {
      const path = String(args.path ?? "");
      if (!path) throw new Error("read_file requires a path");
      const abs = resolvePath(cwd, path);
      if (isImagePath(abs)) {
        return await imageReadResult(abs, config, parseImageCrop(args.crop));
      }
      const content = await Bun.file(abs).text();
      const lines = content.split(/\r?\n/);
      const offset = Math.max(1, Number(args.offset ?? 1));
      const limit = Math.min(Math.max(1, Number(args.limit ?? 200)), 1_000);
      const start = offset - 1;
      const end = Math.min(lines.length, start + limit);
      const slice = lines.slice(start, end);
      if (!slice.length) {
        return `path: ${abs}\n(no lines at offset ${offset})`;
      }
      const numbered = slice.map((line, i) => `${start + i + 1}\t${line}`);
      return truncate(
        `path: ${abs}\nlines ${start + 1}-${end} of ${lines.length}\n${numbered.join("\n")}`,
        outputLimit,
      );
    }

    case "write_file": {
      const path = String(args.path ?? "");
      if (!path) throw new Error("write_file requires a path");
      const content = String(args.content ?? "");
      const abs = resolvePath(cwd, path);
      await authorizeOutside("write_file", cwd, [{ path: abs, how: "new file" }], config, outside);
      // Snapshot the old version before overwriting: an overwrite is a file
      // edit too, so its diff lands in the result (a brand-new file has no
      // diff — the call box already shows the whole content).
      const previous = existsSync(abs) ? await Bun.file(abs).text() : "";
      mkdirSync(dirname(abs), { recursive: true });
      const bytes = await Bun.write(abs, content);
      return `Wrote ${formatNumber(bytes)} bytes to ${abs}${previous ? diffBlock(previous, content) : ""}`;
    }

    case "edit_file": {
      const path = String(args.path ?? "");
      const oldString = String(args.old_string ?? "");
      const newString = String(args.new_string ?? "");
      const replaceAll = Boolean(args.replace_all ?? false);
      if (!path) throw new Error("edit_file requires a path");
      if (!oldString) throw new Error("edit_file requires old_string");
      const abs = resolvePath(cwd, path);
      await authorizeOutside("edit_file", cwd, [{ path: abs, how: "edit" }], config, outside);
      const original = await Bun.file(abs).text();

      if (!original.includes(oldString)) {
        throw new Error(`old_string was not found in ${abs}`);
      }

      let updated: string;
      let count: number;
      if (replaceAll) {
        const parts = original.split(oldString);
        count = parts.length - 1;
        updated = parts.join(newString);
      } else {
        const index = original.indexOf(oldString);
        count = 1;
        updated = original.slice(0, index) + newString + original.slice(index + oldString.length);
      }

      const bytes = await Bun.write(abs, updated);
      return `Edited ${abs} (${count} replacement(s), ${formatNumber(bytes)} bytes written)${diffBlock(original, updated)}`;
    }

    case "glob": {
      const pattern = String(args.pattern ?? "**/*");
      const path = String(args.path ?? ".");
      const maxResults = Math.min(Math.max(1, Number(args.max_results ?? 200)), 1_000);
      const abs = resolvePath(cwd, path);
      const matches = [...new Bun.Glob(pattern).scanSync({ cwd: abs, onlyFiles: true })].slice(0, maxResults);
      return truncate(
        `path: ${abs}\npattern: ${pattern}\n${matches.join("\n") || "(no matches)"}`,
        outputLimit,
      );
    }

    case "grep": {
      const pattern = String(args.pattern ?? "");
      if (!pattern) throw new Error("grep requires a pattern");
      const path = String(args.path ?? ".");
      const fileGlob = String(args.glob ?? "**/*");
      const caseSensitive = args.case_sensitive !== false;
      const maxResults = Math.min(Math.max(1, Number(args.max_results ?? 100)), 500);
      const abs = resolvePath(cwd, path);

      let regex: RegExp;
      try {
        regex = new RegExp(pattern, caseSensitive ? "" : "i");
      } catch {
        throw new Error(`Invalid grep regular expression: ${pattern}`);
      }

      const files = [...new Bun.Glob(fileGlob).scanSync({ cwd: abs, onlyFiles: true })];
      const matches: string[] = [];

      for (const rel of files) {
        let text: string;
        try {
          text = await Bun.file(join(abs, rel)).text();
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (regex.test(lines[i])) {
            matches.push(`${rel}:${i + 1}: ${lines[i]}`);
            if (matches.length >= maxResults) break;
          }
        }
        if (matches.length >= maxResults) break;
      }

      return truncate(
        `path: ${abs}\npattern: ${pattern}\n${matches.join("\n") || "(no matches)"}`,
        outputLimit,
      );
    }

    case "ask_user": {
      const question = String(args.question ?? "").trim();
      const rawOptions = Array.isArray(args.options) ? (args.options as unknown[]) : [];
      const options = rawOptions.map((option) => String(option ?? "").trim()).filter(Boolean).slice(0, 6);
      if (!question) throw new Error("ask_user requires a question");
      if (options.length < 2) throw new Error("ask_user needs at least two usable options; ask in prose instead");
      if (!askUser) return "[ask_user: no prompt surface here; ask the question in prose.]";
      const answer = await askUser(question, askUserRows(options));
      if (answer === null) {
        // Esc: the box closed and the floor went back to the person. The turn
        // loop stops on this (see turn.ts); the words here are for the record.
        return '[ask_user: the person dismissed the question (Esc) without choosing and took the floor back. Do not re-ask the same way and do not pick a course yourself: cucode ends this turn so they can say it in their own words - close with one short line.]';
      }
      if (answer === ASK_DECIDE_OPTION) {
        return '[ask_user: the person chose "you decide" - proceed on your own judgment. Name the course you took and why in one line, then carry on.]';
      }
      // Anything else the person typed while the box was open is their own
      // answer, sent from the input box rather than picked from a row.
      return `User answered: ${answer}`;
    }

    case "subagent": {
      const task = String(args.task ?? "").trim();
      if (!task) throw new Error("subagent requires a task");
      const budget = subagentBudget(config);
      if (budget < 1) {
        // The tool is only offered when a slot exists, so arriving here means
        // the provider moved under the session, or the model called a tool it
        // was never shown. Either way: say what the server can do, not a error.
        return (
          `[subagent did not run: the provider decodes ${config.providerParallel || "an unknown number of"} ` +
          "conversation(s) at a time, so there is no slot for a worker. Do the reading yourself, or ask the " +
          "user to start the server with two or more batch slots.`]"
        );
      }
      // A worker reads. The allowlist is enforced in the injected runner, not
      // just in the list it is shown: a hallucinated write_file comes back as a
      // refusal instead of touching the repo. (Plan mode is not the guard here -
      // it counts `shell` as a write, and a worker that cannot run `rg` or
      // `bun test` is a worker that cannot finish.)
      const workerTools = TOOL_DEFINITIONS.filter((tool) =>
        (SUBAGENT_TOOLS as readonly string[]).includes(tool.function.name),
      );
      // The worker gets its own abort controller, chained to the turn's: closing
      // its tab stops only that worker, while Esc on the turn still stops both.
      const worker = newSubagentWorker(task, String(args.scope ?? ""));
      const controller = new AbortController();
      const stopTurn = () => controller.abort();
      if (signal) {
        if (signal.aborted) stopTurn();
        else signal.addEventListener("abort", stopTurn, { once: true });
      }
      let cancelNotice = "";
      worker.cancel = () => {
        cancelNotice = "cancelled by the user";
        controller.abort();
      };
      subagent?.started(worker);
      let result: SubagentResult;
      try {
        result = await runSubagent(
          { task, scope: worker.scope, maxSteps: Number(args.maxSteps ?? 0) || undefined },
          {
            config,
            cwd,
            tools: workerTools,
            signal: controller.signal,
            runTool: async (workerName, rawArguments, workerConfig, workerCwd) => {
              if (!(SUBAGENT_TOOLS as readonly string[]).includes(workerName)) {
                return `[${workerName} is not available to a subagent: it reads and searches, it does not change things]`;
              }
              return runTool(workerName, rawArguments, workerConfig, workerCwd, undefined, outside, "build", undefined, "code", controller.signal);
            },
            onEvent: (event) => {
              if (event.type === "acquired") {
                worker.startedAt = Date.now();
                worker.tail = "round 1 · thinking";
              } else if (event.type === "round") {
                worker.steps = event.step;
                if (event.content.trim()) {
                  worker.log.push({ kind: "assistant", text: event.content.trim(), t: Date.now() });
                }
                worker.tail = `round ${event.step} · ${event.content.trim() ? "said something" : "calling tools"}`;
              } else {
                worker.toolCalls += 1;
                worker.log.push({
                  kind: "tool",
                  text: `${event.name}(${displayToolArguments(event.arguments)})\n${event.output.slice(0, SUBAGENT_LOG_CHARS)}${event.output.length > SUBAGENT_LOG_CHARS ? "…[shown in the pane, capped]" : ""}`,
                  t: Date.now(),
                });
                worker.tail = `round ${worker.steps} · ${event.name}`;
              }
              // A worker's log is a live view, not an archive: keep its tail.
              if (worker.log.length > 60) worker.log.splice(0, worker.log.length - 60);
              subagent?.progress(worker);
            },
          },
        );
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // Closing the tab is the one stop cucode causes on purpose, so it answers
        // in words the model can act on. A turn abort or a provider failure keeps
        // the old contract and propagates: the turn loop already turns it into
        // "Tool error: …" for the conversation.
        subagent?.finished(worker, { error: cancelNotice || why, cancelled: !!cancelNotice });
        if (!cancelNotice) throw error;
        return (
          `[subagent ${worker.id} stopped: the user closed its tab (${why}). It had used ` +
          `${worker.steps} round(s) and ${worker.toolCalls} tool call(s). Work without it.]`
        );
      } finally {
        signal?.removeEventListener("abort", stopTurn);
      }
      if (result.refused) {
        // Nothing ran, so no tab earned one: retire it and say so in words.
        subagent?.finished(worker, { error: result.refused });
        return `[subagent did not run: ${result.refused}. Work without it.]`;
      }
      subagent?.finished(worker, { report: result.report });
      return `[subagent report - ${result.steps} round(s), ${result.toolCalls} tool call(s)]\n${result.report}`;
    }

    case "shell": {
      const command = String(args.command ?? "");
      if (!command) throw new Error("shell requires a command");
      const shell: ShellChoice = args.shell === "pwsh" ? "pwsh" : args.shell === "bash" ? "bash" : config.shell;
      const timeout = Number(args.timeout ?? 30_000);
      // A command that redirects, mutates or moves outside the project needs
      // the same permission as write_file: the shell is how most accidental
      // damage leaves the folder the session was called for.
      await authorizeOutside("shell", cwd, shellOutsideTargets(command, cwd), config, outside);
      const job = startShell(command, shell, cwd, timeout, outputLimit);
      // Fast commands answer inline; anything slower keeps running in the
      // background so the turn never blocks on a build or a watcher.
      const finishedFirst = await Promise.race([
        job.finished.then(() => true),
        new Promise<boolean>((resolveWait) => setTimeout(resolveWait, SHELL_GRACE_MS, false)),
      ]);
      if (finishedFirst) return job.result;
      job.extendTimeout(Math.max(timeout, 600_000));
      onShellBackground?.(job);
      // startedAt 0 means the job never got a task slot yet: it is stacked
      // in the queue behind the running tasks, not executing.
      if (job.startedAt === 0) {
        return `[shell ${job.id}: "${command}" is queued behind the running tasks (cucode runs at most ${MAX_PARALLEL_TASKS} parallel tasks at once, all kinds together). It will start on its own when a slot frees; its output will be added to the conversation automatically when it finishes. Keep working, do not re-run or poll for it.]`;
      }
      return `[shell ${job.id}: "${command}" is still running after ${Math.round(SHELL_GRACE_MS / 100) / 10}s and was moved to the background. Its output will be added to the conversation automatically when it finishes; keep working, do not re-run or poll for it.]`;
    }

    case "remember": {
      const content = String(args.content ?? "").trim();
      if (!content) throw new Error("remember requires content");
      const replaces = Number(args.replaces ?? 0);
      const saved = addMemory({
        content,
        kind: String(args.kind ?? "note"),
        title: String(args.title ?? ""),
        tags: String(args.tags ?? ""),
        pin: Boolean(args.pin),
        summary: String(args.summary ?? ""),
        topic: String(args.topic ?? ""),
        replaces: Number.isInteger(replaces) && replaces > 0 ? replaces : undefined,
        validUntil: String(args.valid_until ?? ""),
      });
      // A write that landed on an existing row is a merge, and saying so is how
      // the model stops filing the same fact a third time.
      const merged = saved.created !== saved.updated;
      return (
        `${merged ? "Merged into" : "Saved"} memory #${saved.id} [${saved.kind}]` +
        `${saved.pinned ? " pinned" : ""}${saved.replaces ? ` (replaces #${saved.replaces})` : ""}: ${saved.summary}`
      );
    }

    case "recall": {
      const query = String(args.query ?? "");
      const kind = String(args.kind ?? "all");
      if (kind !== "all" && !(MEMORY_KINDS as readonly string[]).includes(kind)) {
        throw new Error(`recall: bad kind "${kind}". use: ${MEMORY_KINDS.join("|")}|all`);
      }
      const limit = Math.min(Math.max(1, Number(args.limit ?? 10)), 50);
      const topic = String(args.topic ?? "").trim().toLowerCase();
      const matches = searchMemories(query, kind, {
        includeStale: Boolean(args.include_stale),
        topic: topic || undefined,
      }).slice(0, limit);
      if (!matches.length) return `(no memories matching "${query}")`;
      // The prompt carries one line per record, so this is where the text is:
      // full content, plus the provenance that says whether to trust it.
      return truncate(
        matches
          .map(
            (m) =>
              `#${m.id} [${m.kind}]${m.pinned ? " pinned" : ""}${m.stale ? " stale" : ""}${m.replaced_by ? ` replaced by #${m.replaced_by}` : ""} ` +
              `${m.title ? `${m.title}: ` : ""}${m.content}` +
              `${m.tags ? ` (${m.tags})` : ""}  topic ${m.topic || "-"}  updated ${m.updated}` +
              `${m.valid_until ? `  valid until ${m.valid_until}` : ""}  retrieved ${m.hits}×`,
          )
          .join("\n"),
        outputLimit,
      );
    }

    case "skill": {
      const name = String(args.name ?? "").trim();
      if (!name) throw new Error("skill requires a name");
      if (!config.skillsEnabled) {
        return "[skills are switched off (config menu, Skills tab: Skills index off); no skill was loaded.]";
      }
      return truncate(loadSkill(name, config, cwd), outputLimit);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/**
 * The row every ask_user popup ends with: the person hands the decision back
 * to the model without dismissing the question, which is a different thing
 * from Esc (close the box and take the floor back). It is cucode's own row,
 * never one the model wrote; picking it is turned into words below.
 */
export const ASK_DECIDE_OPTION = "You decide - proceed on your own judgment";

/**
 * The rows the popup shows: the model's options, then the decide row last. A
 * model that already offered the same escape hatch gets no duplicate.
 */
export function askUserRows(options: readonly string[]): string[] {
  const owned = options.some((option) =>
    /\b(you decide|your (own )?judgment|up to you|do what you think)\b/i.test(option),
  );
  return owned ? [...options] : [...options, ASK_DECIDE_OPTION];
}
