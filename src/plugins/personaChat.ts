// Built-in persona-chat plugin.
//
// This plugin owns the `chat` surface: the tool-free persona conversation,
// persona profiles and chooser, SOUL.md prompt editing, persona-scoped memory,
// chat compaction wording, status-row wording and transcript speaker name.
// Core cucode keeps only the generic surface machinery; disabling this plugin
// removes chat mode entirely.

import { config, saveConfig } from "../config";
import { activeStore, activeMemories, addMemory, renderMemoryBlock } from "../memory";
import { chatMemoryStore } from "../memoryscope";
import {
  ARCHETYPES,
  archetypeById,
  createPersona,
  ensureDefaultPersona,
  getPersona,
  listPersonas,
  normalizeArchetype,
  normalizePersonaMemoryScope,
  normalizePersonaName,
  personaMemoryScope,
  personaSystemPrompt,
  setPersonaMemoryScope,
  updatePersonaSoul,
  type PersonaMemoryScope,
  type PersonaPickItem,
} from "./personaProfiles";
import {
  applySystemPrompt,
  logAction,
  memorySavedThisSession,
  resetConversationForMode,
  restoreTabLayout,
  saveCurrentSession,
  state,
  switchInstanceMode,
  syncMemoryStore,
  tabIsEmpty,
  tabs,
} from "../sessions";
import { addEntry, bumpTranscript, drawNow } from "../render";
import { info } from "../main";
import { CHAT_SLASH_COMMANDS } from "../helptext";
import { displayWidth } from "../text";
import type { AppState } from "../main";
import type { MenuField } from "../ui";
import type { PluginContext, PluginHookEvent, PluginSurface } from "../plugins";

export const manifest = {
  id: "persona-chat",
  name: "Persona Chat",
  version: "1.0.0",
  description: "Tool-free persona conversations with SOUL.md profiles and persona-scoped memory.",
  builtIn: true,
  defaultEnabled: true,
} as const;

const CHAT_MEMORY_MIN_CHARS = 24;

function chatPromptShouldBeRemembered(text: string, attachmentCount = 0): boolean {
  const flat = text.replace(/\s+/g, " ").trim();
  if (attachmentCount > 0 && flat.length > 0) return true;
  if (flat.length < CHAT_MEMORY_MIN_CHARS) return false;
  return flat.split(/\s+/).filter(Boolean).length >= 4;
}

function chatMemoryContent(text: string, attachmentPaths: string[]): string {
  const base = text.replace(/\s+/g, " ").trim();
  if (!attachmentPaths.length) return base;
  const names = attachmentPaths.join(", ");
  return `${base}\n[attached files: ${names}]`.slice(0, 400);
}

function chatSystemPrompt(st: AppState, cfg = config): string {
  const profile = st.persona ? getPersona(st.persona) : ensureDefaultPersona();
  if (profile && st.persona !== profile.name) st.persona = profile.name;
  const scope = personaMemoryScope(profile?.name ?? "");
  let text = profile ? personaSystemPrompt(profile) : "";
  if (cfg.memoryEnabled) {
    const all = activeMemories(scope);
    if (!st.memoryBlockIds) st.memoryBlockIds = all.map((row) => row.id);
    const armed = new Set(st.memoryBlockIds);
    const block = renderMemoryBlock(
      cfg.memoryMaxChars,
      all.filter((row) => armed.has(row.id)),
      true,
    );
    if (block) text = `${text}\n\n${block}`;
  }
  return text;
}

function chatCompactionPrompts(st: AppState, cfg = config): { system: string; user: string } {
  const personaName = st.persona;
  const system =
    `You are compacting a persona chat conversation${personaName ? ` with ${personaName}` : ""} into continuity notes for the same persona. ` +
    "These notes replace the transcript: anything you omit is lost to the persona that continues.";
  const user =
    `${cfg.compactInstructions}\n\n` +
    "Write the continuity notes for the persona chat. Keep details that change what the persona says or remembers next: persona identity and tone, relationship context, user facts/preferences, open topics, unresolved questions, and continuity notes. Do not turn it into coding handoff notes. Cover, in this order, skipping sections that are empty:\n" +
    "1. Persona - identity, tone, boundaries.\n" +
    "2. Relationship - how the persona and user talk, nicknames, context.\n" +
    "3. User facts - preferences, decisions, personal details stated.\n" +
    "4. Open topics - what is unresolved or in flight.\n" +
    "5. Continuity - what the persona should remember next.\n" +
    "The transcript below may be clipped per message and may open with an elision marker: summarize what is there, and say plainly that older history was cut. No filler prose, no hedging.";
  return { system, user };
}

