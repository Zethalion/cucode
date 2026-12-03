import { mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Config, ShellChoice } from "./config";
import { runShell } from "./shell";

export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file and return numbered lines. Paths are relative to the current workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path, relative to the workspace or absolute." },
          offset: { type: "integer", description: "1-based first line to read. Default 1." },
          limit: { type: "integer", description: "Maximum number of lines to read. Default 200." },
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
          path: { type: "string", description: "File path, relative to the workspace or absolute." },
          content: { type: "string", description: "Full file content to write." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List files and folders in a directory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path. Default '.'." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell",
      description: "Run a shell command in the workspace using Git Bash or pwsh, and return stdout, stderr, and exit code.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Command to execute." },
          shell: { type: "string", enum: ["bash", "pwsh"], description: "Override the configured shell for this command." },
          timeout: { type: "integer", description: "Timeout in milliseconds. Default 30000." },
        },
        required: ["command"],
      },
    },
  },
] as const;

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(0, limit) + "\n… truncated …";
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw || raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(`Invalid JSON tool arguments: ${raw.slice(0, 300)}`);
  }
}

function resolvePath(cwd: string, path: string): string {
  return resolve(cwd, path);
}

export async function runTool(
  name: string,
  rawArguments: string,
  config: Config,
  cwd: string,
): Promise<string> {
  const args = parseArguments(rawArguments);

  switch (name) {
    case "read_file": {
      const path = String(args.path ?? "");
      if (!path) throw new Error("read_file requires a path");
      const abs = resolvePath(cwd, path);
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
      return `path: ${abs}\nlines ${start + 1}-${end} of ${lines.length}\n${numbered.join("\n")}`;
    }

    case "write_file": {
      const path = String(args.path ?? "");
      if (!path) throw new Error("write_file requires a path");
      const content = String(args.content ?? "");
      const abs = resolvePath(cwd, path);
      mkdirSync(dirname(abs), { recursive: true });
      const bytes = await Bun.write(abs, content);
      return `Wrote ${formatNumber(bytes)} bytes to ${abs}`;
    }

    case "list_dir": {
      const path = String(args.path ?? ".");
      const abs = resolvePath(cwd, path);
      const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      const shown = entries.slice(0, 200).map((entry) => {
        if (entry.isDirectory()) return `d ${entry.name}/`;
        const size = statSync(join(abs, entry.name)).size;
        return `f ${entry.name} (${formatNumber(size)} bytes)`;
      });
      return `path: ${abs}\n${shown.join("\n")}${entries.length > 200 ? `\n… ${entries.length - 200} more entries …` : ""}`;
    }

    case "shell": {
      const command = String(args.command ?? "");
      if (!command) throw new Error("shell requires a command");
      const shell: ShellChoice = args.shell === "pwsh" ? "pwsh" : args.shell === "bash" ? "bash" : config.shell;
      const timeout = Number(args.timeout ?? 30_000);
      return runShell(command, shell, cwd, timeout);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
