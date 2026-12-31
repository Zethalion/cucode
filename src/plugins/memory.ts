// Built-in memory plugin. The database/store implementation remains in
// memory.ts and memoryscope.ts; this module owns memory contributions.

import type { Config } from "../config";
import { runMemoryCommand } from "../commands";
import { closeMemoryManager, openMemoryManager } from "../menu";
import { state } from "../sessions";
import {
  MEMORY_KINDS,
  activeMemories,
  addMemory,
  renderMemoryBlock,
  searchMemories,
} from "../memory";
import { truncate } from "../tools";
import type { AppState } from "../main";
import type { MenuField } from "../ui";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "memory",
  name: "Memory",
  version: "1.0.0",
  description: "Cross-session memory tools, prompt injection, commands, and manager UI.",
  builtIn: true,
  defaultEnabled: true,
} as const;

function memoryPrompt(state: AppState, config: Config): string {
  if (!config.memoryEnabled) return "";
  const all = activeMemories("");
  if (!state.memoryBlockIds) state.memoryBlockIds = all.map((row) => row.id);
  const armed = new Set(state.memoryBlockIds);
  return renderMemoryBlock(config.memoryMaxChars, all.filter((row) => armed.has(row.id)));
}

function memoryFields(config: Config): MenuField[] {
  return [
    {
      key: "memoryEnabled",
      label: "Memory inject",
      value: config.memoryEnabled ? "on" : "off",
      cycle: ["on", "off"],
      hint: "on: cross-session memories (facts, preferences, decisions) are injected into the system prompt so the agent remembers between runs.",
    },
    {
      key: "memoryScope",
      label: "Memory scope",
      value: config.memoryScope,
      cycle: ["local", "global"],
      hint: "local (the default): this folder keeps its own memory database at <folder>/.cucode/memory.db, so what cucode learns about one repository never arrives as a fact about another. global: one shared store for every folder. Chat personas pick their own scope when they are created; this row is the coding agent's.",
    },
    {
      key: "memoryMaxChars",
      label: "Memory chars",
      value: String(config.memoryMaxChars),
      numeric: { min: 0, max: 100_000, step: 100 },
      hint: "Character budget for the injected memory block. Oldest unpinned memories are dropped first when it overflows.",
    },
    {
      key: "memoryManage",
      label: "Records",
      value: "manage…",
      action: "memoryManager",
      hint: "Open the memory manager: browse, view, create, edit and delete the records that get injected into the prompt. Space or a click opens it; Esc returns here.",
    },
    {
      key: "showMemoryOps",
      label: "Memory ops",
      value: config.showMemoryOps ? "show" : "hide",
      cycle: ["show", "hide"],
      hint: "show: remember and recall tool calls, their boxes and results appear in the transcript like any other tool operation. hide (the default): memory operations stay internal and invisible.",
    },
  ];
}

function saveMemoryFields(fields: MenuField[], config: Config): string | undefined {
  if (!fields.some((field) => field.key === "memoryEnabled")) return undefined;
  const get = (key: MenuField["key"]): string => fields.find((field) => field.key === key)?.value ?? "";
  const enabled = get("memoryEnabled").trim().toLowerCase();
  if (enabled !== "on" && enabled !== "off") return "Memory inject must be 'on' or 'off'.";
  const scope = get("memoryScope").trim().toLowerCase();
  if (scope !== "local" && scope !== "global") return "Memory scope must be 'local' or 'global'.";
  const maxChars = Number(get("memoryMaxChars").trim());
  if (!Number.isInteger(maxChars) || maxChars < 0) return "Memory chars must be a non-negative integer.";
  const hasOps = fields.some((field) => field.key === "showMemoryOps");
  const ops = hasOps ? get("showMemoryOps").trim().toLowerCase() : config.showMemoryOps ? "show" : "hide";
  if (hasOps && ops !== "show" && ops !== "hide") return "Memory ops must be 'show' or 'hide'.";
  config.memoryEnabled = enabled === "on";
  config.memoryScope = scope === "global" ? "global" : "local";
  config.memoryMaxChars = maxChars;
  config.showMemoryOps = ops === "show";
  return undefined;
}

export function activate(ctx: PluginContext): void {
  ctx.onDispose(() => {
    if (state.memoryPopup) closeMemoryManager();
  });
  ctx.registerCommand({
    name: "memory",
    description: "cross-session memory",
    handler: (rest, state) => {
      runMemoryCommand(rest, state);
      return true;
    },
  });
  ctx.registerPromptSection({
    id: "memory",
    surfaces: ["code"],
    text: memoryPrompt,
  });
  ctx.registerTool({
    definition: {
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
            kind: { type: "string", enum: ["note", "preference", "decision", "fact", "reference"], description: "Memory kind. Default note." },
            title: { type: "string", description: "Short label for the memory. Optional." },
            tags: { type: "string", description: "Comma-separated tags, e.g. build,test. Optional." },
            pin: { type: "boolean", description: "Pin so it is always listed first. Default false." },
            summary: { type: "string", description: "The index line (120 chars). Derived from the first sentence when omitted." },
            topic: { type: "string", description: "Grouping key for the index. Defaults to the first tag." },
            replaces: { type: "integer", description: "Id of a record this one supersedes; it stops being injected, both stay on disk." },
            valid_until: { type: "string", description: "ISO date this fact stops being carried (engine versions, ports, served model ids)." },
          },
          required: ["content"],
        },
      },
    },
    surfaces: ["code"],
    purpose: "Save a durable cross-session memory.",
    execute: (args, context) => {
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
      const merged = saved.created !== saved.updated;
      return (
        `${merged ? "Merged into" : "Saved"} memory #${saved.id} [${saved.kind}]` +
        `${saved.pinned ? " pinned" : ""}${saved.replaces ? ` (replaces #${saved.replaces})` : ""}: ${saved.summary}`
      );
    },
  });
  ctx.registerTool({
    definition: {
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
            kind: { type: "string", enum: ["note", "preference", "decision", "fact", "reference", "all"], description: "Limit to one kind. Default all." },
            topic: { type: "string", description: "Limit to one topic, e.g. strata. Optional." },
            include_stale: { type: "boolean", description: "Include superseded, expired and set-aside records. Default false." },
            limit: { type: "integer", description: "Maximum matches to return. Default 10." },
          },
          required: ["query"],
        },
      },
    },
    surfaces: ["code"],
    purpose: "Search and read cross-session memories.",
    execute: (args, context) => {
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
      return truncate(
        matches
          .map((memory) =>
            `#${memory.id} [${memory.kind}]${memory.pinned ? " pinned" : ""}${memory.stale ? " stale" : ""}${memory.replaced_by ? ` replaced by #${memory.replaced_by}` : ""} ` +
            `${memory.title ? `${memory.title}: ` : ""}${memory.content}` +
            `${memory.tags ? ` (${memory.tags})` : ""}  topic ${memory.topic || "-"}  updated ${memory.updated}` +
            `${memory.valid_until ? `  valid until ${memory.valid_until}` : ""}  retrieved ${memory.hits}×`,
          )
          .join("\n"),
        Math.max(200, context.config.maxToolOutputChars),
      );
    },
  });
  ctx.registerConfigField({
    group: "Memory",
    before: "Tools",
    fields: (config) => memoryFields(config),
    save: (fields, config) => saveMemoryFields(fields, config),
  });
  ctx.registerMenuAction({
    id: "memoryManager",
    handler: () => {
      openMemoryManager();
      return true;
    },
  });
  ctx.registerOverlay({
    id: "memory-manager",
    open: () => openMemoryManager(),
    close: () => closeMemoryManager(),
  });
}