function chatTitleInstruction(): string {
  return (
    "You title persona chat sessions. The conversation above is this session. " +
    "Reply with ONLY a short title: 2-6 words, lowercase, no quotes, no trailing punctuation."
  );
}

function chatStatus(st: AppState): { thinking: string; shell: string; mode: string } {
  return {
    thinking: "",
    shell: "no tools",
    mode: `CHAT ${st.persona || "persona"}`,
  };
}

function chatTranscript(st: AppState, cfg = config): { assistantName: string; showReasoning: boolean } {
  const name = (st.persona ?? "").trim();
  return {
    assistantName: name || "cucode",
    showReasoning: cfg.chatShowReasoning,
  };
}

function chatMemoryPersona(st: AppState): string {
  return st.persona ? personaMemoryScope(st.persona) : "";
}

function chatMemoryScopeHint(sub: string): string {
  return `Chat mode keeps memory with the persona: /persona memory ${sub}.`;
}

function chatToolUnavailableMessage(name: string): string {
  return `Tool "${name}" is unavailable in chat mode; chat mode has no tools.`;
}

const CHAT_HELP = [
  "Chat mode commands:",
  "  /help              show this help",
  "  /quit, /exit       leave cucode",
  "  /clear             reset this persona conversation",
  "  /nick:<name>       talk as that persona, or create a new one",
  "  /nick:             open the persona chooser",
  "  /persona           open the persona chooser",
  "  /persona list      list personas with their archetype and folder",
  "  /persona new <name>  create one: an archetype, then its SOUL.md",
  "  /soul <text>       replace the active persona's SOUL.md prompt",
  "  /system <text>     same as /soul in chat mode",
  "  /think show|hide   show the persona's thinking (hidden by default)",
  "  /memory [command]  persona-scoped internal memory",
  "  /new, /resume      open or resume a session tab",
  "  /code              return to the full coding agent",
  "  /chat              enter tool-free chat mode",
  "  /plugins [list|enable|disable|reload]  manage loaded plugins",
  "",
  "Chat mode has no tools, and a persona answers as itself: its name on",
  "the channel, its thinking kept to itself. Tab completes /nick:<name>.",
].join("\n");

// ------------------------------------------------------------ persona chooser

function personaPickItems(): PersonaPickItem[] {
  const saved: PersonaPickItem[] = listPersonas().map((profile) => ({
    name: profile.name,
    archetype: profile.archetype,
    current: profile.name === state.persona,
  }));
  return [...saved, { name: saved.length ? "New persona" : "First persona", archetype: "", isNew: true, current: false }];
}

export function openPersonaPick(fromStart: boolean): void {
  const items = personaPickItems();
  state.personaPick = { index: Math.max(0, items.findIndex((item) => item.current)), fromStart, items };
  state.input = "";
  state.cursor = 0;
  state.slashCycle = null;
  drawNow();
}

export function movePersonaPick(step: number): void {
  const pick = state.personaPick;
  if (!pick || pick.items.length === 0) return;
  const n = pick.items.length;
  pick.index = (pick.index + step + n) % n;
  drawNow();
}

export function acceptPersonaPick(index?: number): void {
  const pick = state.personaPick;
  if (!pick) return;
  const at = Math.min(Math.max(0, index ?? pick.index), pick.items.length - 1);
  const item = pick.items[at];
  state.personaPick = null;
  if (!item) return;
  if (item.isNew) {
    startPersonaWizard("");
    return;
  }
  activatePersona(state, item.name);
}

export function cancelPersonaPick(): void {
  const pick = state.personaPick;
  if (!pick) return;
  state.personaPick = null;
  state.startScreen = pick.fromStart;
  state.startScreenResume = pick.fromStart && state.startScreenResume;
  drawNow();
}

