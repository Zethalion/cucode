// Static, context-free text tables, moved out of main.ts verbatim:
// the slash-command vocabulary, the debug-channel hints, and the CLI
// usage block. Data only: importing this module changes no behavior.
import type { DebugChannel } from "./debug";

export const USAGE = [
  "cucode - terminal coding agent (Bun + native TypeScript)",
  "",
  "Usage: cucode [options] [prompt]",
  "",
  "Options:",
  "  -r, --resume [id|name|last]  resume a saved session (no id: pick one from a list)",
  "  -h, --help                   show this help and exit",
  "  -v, --version                print the version and exit",
  "  web [port] [--no-open]       serve the browser UI (default port 13370, opens a browser)",
  "  acp                          serve the Agent Client Protocol over stdio",
  "",
  "A bare prompt seeds the input box at launch; press Enter to send it.",
  "",
  "Inside cucode, type /help for the full command list.",
  "",
].join("\n");

/** What each debug channel captures; drives the per-channel toggle rows. */
export const DEBUG_CHANNEL_HINTS: Record<DebugChannel, string> = {
  api: "Provider protocol: every request and response with token usage, model mismatch and adopt events, argument sanitizing.",
  stream: "Stream health: time to first content, reasoning and tool-call tokens, repetition and thinking-cap watchdog trips, auto-retries.",
  tool: "Tool traffic: every tool call with its arguments, result sizes, cancellations.",
  compaction: "Context compaction: trigger points, summary request and result, skips, fallbacks, manual compact runs.",
  queue: "Message queue: prompts queued mid-turn, their injection into context, drops and recovery.",
  turn: "Turn lifecycle: turn starts, aborts, errors, partial answers kept or discarded after an interrupt.",
  config: "Config changes: settings written to disk, including debug toggles and model-profile applications.",
  memory: "Memory subsystem: remember and recall tool calls, edits to stored records.",
  session: "Session lifecycle: auto-titling and session-level notices.",
};

export const SLASH_COMMANDS = [
  "help",
  "quit",
  "exit",
  "clear",
  "undo",
  "jump",
  "config",
  "reload",
  "menu",
  "model",
  "models",
  "provider",
  "mcp",
  "url",
  "key",
  "shell",
  "maxctx",
  "stats",
  "reasoning",
  "think",
  "thinking",
  "shellmode",
  "maxsteps",
  "maxtoolcalls",
  "maxrepeat",
  "reserve",
  "toolchars",
  "outside",
  "retries",
  "compact",
  "compactcfg",
  "queue",
  "sessions",
  "session",
  "resume",
  "new",
  "save",
  "debug",
  "actions",
  "memory",
  "guard",
  "system",
  "visionprompt",
  "status",
  "tools",
  "skill",
  "nick",
  "mode",
  "profile",
  "code",
  "chat",
  "persona",
  "soul",
];

/** Chat mode intentionally exposes only the small, tool-free command set. */
export const CHAT_SLASH_COMMANDS = [
  "help",
  "quit",
  "exit",
  "clear",
  "nick",
  "persona",
  "soul",
  "memory",
  "system",
  "new",
  "resume",
  "sessions",
  "session",
  "save",
  "code",
  "chat",
  // Off by default in chat, but the person in front of a persona is allowed to
  // ask what it was thinking; /think in chat moves chat's own knob.
  "think",
] as const;

export function slashCommandsForMode(mode: "code" | "chat"): readonly string[] {
  return mode === "chat" ? CHAT_SLASH_COMMANDS : SLASH_COMMANDS;
}
