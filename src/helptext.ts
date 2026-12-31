// Static, context-free text tables, moved out of main.ts verbatim:
// the slash-command vocabulary and CLI usage block. Data only: importing this
// module changes no behavior.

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

export const SLASH_COMMANDS = [
  "help",
  "quit",
  "exit",
  "clear",
  "jump",
  "config",
  "reload",
  "menu",
  "plugins",
  "url",
  "key",
  "shell",
  "maxctx",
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
  "queue",
  "sessions",
  "session",
  "resume",
  "new",
  "save",
  "guard",
  "system",
  "visionprompt",
  "status",
  "tools",
  "nick",
  "mode",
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