/** Enter chat mode and ask who answers; mirrors the startup chooser path. */
function enterChatSurface(fromStart: boolean): void {
  if (state.cucodeMode !== "chat") switchInstanceMode("chat");
  else {
    state.startScreen = false;
    state.startScreenResume = false;
    if (tabs.length === 1 && tabIsEmpty(tabs[0])) restoreTabLayout("chat", false);
  }
  if (!state.personaPick) openPersonaPick(fromStart);
  drawNow();
}

/** Activate a persona in a fresh chat conversation. */
function activatePersona(st: AppState = state, name: string): boolean {
  const profile = getPersona(name);
  if (!profile) {
    info(`No persona named "${name}". Use /nick:${name} to create it.`);
    return false;
  }
  if (st.cucodeMode !== "chat") {
    // The persona belongs to a chat instance, so the whole instance moves there
    // first; the swap may land on a different tab than the one handed in.
    switchInstanceMode("chat");
    st = state;
  }
  st.startScreen = false;
  st.startScreenResume = false;
  st.personaPick = null;
  if (st.persona === profile.name) {
    info(`Persona "${profile.name}" is already active.`);
    drawNow();
    return true;
  }
  if (!tabIsEmpty(st)) saveCurrentSession(st);
  st.persona = profile.name;
  syncMemoryStore(st);
  resetConversationForMode(st);
  applySystemPrompt(st, true);
  saveCurrentSession(st);
  logAction("persona_switch", { persona: profile.name, archetype: profile.archetype });
  info(`Persona "${profile.name}" active (${profile.archetype}).`);
  drawNow();
  return true;
}

/** Edit the active persona's SOUL.md from /soul or /system in chat mode. */
function editChatPrompt(st: AppState, text: string, command: string): boolean {
  if (st.cucodeMode !== "chat") {
    if (command === "soul") info("Usage: /soul <text>  (chat mode only)");
    return false;
  }
  const profile = st.persona ? getPersona(st.persona) : null;
  if (!profile) {
    info("No active persona. Use /nick:<name> first.");
    return true;
  }
  if (!text) {
    info(`SOUL.md for ${profile.name}: ${profile.path}\n${profile.soul || "(empty)"}`);
    return true;
  }
  updatePersonaSoul(profile.name, text);
  st.memoryBlockIds = null;
  applySystemPrompt(st, true);
  saveCurrentSession(st);
  info(`SOUL.md updated for persona "${profile.name}".`);
  return true;
}

/** Start the guided creation flow for a name that has no profile yet. */
export function startPersonaWizard(nameValue: string): void {
  const fromStart = state.startScreen || state.personaPick?.fromStart === true;
  state.personaPick = null;
  const name = normalizePersonaName(nameValue);
  if (!name) {
    if (state.cucodeMode !== "chat") switchInstanceMode("chat");
    state.startScreen = fromStart;
    state.startScreenResume = false;
    state.personaWizard = { name: "", step: "name", archetype: "sage", soul: "" };
    state.input = "";
    state.cursor = 0;
    state.slashCycle = null;
    info("New persona: type a name, then Enter. /cancel goes back.");
    drawNow();
    return;
  }
  const existing = getPersona(name);
  if (existing) {
    activatePersona(state, existing.name);
    return;
  }
  if (state.cucodeMode !== "chat") switchInstanceMode("chat");
  state.startScreen = fromStart;
  state.startScreenResume = false;
  state.personaWizard = { name, step: "archetype", archetype: "sage", soul: "", memory: "local" };
  state.input = "";
  state.cursor = 0;
  state.slashCycle = null;
  info(`Creating persona "${name}". Enter an archetype: ${ARCHETYPES.map((a) => a.name).join(", ")}.`);
  drawNow();
}

/** Handle one answer in the new-persona wizard. */
export function handlePersonaWizardSubmit(line: string): void {
  const wizard = state.personaWizard;
  if (!wizard) return;
  const value = line.trim();
  if (value.toLowerCase() === "/cancel" || value.toLowerCase() === "cancel") {
    state.personaWizard = null;
    state.input = "";
    state.cursor = 0;
    info(`Persona creation cancelled for "${wizard.name || "the new name"}".`);
    if (state.startScreen) openPersonaPick(true);
    else drawNow();
    return;
  }
  if (wizard.step === "name") {
    const picked = normalizePersonaName(value);
    if (!picked) {
      state.input = line;
      state.cursor = line.length;
      info("A persona needs a name. Type one, or /cancel goes back.");
      drawNow();
      return;
    }
    const existing = getPersona(picked);
    if (existing) {
      state.personaWizard = null;
      state.input = "";
      state.cursor = 0;
      activatePersona(state, existing.name);
      return;
    }
    wizard.name = picked;
    wizard.step = "archetype";
    state.input = "";
    state.cursor = 0;
    info(`Persona "${picked}". Enter an archetype: ${ARCHETYPES.map((a) => a.name).join(", ")}.`);
    drawNow();
    return;
  }
  if (wizard.step === "archetype") {
    const archetype = normalizeArchetype(value) ?? (value ? null : wizard.archetype);
    if (!archetype) {
      state.input = line;
      state.cursor = line.length;
      info(`Unknown archetype "${value}". Choose: ${ARCHETYPES.map((a) => a.name).join(", ")}.`);
      drawNow();
      return;
    }
    wizard.archetype = archetype;
    wizard.step = "soul";
    wizard.soul = archetypeById(archetype).soul;
    state.input = wizard.soul;
    state.cursor = state.input.length;
    info(`Archetype: ${archetypeById(archetype).name}. Edit SOUL.md text below, then Enter to create "${wizard.name}".`);
    drawNow();
    return;
  }
  if (wizard.step === "soul") {
    wizard.soul = line;
    wizard.step = "memory";
    wizard.memory = wizard.memory ?? "local";
    state.input = "";
    state.cursor = 0;
    info(
      `Memory for "${wizard.name}": type local (a private database in this folder, named after the persona) ` +
        "or global (the shared store), then Enter. Enter alone chooses local.",
    );
    drawNow();
    return;
  }
  const answer = value.toLowerCase();
  const scope: PersonaMemoryScope | null =
    answer === "global" || answer === "g" || answer === "2"
      ? "global"
      : answer === "local" || answer === "l" || answer === "1" || answer === ""
        ? wizard.memory ?? "local"
        : null;
  if (!scope) {
    state.input = line;
    state.cursor = line.length;
    info('Memory: type "local" or "global".');
    drawNow();
    return;
  }
  try {
    const created = createPersona(wizard.name, wizard.archetype, wizard.soul, scope);
    state.personaWizard = null;
    state.input = "";
    state.cursor = 0;
    activatePersona(state, created.name);
    info(
      `Created persona "${created.name}" with SOUL.md at ${created.path}. Memory: ${
        scope === "local" ? `this folder (${activeStore().dbPath})` : "the global store"
      }.`,
    );
  } catch (error) {
    state.input = line;
    state.cursor = line.length;
    info(`persona: ${(error as Error).message}`);
  }
  drawNow();
}

/** `/nick:<name>` selects a profile, or opens the wizard for a new one. */
export function handlePersonaNick(nameValue: string): void {
  const name = normalizePersonaName(nameValue);
  if (!name) {
    openPersonaPick(false);
    return;
  }
  const existing = getPersona(name);
  if (existing) activatePersona(state, existing.name);
  else startPersonaWizard(name);
}

// ------------------------------------------------------------- slash commands

function handlePersonaCommand(rest: string): boolean {
  if (!rest) {
    openPersonaPick(false);
    return true;
  }
  if (rest.toLowerCase() === "list") {
    const profiles = listPersonas();
    info(
      profiles.length
        ? [
            `Personas (${state.persona ? `active: ${state.persona}` : "none active"}):`,
            ...profiles.map((profile) =>
              `  ${profile.name === state.persona ? "▸" : " "} ${profile.name} [${profile.archetype}] — ${profile.path}`,
            ),
            "Use /nick:<name> or /persona new <name>.",
          ].join("\n")
        : "No personas yet. Use /nick:<name> to create one.",
    );
    return true;
  }
  const memorySwitch = /^memory\s+(local|global)$/i.exec(rest);
  if (memorySwitch) {
    if (!state.persona) {
      info("No active persona. Choose one first, then /persona memory local|global.");
      return true;
    }
    const updated = setPersonaMemoryScope(state.persona, normalizePersonaMemoryScope(memorySwitch[1]));
    syncMemoryStore(state);
    state.memoryBlockIds = null;
    applySystemPrompt(state, true);
    saveCurrentSession(state);
    info(
      updated.memoryScope === "local"
        ? `Persona "${updated.name}" now keeps its own memory in this folder: ${activeStore().dbPath}`
        : `Persona "${updated.name}" now shares the global memory: ${activeStore().dbPath}`,
    );
    drawNow();
    return true;
  }
  if (rest.toLowerCase().startsWith("new ")) {
    startPersonaWizard(rest.slice(4).trim());
    return true;
  }
  activatePersona(state, rest);
  return true;
}

function handleNickCommand(rest: string): boolean {
  if (rest.startsWith(":")) {
    handlePersonaNick(rest.slice(1).trim());
    return true;
  }
  if (state.cucodeMode === "chat") {
    info(`Active persona: ${state.persona ?? "(none)"}. Use /nick:<name> to select or create a persona.`);
    return true;
  }
  if (!rest) {
    info(`Current user label: ${config.userNick || "user"}`);
    return true;
  }
  if (rest.toLowerCase() === "reset") {
    config.userNick = "";
    saveConfig(config);
    info('User label reset to "user".');
    bumpTranscript();
    drawNow();
    return true;
  }
  const nick = rest.replace(/\s+/g, " ").trim();
  if (!nick) {
    info("Usage: /nick <name> | /nick reset");
    return true;
  }
  config.userNick = nick;
  saveConfig(config);
  const clipped = displayWidth(nick) > 8 ? " (shown clipped to 8 cells)" : "";
  info(`User label set to "${nick}".${clipped}`);
  bumpTranscript();
  drawNow();
  return true;
}

function handleThinkCommand(rest: string): boolean {
  const chat = state.cucodeMode === "chat";
  const visible = chat ? config.chatShowReasoning : config.showReasoning;
  if (!rest) {
    info(`Reasoning display (${chat ? "chat" : "code"}): ${visible ? "show" : "hide"}`);
    return true;
  }
  if (rest === "show" || rest === "hide") {
    if (chat) config.chatShowReasoning = rest === "show";
    else config.showReasoning = rest === "show";
    saveConfig(config);
    info(`Reasoning is now ${rest} in the ${chat ? "chat" : "code"} transcript.`);
    drawNow();
    return true;
  }
  info("Usage: /think show | hide");
  return true;
}

function handleSystemCommand(rest: string): boolean {
  if (state.cucodeMode === "chat") {
    editChatPrompt(state, rest, "system");
    return true;
  }
  if (!rest) {
    info(`Current system prompt: ${config.systemPrompt}`);
    return true;
  }
  config.systemPrompt = rest;
  applySystemPrompt(state, true);
  saveConfig(config);
  info("System prompt updated.");
  return true;
}

function handleSoulCommand(rest: string): boolean {
  if (state.cucodeMode !== "chat") {
    info("Usage: /soul <text>  (chat mode only)");
    return true;
  }
  editChatPrompt(state, rest, "soul");
  return true;
}

function handleChatCommand(): boolean {
  enterChatSurface(true);
  return true;
}

// ------------------------------------------------------------------- hooks

function rememberChatPrompt(event: PluginHookEvent): void {
  const st = event.state;
  if (!st || st.cucodeMode !== "chat" || !st.persona) return;
  if (config.chatMemoryPolicy === "off") return;
  const text = String(event.text ?? "");
  const attachmentPaths = Array.isArray(event.attachmentPaths)
    ? event.attachmentPaths.map((path) => String(path))
    : [];
  if (!chatPromptShouldBeRemembered(text, attachmentPaths.length)) return;
  const scope = personaMemoryScope(st.persona);
  try {
    const saved = addMemory({
      content: chatMemoryContent(text, attachmentPaths),
      kind: "note",
      title: "chat",
      source: scope,
      persona: scope,
    });
    memorySavedThisSession(st, saved, false);
  } catch {
    // A memory write must never prevent the conversation from continuing.
  }
}

function rememberChatReply(event: PluginHookEvent): void {
  const st = event.state;
  if (!st || st.cucodeMode !== "chat" || !st.persona) return;
  if (config.chatMemoryPolicy !== "both") return;
  const content = String(event.content ?? "");
  if (!chatPromptShouldBeRemembered(content)) return;
  const scope = personaMemoryScope(st.persona);
  try {
    const saved = addMemory({
      content: chatMemoryContent(content, []),
      kind: "note",
      title: "chat-reply",
      source: scope,
      persona: scope,
    });
    memorySavedThisSession(st, saved, false);
  } catch {
    // A memory write must never prevent the conversation from continuing.
  }
}

// ---------------------------------------------------------------- activation

const chatSurface: PluginSurface = {
  id: "chat",
  label: "Chat mode",
  description: "tool-free persona conversation",
  startScreen: { label: "Chat mode", description: "tool-free persona conversation" },
  commands: CHAT_SLASH_COMMANDS,
  helpText: CHAT_HELP,
  tools: () => [],
  toolPolicy: "none",
  toolSwitches: false,
  agentModes: false,
  chatMode: true,
  systemPrompt: chatSystemPrompt,
  memoryStore: (persona, cwd) => chatMemoryStore(persona, cwd),
  memoryPersona: chatMemoryPersona,
  memoryScopeSwitch: false,
  memoryScopeHint: chatMemoryScopeHint,
  reasoningKnob: "chatShowReasoning",
  reasoningLabel: "chat",
  reasoningVisible: (_state, cfg) => cfg.chatShowReasoning,
  titleInstruction: chatTitleInstruction,
  compaction: chatCompactionPrompts,
  status: chatStatus,
  modeColor: "\x1b[35;1m",
  statusClick: "persona",
  transcript: chatTranscript,
  onEnter: (st) => {
    const existing = st.persona ? getPersona(st.persona) : null;
    st.persona = (existing ?? ensureDefaultPersona()).name;
  },
  enterMessage: (st) =>
    `Chat mode active as ${st.persona}. No tools; use /nick:<name> to change persona.`,
  onChoose: () => openPersonaPick(true),
  activatePersona,
  editPrompt: (st, text, command) => editChatPrompt(st, text, command),
  restorePersona: (record) => record.persona ?? null,
  carryPersona: true,
  toolUnavailableMessage: chatToolUnavailableMessage,
};

export function activate(ctx: PluginContext): void {
  ctx.registerConfigSchemas([
    { key: "chatMemoryPolicy", kind: "enum", default: "prompts", choices: ["prompts", "both", "off"], env: "CUCODE_CHAT_MEMORY_POLICY" },
    { key: "chatShowReasoning", kind: "boolean", default: false, env: "CUCODE_CHAT_SHOW_REASONING" },
  ]);
  ctx.registerSurface(chatSurface);

  ctx.registerCommand({
    name: "chat",
    description: "enter tool-free chat mode",
    handler: () => handleChatCommand(),
  });
  ctx.registerCommand({
    name: "persona",
    description: "choose, list, create, or switch a persona",
    handler: (rest) => handlePersonaCommand(rest),
  });
  ctx.registerCommand({
    name: "nick",
    description: "chat: select/create a persona; code: set the user label",
    handler: (rest) => handleNickCommand(rest),
  });
  ctx.registerCommand({
    name: "soul",
    description: "replace the active persona's SOUL.md prompt",
    handler: (rest) => handleSoulCommand(rest),
  });
  ctx.registerCommand({
    name: "system",
    description: "chat: edit SOUL.md; code: edit the coding system prompt",
    handler: (rest) => handleSystemCommand(rest),
  });
  ctx.registerCommand({
    name: "think",
    description: "chat: show/hide persona thinking; code: show/hide agent thinking",
    handler: (rest) => handleThinkCommand(rest),
  });

  ctx.registerHook("promptSubmit", rememberChatPrompt);
  ctx.registerHook("assistantReply", rememberChatReply);

  const memoryField: MenuField = {
    key: "chatMemoryPolicy",
    label: "Chat memory",
    value: config.chatMemoryPolicy,
    cycle: ["prompts", "both", "off"],
    hint: "What chat mode auto-saves into the persona's namespace: prompts saves substantive user prompts only; both also saves substantive assistant replies; off saves neither.",
  };
  ctx.registerConfigField({ group: "Memory", before: "Tools", field: memoryField });

  const thinkingField: MenuField = {
    key: "chatShowReasoning",
    label: "Show thinking in chat",
    value: config.chatShowReasoning ? "show" : "hide",
    cycle: ["show", "hide"],
    hint: "Chat mode's own knob, and it starts hidden: a persona answers as a person, so a thinking block above the reply hands the AI mask straight back. The row above only ever moves the coding agent's transcript.",
  };
  ctx.registerConfigField({ group: "Context", field: thinkingField });
}


