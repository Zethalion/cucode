// The slash-command surface: every /command handler the composer can
// type, from /help and /model to /reload and /sessions. Carved from
// main.ts in the main-split refactor, verbatim; setConfig is the single
// seam (the /reload handler writes main's live config binding).

import { compactNow, compactionTriggerTokens } from "./compact";
import { parseNonNegativeInt, parsePositiveInt, recoverQueuedMessage } from "./dispatch";
import { applySystemPrompt, ensureModeNote, logAction, memoryChanged, memorySavedThisSession, restoreCompactSnapshot, saveCurrentSession, startNewSession, state, switchInstanceMode, switchMode, switchPersona, syncMemoryStore, systemPromptText } from "./sessions";
import { CHAT_SLASH_COMMANDS } from "./helptext";
import { ARCHETYPES, archetypeById, createPersona, getPersona, listPersonas, normalizeArchetype, normalizePersonaMemoryScope, normalizePersonaName, personaMemoryScope, setPersonaMemoryScope, updatePersonaSoul, type PersonaMemoryScope } from "./personas";
import { estimateContextTokens } from "./api";
import { existsSync } from "node:fs";
import { CONFIG_FILE, configFileProblem, loadConfig, mcpToolEnabled, projectConfigFile, saveConfig, settingsFileFor, toolEnabled } from "./config";
import { BUILTIN_TOOL_NAMES, TOOL_DEFINITIONS } from "./tools";
import { ACTION_LOG_FILE, DEBUG_CHANNELS, DEBUG_FILE, DebugChannel, actionLines, clearActionLog, clearDebugLog, debugCall, debugLines } from "./debug";
import { McpServerConfig, mcpToolName } from "./mcp";
import { MEMORY_DB_PATH, MEMORY_KINDS, MEMORY_MD_PATH, activeMemories, activeStore, addMemory, countMemories, deleteMemory, getMemory, inactiveMemories, listMemories, memoryEvents, memoryIndexReport, memoryPaths, memorySchemaVersion, memoryStats, noteMemory, parseMemoryArgs, renderMemoryBlock, searchMemories, setMemorySource, setPinned, setStale, syncMemoryMd, updateMemory } from "./memory";
import { allToolDefinitions, closeMcpOne, connectMcpOne, mcpConns, mcpStatusLine, openMemoryManager, openMenu } from "./menu";
import { applyProfile, listProfiles, profileById, profileForModel, profileProblems, reloadProfiles } from "./modelProfiles";
import { chooseCucodeMode, openJumpPopup, openModelPopup, openPersonaPick, openUndoPopup, performUndo, refreshModelPopup, resumeSession, setFileIndex } from "./pickers";
import { listProviderModels } from "./provider";
import {
  PROVIDER_PROFILE_KINDS,
  clearProviderSelection,
  providerId,
  providerProfileKindLabel,
  reconcileProviderSelection,
  selectProviderProfile,
  type ProviderProfile,
  type ProviderProfileKind,
} from "./providerProfiles";
import { bumpTranscript, addEntry, drawNow, rows } from "./render";
import { discoverSkills, loadSkill } from "./skills";
import { clearSessionEntries, readAllSessions, sessionFilePath, sessionLogLines, sessionLogPath, sessionsForMode } from "./session";
import { startDeferredStartupDetection, thinkingAllowedValues, thinkingCapabilities } from "./telemetry";
import { displayWidth, setAmbiguousWide, stripControls } from "./text";
import { undoHistory } from "./undo";
import { applyMouseCapture, config, info, quit, setConfig, startModelDetection } from "./main";


const PROVIDER_USAGE =
  "Usage: /provider [list] · /provider use <profile> [server] [model] · " +
  "/provider add <id> <local|custom|other> [url] [model] · /provider remove <profile>\n" +
  "/provider server add <profile> <server> <url> [apiKey|-] [model,model] · " +
  "/provider server remove <profile> <server>\n" +
  "/provider model add <profile> <server> <model> · /provider model remove <profile> <server> <model>";

/** Persist profile edits and keep the active connection pointed at a real entry. */
function persistProviderProfiles(): void {
  reconcileProviderSelection(config);
  if (config.activeProviderProfile) {
    const profile = config.providerProfiles.find((candidate) => candidate.id === config.activeProviderProfile);
    const server = profile?.servers.find((candidate) => candidate.id === config.activeProviderServer)
      ?? profile?.servers[0];
    const model = server?.models.includes(config.model) ? config.model : undefined;
    const error = selectProviderProfile(
      config,
      config.activeProviderProfile,
      server?.id,
      model,
    );
    if (error) clearProviderSelection(config);
  }
  saveConfig(config);
}

/** Load a skill into the active conversation for the next model turn. */
function runSkillCommand(name: string): void {
  if (!name) {
    info("Usage: /skill:<name>  load a skill; Tab after the colon completes names.");
    return;
  }
  if (!config.skillsEnabled) {
    info("Skills are switched off (config menu, Skills tab: Skills index off); no skill was loaded.");
    return;
  }

  const cwd = process.cwd();
  const skill = discoverSkills(config, cwd).find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
  if (!skill || skill.state === "disabled") {
    info(loadSkill(name, config, cwd));
    return;
  }

  let loaded: string;
  try {
    loaded = loadSkill(name, config, cwd);
  } catch (error) {
    info(`Could not load skill "${name}": ${(error as Error).message}`);
    return;
  }

  // A slash command is a user action, so the loaded instructions ride as a
  // user message rather than a synthetic tool call. The next prompt therefore
  // carries the full skill body, just as a skill tool result would.
  const text = `[skill "${skill.name}" loaded by /skill:]\n${loaded}`;
  addEntry(
    {
      kind: "tool",
      text,
      fileRead: true,
      toolName: "skill",
      filePath: skill.path,
      collapsed: true,
    },
    state,
  );
  state.messages.push({ role: "user", content: text });
  state.tokensUsed = estimateContextTokens(state.messages);
  logAction("skill_loaded", { name: skill.name, path: skill.path });
  saveCurrentSession();
  info(`Loaded skill "${skill.name}". Send a prompt to use it.`);
  drawNow();
}

function currentMemoryPersona(): string {
  return state.cucodeMode === "chat" && state.persona ? personaMemoryScope(state.persona) : "";
}

/** Start the guided creation flow for a name that has no profile yet. */
export function startPersonaWizard(nameValue: string): void {
  // The wizard is a stage of the start window when it was opened from there:
  // the band stays put, so the step never feels like a different application;
  // the wordmark belongs to the program start's first screen alone.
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
    switchPersona(state, existing.name);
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
    // Cancelled from the start window: the chooser is still the right place to
    // be, so hand the keys back to it rather than to a blank transcript.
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
      switchPersona(state, existing.name);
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
    // The prompt is answered; the memory question comes next, so a persona is
    // created knowing both who it is and which brain it will keep.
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
  // Final step: which store this persona speaks with.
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
    switchPersona(state, created.name);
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
    // A bare `/nick:` is a question, not a request for a text dump: open the
    // chooser and let the person answer with a name, a click or a keystroke.
    openPersonaPick(false);
    return;
  }
  const existing = getPersona(name);
  if (existing) switchPersona(state, existing.name);
  else startPersonaWizard(name);
}

export function handleSlash(line: string): void {
  const body = line.slice(1);
  const nickMatch = /^nick:([\s\S]*)$/i.exec(body);
  if (nickMatch) {
    handlePersonaNick(nickMatch[1].trim());
    return;
  }
  const skillMatch = /^skill(?::|\s|$)([\s\S]*)$/i.exec(body);
  if (skillMatch && state.cucodeMode === "code") {
    runSkillCommand(skillMatch[1].trim());
    return;
  }
  const command = body.split(/\s+/)[0] ?? "";
  const rest = body.slice(command.length).trim();
  if (
    state.cucodeMode === "chat" &&
    !(CHAT_SLASH_COMMANDS as readonly string[]).includes(command.toLowerCase())
  ) {
    info(`Command "/${command}" is not available in chat mode. Use /help for the chat command subset.`);
    return;
  }

  switch (command) {
    case "help":
      if (state.cucodeMode === "chat") {
        info(
          [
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
            "",
            "Chat mode has no tools, and a persona answers as itself: its name on",
            "the channel, its thinking kept to itself. Tab completes /nick:<name>.",
          ].join("\n"),
        );
        return;
      }
      info(
        [
          "Commands:",
          "  /help              show this help",
          "  /quit, /exit       leave cucode",
          "  /clear             reset the conversation",
          "  /config            open the config menu (same as ESC)",
          "  /reload            reload config and settings from disk/environment",
          "  /model [name]      pick a saved provider/model, or set a model directly",
          "  /profile [args]    list the model-family profile files, apply one by id ('none'/'auto'/'reload')",
          "  /provider [args]   manage saved provider profiles, servers and models",
          "  /models            list the models the provider exposes",
          "  /mcp [add|remove|on|off|reconnect]  manage MCP tool-server connections",
          "  /url <url>         set the provider base URL",
          "  /key <key|clear>   set or clear the API key",
          "  /shell <bash|pwsh> set the tool shell",
          "  /maxctx <n>        set the maximum context size",
          "  /stats             session stats popup (speed, cache hits)",
          "  /reasoning include|exclude  include or exclude reasoning in context",
          "  /think show|hide    show or hide reasoning in the transcript",
          "  /thinking [level]  show or set provider thinking level (auto, none, detected levels)",
          "  /nick <name|reset>  label for your messages in the chat",
          "  /shellmode auto|confirm  shell confirmation mode",
          "  /mode [plan|build]  plan: read-only (no write_file/edit_file/shell); build: read-write (default)",
          "  /maxsteps <n|unlimited>  max assistant steps per turn (unlimited = no cap)",
          "  /maxtoolcalls <n|unlimited>  max tool calls per turn (unlimited = no cap)",
          "  /maxrepeat <n>     max repeated identical tool calls before a nudge",
          "  /reserve <n>       context reserve tokens",
          "  /toolchars <n>     max tool output characters",
          "  /outside [status|strict|allow|forget]",
          "                    writes outside the workspace ask; show or change that",
          "  /retries <n>       provider retry count",
          "  /compact           compact the conversation now",
          "  /compact restore   put back the history the last compaction cut",
          "  /compactcfg [show|trigger <percent>|keep <tokens>|instr <text>]",
          "                    show or set compaction settings directly",
          "  /undo [n]        no n: pick a point to rewind to (f forks there); n: roll back n turns",
          "  /jump            pick a user message and jump to it in the transcript",
          "  /queue [recover|clear]  show, recover, or clear queued messages",
          "  /sessions           list saved sessions",
          "  /resume [id|name|last]  resume a session in a tab; no arg opens a picker, or launch: cucode --resume [id] / -r",
          "  /new [name]         open a new session tab (others stay open)",
          "  /save               save the current session",
          "  /session [show|name <name>|log [n]]  inspect, rename, or log current session",
          "  /actions [show|path|clear]  show, locate, or clear the action log",
          "  /memory [list|show|add|note|set|pin|unpin|del|search|stats|path|export|on|off|limit]",
          "                    cross-session memory (sqlite + generated MEMORY.md)",
          "  /debug [show|on|off|channels <list>|channel <name> on|off|clear]  debug channel logging",
          "  /guard             show guard settings",
          "  /system <text>     set the system prompt",
          "  /status            show current settings",
          "  /tools             list tools",
          "  /skill:<name>      load a skill into this conversation (Tab completes names)",
          "",
          "Use @path (or @\"path with spaces\") to attach a file to the prompt.",
          "@ opens a file-match popup; Up/Down choose, Enter inserts+sends, Tab inserts, Esc closes.",
          "Tab completes the current / command; repeated Tabs cycle matches; after /skill: it cycles skill names.",
          "Tabs: the header lists open sessions and shell subtasks (labelled by task); click a session tab to switch, click a subtask tab to read its output pane (Esc or a session tab closes it), click × to close (kills a running subtask).",
          "Backspace deletes left of the cursor; Delete deletes right of the cursor.",
          "Keys: ESC config · ESC ESC interrupt stream · Enter send/queue · Shift+Enter newline · ←/→ cursor · Ctrl+←/→ words · ↑/↓ history · PgUp/PgDn scroll · Home/End top/bottom · mouse wheel scroll · LMB drag selects, RMB copies (click or drag) · Ctrl-R recover queued · Ctrl-C interrupt/quit · Ctrl-D quit · next-steps popup: click / ↑↓ / Enter / Esc",
        ].join("\n"),
      );
      return;

    case "quit":
    case "exit":
      quit(0);
      return;

    case "clear":
      // A fresh conversation in the same tab: re-arm the memory snapshot so
      // the block reflects the store as of now, and forget the old chat's
      // end-of-session notices.
      state.memoryBlockIds = null;
      state.sessionMemoryIds = [];
      state.messages = [{ role: "system", content: systemPromptText(state) }];
      ensureModeNote(state);
      state.entries = [];
      state.pagedBase = 0;
      clearSessionEntries(state.session.id);
      bumpTranscript();
      state.tokensUsed = estimateContextTokens(state.messages);
      state.speed = null;
      state.speedLive = null;
      state.speedSession = null;
      state.genTokensTotal = 0;
      state.inferMsTotal = 0;
      state.scrollOffset = 0;
      state.queue = [];
      state.pendingShell = [];
      saveCurrentSession();
      logAction("session_clear", {
        id: state.session.id,
        name: state.session.name,
      });
      info("Conversation cleared.");
      return;

    case "undo": {
      // Roll the conversation back n prompt turns (default 1): transcript and
      // wire history rewind, the prompt lands back in the input box ready to
      // edit and resend, and the .entries log is trimmed to match so
      // scrollback cannot resurrect undone turns.
      if (state.compacting) {
        info("Cannot undo mid-compaction; wait for it to finish.");
        return;
      }
      if (state.streaming) {
        info("Cannot undo while the model is answering; press Esc first.");
        return;
      }
      const wanted = rest.trim() === "" ? 1 : parsePositiveInt(rest.trim()) ?? 0;
      if (rest.trim() !== "" && wanted < 1) {
        info("Usage: /undo [n], n a positive integer (default 1).");
        return;
      }
      const history = undoHistory(state.entries, state.messages);
      if (history.length === 0) {
        info("Nothing to undo: this conversation has no prompt turns.");
        return;
      }
      // A bare /undo opens the history picker: pick the point to cut at,
      // Enter rewinds this chat, f forks a branch there instead.
      if (rest.trim() === "") {
        openUndoPopup();
        return;
      }
      if (wanted > history.length) {
        info(`Cannot undo ${wanted} turns: this conversation has ${history.length}.`);
        return;
      }
      // pagedBase is untouched: the log and the window lost the same tail.
      performUndo(history[history.length - wanted], wanted);
      return;
    }

    case "jump":
      if (rest) {
        info("Usage: /jump");
        return;
      }
      openJumpPopup();
      return;

    case "config":
    case "menu":
      openMenu();
      return;

    case "reload": {
      const broken = configFileProblem();
      if (broken) {
        // Same words as the startup halt, in chat form: the session
        // keeps running with its current settings; the file is what
        // needs the repair.
        info(broken.report);
        return;
      }
      setConfig(loadConfig());
      setAmbiguousWide(config.ambiguousWide);
      applyMouseCapture();
      applySystemPrompt(state, true);
      void startDeferredStartupDetection(true);
      state.tokensUsed = estimateContextTokens(state.messages);
      state.menu = null;
      state.filePopup = null;
      state.modelPopup = null;
      state.jumpPopup = null;
      state.confirm = null;
      if (!state.streaming) state.speed = null;
      setFileIndex(null);
      saveCurrentSession();
      logAction("config_reload", { configFile: CONFIG_FILE, source: "reload-command" });
      info("Reloaded config and settings from disk/environment. Session kept alive.");
      return;
    }

    case "model":
      if (!rest) {
        // No argument: choose any saved provider/server/model. Keep the old
        // provider probe, then refresh the picker if it adopts a served id.
        info(`Current model: ${config.model}`);
        openModelPopup();
        void startModelDetection(true).then((name) => {
          if (!name) {
            info("Provider did not report a model; keeping the current one.");
            return;
          }
          if (state.modelPopup) refreshModelPopup();
        });
        void startDeferredStartupDetection(true);
      } else {
        clearProviderSelection(config);
        config.model = rest;
        const profile = profileForModel(rest);
        if (applyProfile(config, profile)) {
          applySystemPrompt(state, true);
          info(profile ? `Model profile "${profile.id}" applied.` : "Model profile cleared (no profile matches this model).");
        }
        saveConfig(config);
        info(`Model set to ${config.model}`);
        void startDeferredStartupDetection(true);
      }
      return;

    case "provider": {
      const parts = rest.split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();
      if (!sub || sub === "list") {
        if (!config.providerProfiles.length) {
          info("No provider profiles. Use /provider add <id> <local|custom|other>.");
          return;
        }
        const lines = config.providerProfiles.map((profile) => {
          const marker = profile.id === config.activeProviderProfile ? "*" : " ";
          const servers = profile.servers.length
            ? profile.servers.map((server) =>
                `    ${server.id}  ${server.url}  models: ${server.models.join(", ") || "(none)"}`)
              .join("\n")
            : "    (no servers)";
          return `${marker} ${profile.id} [${providerProfileKindLabel(profile.kind)}] ${profile.name}\n${servers}`;
        });
        info(lines.join("\n"));
        return;
      }
      if (sub === "use") {
        const profileId = providerId(parts[1] ?? "");
        if (!profileId) {
          info(PROVIDER_USAGE);
          return;
        }
        const serverId = parts[2] ? providerId(parts[2]) : undefined;
        const error = selectProviderProfile(config, profileId, serverId, parts[3]);
        if (error) {
          info(error);
          return;
        }
        persistProviderProfiles();
        applySystemPrompt(state, true);
        void startDeferredStartupDetection(true);
        const profile = config.providerProfiles.find((candidate) => candidate.id === config.activeProviderProfile);
        info(profile
          ? `Provider profile "${profile.name}" active: ${config.providerUrl} · ${config.model}`
          : "Manual provider connection selected.");
        return;
      }
      if (sub === "add") {
        const id = providerId(parts[1] ?? "");
        const kind = (parts[2] ?? "other").toLowerCase() as ProviderProfileKind;
        const url = parts[3] ?? "";
        const model = parts[4] ?? "";
        if (!id || !PROVIDER_PROFILE_KINDS.includes(kind) || Boolean(url) !== Boolean(model)) {
          info(PROVIDER_USAGE);
          return;
        }
        if (id === "manual") {
          info('Provider profile id "manual" is reserved for a manually edited connection.');
          return;
        }
        if (config.providerProfiles.some((profile) => profile.id === id)) {
          info(`Provider profile "${id}" already exists.`);
          return;
        }
        const profile: ProviderProfile = { id, name: id, kind, servers: [] };
        if (url && model) {
          profile.servers.push({ id: "default", name: "Default", url, apiKey: "", models: [model] });
        }
        config.providerProfiles.push(profile);
        persistProviderProfiles();
        info(`Provider profile "${id}" created (${providerProfileKindLabel(kind)}).`);
        return;
      }
      if (sub === "remove") {
        const id = providerId(parts[1] ?? "");
        const index = config.providerProfiles.findIndex((profile) => profile.id === id);
        if (index < 0) {
          info(`No provider profile "${id}".`);
          return;
        }
        config.providerProfiles.splice(index, 1);
        persistProviderProfiles();
        info(`Provider profile "${id}" removed.`);
        return;
      }
      if (sub === "server" && (parts[1] === "add" || parts[1] === "remove")) {
        const action = parts[1];
        const profile = config.providerProfiles.find((candidate) => candidate.id === providerId(parts[2] ?? ""));
        const serverId = providerId(parts[3] ?? "");
        if (!profile || !serverId) {
          info(PROVIDER_USAGE);
          return;
        }
        if (action === "remove") {
          const index = profile.servers.findIndex((server) => server.id === serverId);
          if (index < 0) {
            info(`No server "${serverId}" in provider profile "${profile.id}".`);
            return;
          }
          profile.servers.splice(index, 1);
        } else {
          const url = parts[4] ?? "";
          const apiKey = parts[5] === "-" ? "" : parts[5] ?? "";
          const models = [...new Set((parts[6] ?? "").split(",").map((model) => model.trim()).filter(Boolean))];
          if (!url) {
            info(PROVIDER_USAGE);
            return;
          }
          if (profile.servers.some((server) => server.id === serverId)) {
            info(`Server "${serverId}" already exists in provider profile "${profile.id}".`);
            return;
          }
          profile.servers.push({ id: serverId, name: serverId, url, apiKey, models });
        }
        persistProviderProfiles();
        info(`Provider server "${serverId}" ${action === "add" ? "added to" : "removed from"} "${profile.id}".`);
        return;
      }
      if (sub === "model" && (parts[1] === "add" || parts[1] === "remove")) {
        const action = parts[1];
        const profile = config.providerProfiles.find((candidate) => candidate.id === providerId(parts[2] ?? ""));
        const server = profile?.servers.find((candidate) => candidate.id === providerId(parts[3] ?? ""));
        const model = parts[4] ?? "";
        if (!profile || !server || !model) {
          info(PROVIDER_USAGE);
          return;
        }
        if (action === "add") {
          if (!server.models.includes(model)) server.models.push(model);
        } else {
          if (!server.models.includes(model)) {
            info(`Model "${model}" is not saved on server "${server.id}".`);
            return;
          }
          server.models = server.models.filter((candidate) => candidate !== model);
        }
        persistProviderProfiles();
        info(`Model "${model}" ${action === "add" ? "added to" : "removed from"} ${profile.id}/${server.id}.`);
        return;
      }
      info(PROVIDER_USAGE);
      return;
    }

    case "profile": {
      const word = rest.toLowerCase();
      if (!rest) {
        for (const line of listProfiles(config.modelProfileId)) info(line);
        const guess = profileForModel(config.model);
        const active =
          config.modelProfileId === ""
            ? 'none (auto-binding armed: a matching model is bound at startup)'
            : config.modelProfileId === "none"
              ? `none (opted out${guess ? `; this model would match "${guess.id}"` : ""} - "/profile auto" re-arms)`
              : config.modelProfileId;
        info(`Active: ${active}; current model matches ${guess ? `profile "${guess.id}"` : "no profile"}.`);
        // Profiles are files (profiles/*.json, ~/.cucode/profiles, .cucode/profiles):
        // name the ones that were skipped so a typo in one is not invisible.
        for (const problem of profileProblems()) {
          info(`Profile file skipped: ${problem.file} - ${problem.message}`);
        }
        return;
      }
      if (word === "reload") {
        // Pick up hand-edits to the profile files without restarting the tab.
        const loaded = reloadProfiles();
        const problems = profileProblems();
        info(`Reloaded ${loaded.length} model profile${loaded.length === 1 ? "" : "s"} from the profiles folders.`);
        for (const problem of problems) info(`Profile file skipped: ${problem.file} - ${problem.message}`);
        const bound = profileById(config.modelProfileId);
        if (bound && applyProfile(config, bound)) {
          saveConfig(config);
          applySystemPrompt(state, true);
          info(`Active profile "${bound.id}" re-applied: the file's knobs changed.`);
        }
        return;
      }
      if (word === "none" || word === "auto") {
        // Both words record a decision, so startup auto-binding respects it:
        // "none" opts out (guidance off, knob values kept as the user left
        // them), "auto" clears back to the open slot.
        const target = word === "none" ? "none" : "";
        if (config.modelProfileId === target) {
          info(word === "none" ? "Auto-binding already opted out. /profile auto re-arms it." : "Auto-binding already armed.");
          return;
        }
        config.modelProfileId = target;
        saveConfig(config);
        applySystemPrompt(state, true);
        info(
          word === "none"
            ? 'Profile guidance off (knob values stay as they are); auto-binding stays opted out until "/profile auto".'
            : "Auto-binding re-armed: a profile matching the model is bound at startup or model change.",
        );
        return;
      }
      const next = profileById(rest);
      if (!next) {
        info(`No profile "${rest}". /profile lists the names; /profile none opts out of auto-binding.`);
        return;
      }
      if (applyProfile(config, next)) {
        saveConfig(config);
        applySystemPrompt(state, true);
        info(`Model profile "${next.id}" applied: its knobs and prompt guidance are active.`);
      }
      return;
    }

    case "models": {
      info("Asking the provider for its model list...");
      const probedUrl = config.providerUrl;
      void listProviderModels(probedUrl).then((models) => {
        if (config.providerUrl !== probedUrl) return;
        if (models === null) {
          info("Provider did not answer the model list (/models unreachable).");
        } else if (models.length === 0) {
          info("Provider answered but lists no models.");
        } else {
          info(models.join("\n"));
        }
      });
      return;
    }

    case "mcp": {
      const usage =
        "Usage: /mcp · /mcp add <name> stdio <command> [args...] · /mcp add <name> http <url>\n" +
        "/mcp remove <name> · /mcp on|off <name> · /mcp reconnect [name]\n" +
        "/mcp tools <name> · /mcp tool <name> <tool> on|off  (per-tool switches)";
      const parts = rest.length ? rest.split(/\s+/) : [];
      const sub = (parts[0] ?? "").toLowerCase();
      if (!sub || sub === "list") {
        info(
          config.mcpServers.length
            ? config.mcpServers.map(mcpStatusLine).join("\n")
            : "No MCP connections. /mcp add <name> stdio <command> [args...] or /mcp add <name> http <url>.",
        );
        return;
      }
      if (sub === "add") {
        const name = parts[1] ?? "";
        const transport = (parts[2] ?? "").toLowerCase();
        const tail = parts.slice(3);
        if (!name || (transport !== "stdio" && transport !== "http") || !tail.length) {
          info(usage);
          return;
        }
        if (config.mcpServers.some((s) => s.name === name)) {
          info(`MCP "${name}" already exists: /mcp remove ${name} first.`);
          return;
        }
        const entry: McpServerConfig =
          transport === "stdio"
            ? { name, transport, command: tail[0], args: tail.slice(1), enabled: true }
            : { name, transport, url: tail[0], enabled: true };
        config.mcpServers.push(entry);
        saveConfig(config);
        connectMcpOne(entry);
        info(`MCP "${name}" added (${transport}).`);
        return;
      }
      if (sub === "remove" || sub === "rm") {
        const name = parts[1] ?? "";
        const at = config.mcpServers.findIndex((s) => s.name === name);
        if (at === -1) {
          info(`No MCP connection named "${name}".`);
          return;
        }
        config.mcpServers.splice(at, 1);
        saveConfig(config);
        closeMcpOne(name);
        info(`MCP "${name}" removed.`);
        return;
      }
      if (sub === "on" || sub === "off") {
        const name = parts[1] ?? "";
        const entry = config.mcpServers.find((s) => s.name === name);
        if (!entry) {
          info(`No MCP connection named "${name}".`);
          return;
        }
        entry.enabled = sub === "on";
        saveConfig(config);
        if (entry.enabled) connectMcpOne(entry);
        else closeMcpOne(name);
        info(`MCP "${name}" ${entry.enabled ? "enabled" : "disabled"}.`);
        return;
      }
      if (sub === "tools") {
        const name = parts[1] ?? "";
        const entry = config.mcpServers.find((s) => s.name === name);
        if (!entry) {
          info("Usage: /mcp tools <name> - the tools a server offered, and whether each is switched on.");
          return;
        }
        const conn = mcpConns.get(name);
        if (!conn || !conn.tools.length) {
          info(`MCP "${name}" is not connected (status: ${conn?.status ?? "off"}). /mcp reconnect ${name} to ask it for its tools.`);
          return;
        }
        info(
          [
            `${conn.tools.length} tool(s) from "${name}" (on/off is per tool, not per server):`,
            ...conn.tools.map(
              (t) =>
                `  ${mcpToolEnabled(config, t.name) ? "on " : "off"} ${t.tool.padEnd(24)} ${t.description
                  .split("\n")[0]
                  .slice(0, 72)}`,
            ),
            "  /mcp tool <name> <tool> on|off  ·  config menu, MCP tab: tools",
          ].join("\n"),
        );
        return;
      }

      if (sub === "tool") {
        const name = parts[1] ?? "";
        const tool = parts[2] ?? "";
        const want = (parts[3] ?? "").toLowerCase();
        const entry = config.mcpServers.find((s) => s.name === name);
        if (!entry || !tool || (want !== "on" && want !== "off")) {
          info("Usage: /mcp tool <name> <tool> on|off");
          return;
        }
        // Accept the bare tool name or the prefixed one the model sees.
        const prefixed = tool.startsWith(`mcp_${name}_`) ? tool : mcpToolName(name, tool);
        config.mcpToolStates = { ...config.mcpToolStates, [prefixed]: want === "on" };
        saveConfig(config);
        // The tool list is rebuilt per request, so the next one already reflects it.
        info(`MCP tool "${prefixed}" ${want === "on" ? "enabled" : "disabled"}.`);
        return;
      }

      if (sub === "reconnect") {
        const name = parts[1] ?? "";
        const targets = name
          ? config.mcpServers.filter((s) => s.name === name)
          : config.mcpServers;
        if (!targets.length) {
          info(`No MCP connection named "${name}".`);
          return;
        }
        for (const entry of targets) {
          closeMcpOne(entry.name);
          if (entry.enabled) connectMcpOne(entry);
        }
        info(name ? `Reconnecting MCP "${name}"...` : "Reconnecting all enabled MCP servers...");
        return;
      }
      info(usage);
      return;
    }

    case "url":
      if (!rest) {
        info(`Current provider URL: ${config.providerUrl}`);
      } else {
        clearProviderSelection(config);
        config.providerUrl = rest;
        saveConfig(config);
        info(`Provider URL set to ${config.providerUrl}`);
        void startDeferredStartupDetection(true);
      }
      return;

    case "key":
      if (!rest || rest === "clear" || rest === "-") {
        clearProviderSelection(config);
        config.apiKey = "";
        saveConfig(config);
        info("API key cleared.");
      } else {
        clearProviderSelection(config);
        config.apiKey = rest;
        saveConfig(config);
        info("API key set.");
      }
      return;

    case "shell":
      if (rest !== "bash" && rest !== "pwsh") {
        info("Usage: /shell bash | pwsh");
      } else {
        config.shell = rest;
        saveConfig(config);
        info(`Tool shell set to ${rest}`);
      }
      return;

    case "maxctx":
      if (!rest) {
        info(`Current max context: ${config.maxContext}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) {
          info("Max context must be a positive integer.");
        } else {
          config.maxContext = n;
          saveConfig(config);
          info(`Max context set to ${n}`);
        }
      }
      return;

    case "reasoning":
      if (!rest) {
        info(`Current reasoning context: ${config.reasoningInContext ? "include" : "exclude"}`);
      } else if (rest === "include" || rest === "exclude") {
        config.reasoningInContext = rest === "include";
        saveConfig(config);
        info(`Reasoning is now ${rest} in context.`);
      } else {
        info("Usage: /reasoning include | exclude");
      }
      return;

    case "think": {
      // Each surface owns its own thinking knob. Showing the agent's reasoning
      // while debugging a serve must not also expose a persona's monologue,
      // and hiding a persona's does not blindfold the coding agent.
      const chat = state.cucodeMode === "chat";
      const visible = chat ? config.chatShowReasoning : config.showReasoning;
      if (!rest) {
        info(`Reasoning display (${chat ? "chat" : "code"}): ${visible ? "show" : "hide"}`);
      } else if (rest === "show" || rest === "hide") {
        if (chat) config.chatShowReasoning = rest === "show";
        else config.showReasoning = rest === "show";
        saveConfig(config);
        info(`Reasoning is now ${rest} in the ${chat ? "chat" : "code"} transcript.`);
        drawNow();
      } else {
        info("Usage: /think show | hide");
      }
      return;
    }

    case "thinking": {
      const caps = thinkingCapabilities;
      const allowed = thinkingAllowedValues(caps);
      if (!rest) {
        const budgets = caps
          ? Object.entries(caps.budgets)
              .map(([name, budget]) => `${name}=${budget}`)
              .join(", ")
          : "";
        info(
          [
            `Current thinking level: ${config.thinkingLevel}`,
            `Available: ${allowed.join(", ")}${caps?.supportsNumericBudget ? " or numeric 1-100" : ""}`,
            caps
              ? `Provider budgets: ${budgets || "none"}${caps.defaultBudget !== null ? `; default=${caps.defaultBudget}` : ""}`
              : "Provider thinking capabilities not detected yet.",
          ].join("\n"),
        );
        return;
      }
      const level = rest.trim().toLowerCase();
      if (allowed.includes(level)) {
        config.thinkingLevel = level;
        saveConfig(config);
        info(`Thinking level set to ${level}. Applies to the next request.`);
        return;
      }
      if (/^\d+$/.test(level) && caps?.supportsNumericBudget) {
        const budget = Number(level);
        if (budget >= 1 && budget <= 100) {
          config.thinkingLevel = String(budget);
          saveConfig(config);
          info(`Thinking budget set to ${budget}. Applies to the next request.`);
          return;
        }
      }
      info(
        `Unknown thinking level "${rest}". Available: ${allowed.join(", ")}` +
          `${caps?.supportsNumericBudget ? " or numeric 1-100" : ""}.`,
      );
      return;
    }

    case "code":
      switchInstanceMode("code");
      return;

    case "chat":
      chooseCucodeMode("chat");
      return;

    case "persona": {
      if (!rest) {
        // The chooser, not a dump of paths: the point of a bare /persona is to
        // pick who answers, and the list under `/persona list` stays for the
        // one who wants the folder on disk.
        openPersonaPick(false);
        return;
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
        return;
      }
      const memorySwitch = /^memory\s+(local|global)$/i.exec(rest);
      if (memorySwitch) {
        if (!state.persona) {
          info("No active persona. Choose one first, then /persona memory local|global.");
          return;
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
        return;
      }
      if (rest.toLowerCase().startsWith("new ")) {
        startPersonaWizard(rest.slice(4).trim());
        return;
      }
      switchPersona(state, rest);
      return;
    }

    case "nick": {
      if (state.cucodeMode === "chat") {
        info(`Active persona: ${state.persona ?? "(none)"}. Use /nick:<name> to select or create a persona.`);
        return;
      }
      // The transcript's user label. Displayed in a fixed 8-cell column,
      // so longer names are clipped in the chat (the full name is kept).
      if (!rest) {
        info(`Current user label: ${config.userNick || "user"}`);
      } else if (rest.toLowerCase() === "reset") {
        config.userNick = "";
        saveConfig(config);
        info('User label reset to "user".');
      } else {
        const nick = rest.replace(/\s+/g, " ").trim();
        if (!nick) {
          info("Usage: /nick <name> | /nick reset");
          return;
        }
        config.userNick = nick;
        saveConfig(config);
        const clipped = displayWidth(nick) > 8 ? " (shown clipped to 8 cells)" : "";
        info(`User label set to "${nick}".${clipped}`);
      }
      bumpTranscript();
      drawNow();
      return;
    }

    case "mode": {
      const word = rest.toLowerCase();
      if (!word) {
        info(`Current mode: ${state.mode} (${state.mode === "plan" ? "read-only" : "read-write"}).`);
        return;
      }
      if (word !== "plan" && word !== "build") {
        info("Usage: /mode plan | build");
        return;
      }
      switchMode(state, word === "plan" ? "plan" : "build");
      return;
    }

    case "shellmode":
      if (!rest) {
        info(`Current shell mode: ${config.shellMode}`);
      } else if (rest === "auto" || rest === "confirm") {
        config.shellMode = rest;
        saveConfig(config);
        info(`Shell mode set to ${rest}.`);
      } else {
        info("Usage: /shellmode auto | confirm");
      }
      return;

    case "maxsteps":
      if (!rest) {
        info(`Current max steps: ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`);
      } else {
        const n = rest.trim().toLowerCase() === "unlimited" ? 0 : parsePositiveInt(rest);
        if (n === null) info("Max steps must be a positive integer or 'unlimited'.");
        else {
          config.maxSteps = n;
          saveConfig(config);
          info(n === 0 ? "Max steps set to unlimited." : `Max steps set to ${n}.`);
        }
      }
      return;

    case "maxtoolcalls":
      if (!rest) {
        info(`Current max tool calls: ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`);
      } else {
        const n = rest.trim().toLowerCase() === "unlimited" ? 0 : parsePositiveInt(rest);
        if (n === null) info("Max tool calls must be a positive integer or 'unlimited'.");
        else {
          config.maxToolCalls = n;
          saveConfig(config);
          info(n === 0 ? "Max tool calls set to unlimited." : `Max tool calls set to ${n}.`);
        }
      }
      return;

    case "maxrepeat":
      if (!rest) {
        info(`Current repeated-call limit: ${config.maxRepeatedCalls}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) info("Repeated-call limit must be a positive integer.");
        else {
          config.maxRepeatedCalls = n;
          saveConfig(config);
          info(`Repeated-call limit set to ${n}.`);
        }
      }
      return;

    case "reserve":
      if (!rest) {
        info(`Current context reserve: ${config.contextReserve}`);
      } else {
        const n = parseNonNegativeInt(rest);
        if (n === null) info("Context reserve must be a non-negative integer.");
        else {
          config.contextReserve = n;
          saveConfig(config);
          info(`Context reserve set to ${n}.`);
        }
      }
      return;

    case "toolchars":
      if (!rest) {
        info(`Current max tool output chars: ${config.maxToolOutputChars}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) info("Max tool output chars must be a positive integer.");
        else {
          config.maxToolOutputChars = n;
          saveConfig(config);
          info(`Max tool output chars set to ${n}.`);
        }
      }
      return;

    case "outside": {
      // The workspace boundary: inside the folder cucode was called for the
      // model acts freely, and a write outside it asks first. `allow` is the
      // standing override (no asks at all); `forget` drops the "always" answers
      // this tab has collected without touching the saved setting.
      const sub = rest.trim().toLowerCase();
      if (!sub || sub === "status") {
        const grants = state.outsideGrants;
        info(
          [
            `workspace mode:  ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
            `workspace root:  ${process.cwd()}`,
            `reads outside:   free (each new directory gets one line in the chat)`,
            `writes outside:  ${config.allowOutsideWorkspace ? "free" : "ask every time"}`,
            `approved here:   ${grants.length ? grants.join("\n               ") : "none"}`,
            grants.length
              ? ""
              : "answer `a` at a boundary prompt to approve a folder for this tab",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      } else if (sub === "strict" || sub === "allow") {
        config.allowOutsideWorkspace = sub === "allow";
        saveConfig(config);
        info(`Workspace mode set to ${sub}.`);
      } else if (sub === "forget") {
        const cleared = state.outsideGrants.length;
        state.outsideGrants.length = 0;
        info(
          cleared
            ? `Forgot ${cleared} approved director${cleared === 1 ? "y" : "ies"} for this tab.`
            : "This tab has no approved outside folders.",
        );
      } else {
        info("Usage: /outside [status | strict | allow | forget]");
      }
      return;
    }

    case "retries":
      if (!rest) {
        info(`Current retry count: ${config.maxRetries}`);
      } else {
        const n = parseNonNegativeInt(rest);
        if (n === null) info("Retry count must be a non-negative integer.");
        else {
          config.maxRetries = n;
          saveConfig(config);
          info(`Retry count set to ${n}.`);
        }
      }
      return;

    case "compact": {
      // `/compact restore` puts the wire history back from the copy taken
      // just before the last compaction cut it: a compaction whose summarizer
      // failed used to delete turns with nothing written down, and the cut
      // became the saved session (the transcript log keeps the visible rows,
      // the model context did not).
      if (rest.trim() === "restore") {
        if (state.streaming || state.compacting) {
          info("Cannot restore the conversation mid-turn; press Esc first.");
        } else if (restoreCompactSnapshot()) {
          info("Conversation restored from the pre-compaction snapshot.");
          drawNow();
        } else {
          info(
            "No pre-compaction snapshot for this session: no compaction has " +
              "cut it yet.",
          );
        }
        return;
      }
      void compactNow();
      return;
    }

    case "compactcfg": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();

      if (!sub || sub === "show") {
        // A profile can pin an absolute trigger; saying "90% of the window"
        // then is a lie, so name the pin and the rule it shadows.
        const pin = config.compactTriggerTokens > 0;
        const triggerLine = pin
          ? `compaction trigger:  ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens ` +
            `(absolute pin; the ${config.compactTriggerPercent}% window rule is shadowed)`
          : `compaction trigger:  ${config.compactTriggerPercent}% of the window ` +
            `(fires at ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens)`;
        info(
          [
            triggerLine,
            `keep tokens:        ${config.compactKeepTokens}`,
            `summary box:        ${config.compactShowSummary ? "on" : "off"}`,
            `instructions:      ${config.compactInstructions}`,
          ].join("\n"),
        );
        return;
      }

      if (sub === "trigger") {
        if (!arg) {
          const pinNote =
            config.compactTriggerTokens > 0
              ? ` (shadowed by an absolute pin of ${config.compactTriggerTokens.toLocaleString("en-US")} tokens)`
              : "";
          info(`Current compaction trigger: ${config.compactTriggerPercent}%${pinNote}`);
        } else {
          const n = parsePositiveInt(arg);
          if (n === null || n > 100) {
            info("Compaction trigger must be an integer from 1 to 100.");
          } else {
            config.compactTriggerPercent = n;
            saveConfig(config);
            info(`Compaction trigger set to ${n}%.`);
          }
        }
        return;
      }

      if (sub === "keep") {
        if (!arg) {
          info(`Current keep tokens: ${config.compactKeepTokens}`);
        } else {
          const n = parsePositiveInt(arg);
          if (n === null) {
            info("Keep tokens must be a positive integer.");
          } else {
            config.compactKeepTokens = n;
            saveConfig(config);
            info(`Keep tokens set to ${n}.`);
          }
        }
        return;
      }

      if (sub === "instr" || sub === "instructions") {
        if (!arg) {
          info(`Current compaction instructions: ${config.compactInstructions}`);
        } else {
          config.compactInstructions = arg;
          saveConfig(config);
          info("Compaction instructions updated.");
        }
        return;
      }

      if (sub === "summary") {
        if (!arg) {
          info(`Compaction summary display: ${config.compactShowSummary ? "on" : "off"}`);
        } else if (arg !== "on" && arg !== "off") {
          info("Usage: /compactcfg summary on|off");
        } else {
          config.compactShowSummary = arg === "on";
          saveConfig(config);
          info(`Compaction summary display ${arg}.`);
        }
        return;
      }

      info(
        "Usage: /compactcfg [show | trigger <percent> | keep <tokens> | instr <text> | summary on|off]",
      );
      return;
    }

    case "queue":
      if (!rest) {
        if (state.queue.length === 0) {
          info(state.pendingShell.length
            ? "Queue is empty (a background shell result waits for the next step)."
            : "Queue is empty.");
        } else {
          info(`Queued messages:\n${state.queue.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
        }
      } else if (rest === "recover") {
        recoverQueuedMessage();
      } else if (rest === "clear") {
        state.queue = [];
        info("Queue cleared.");
      } else {
        info("Usage: /queue [recover|clear]");
      }
      return;

    case "sessions": {
      // Only this instance's kind of conversation: a chat list full of coding
      // sessions is noise, and the two kinds are not resumable into each other.
      const sessions = sessionsForMode(readAllSessions(), state.cucodeMode);
      if (sessions.length === 0) {
        info(`No saved ${state.cucodeMode} sessions.`);
      } else {
        info(
          sessions
            .slice(0, 20)
            .map(
              (session) =>
                `  ${session.id}  ${session.name}  ${session.updatedAt}`,
            )
            .join("\n"),
        );
      }
      return;
    }

    case "resume":
      resumeSession(rest);
      return;

    case "new":
      startNewSession(rest || undefined);
      return;

    case "save":
      saveCurrentSession();
      info(`Saved session ${state.session.name} (${state.session.id}).`);
      return;

    case "session": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();

      if (!sub || sub === "show") {
        info(
          [
            `session: ${state.session.name}`,
            `id:      ${state.session.id}`,
            `created: ${state.session.createdAt}`,
            `updated: ${state.session.updatedAt}`,
            `file:    ${sessionFilePath(state.session.id)}`,
            `log:     ${sessionLogPath(state.session.id)}`,
            `messages: ${state.messages.length}`,
            `entries:  ${state.entries.length}`,
          ].join("\n"),
        );
        return;
      }

      if (sub === "name") {
        if (!arg) {
          info("Usage: /session name <name>");
        } else {
          state.session.name = stripControls(arg);
          state.titleState = "manual";
          setMemorySource(arg);
          saveCurrentSession();
          logAction("session_rename", {
            id: state.session.id,
            name: state.session.name,
          });
          info(`Session renamed to ${state.session.name}.`);
        }
        return;
      }

      if (sub === "log") {
        const n = parsePositiveInt(arg) ?? 40;
        const lines = sessionLogLines(state.session.id, n);
        info(
          lines.length
            ? `Session log (${sessionLogPath(state.session.id)}):\n${lines.join("\n")}`
            : "Session log is empty.",
        );
        return;
      }

      if (sub === "path") {
        info(
          `Session file: ${sessionFilePath(state.session.id)}\n` +
            `Session log:  ${sessionLogPath(state.session.id)}`,
        );
        return;
      }

      info("Usage: /session [show | name <name> | log [n] | path]");
      return;
    }

    case "actions": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();

      if (!sub || sub === "show") {
        const lines = actionLines(40);
        info(
          [
            `action log: ${ACTION_LOG_FILE}`,
            lines.length ? lines.join("\n") : "(empty)",
          ].join("\n"),
        );
        return;
      }

      if (sub === "path") {
        info(`Action log: ${ACTION_LOG_FILE}`);
        return;
      }

      if (sub === "clear") {
        clearActionLog();
        info("Action log cleared.");
        return;
      }

      info("Usage: /actions [show | path | clear]");
      return;
    }

    case "debug": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();

      if (!sub || sub === "show") {
        const lines = debugLines(40);
        info(
          [
            `debug: ${config.debugEnabled ? "on" : "off"}`,
            `channels: ${config.debugChannels.join(", ") || "(none)"}`,
            `log: ${DEBUG_FILE}`,
            lines.length ? lines.join("\n") : "(empty)",
          ].join("\n"),
        );
        return;
      }

      if (sub === "on") {
        config.debugEnabled = true;
        saveConfig(config);
        debugCall(config, "config", "debug_on");
        info("Debug logging enabled.");
        return;
      }

      if (sub === "off") {
        debugCall(config, "config", "debug_off");
        config.debugEnabled = false;
        saveConfig(config);
        info("Debug logging disabled.");
        return;
      }

      if (sub === "channels") {
        if (!arg) {
          info(`Enabled channels: ${config.debugChannels.join(", ") || "(none)"}`);
          return;
        }

        const channels =
          arg.toLowerCase() === "all"
            ? [...DEBUG_CHANNELS]
            : arg
                .split(",")
                .map((channel) => channel.trim().toLowerCase())
                .filter((channel) => channel.length > 0);

        const invalid = channels.filter(
          (channel) => !DEBUG_CHANNELS.includes(channel as DebugChannel),
        );

        if (channels.length === 0) {
          info("At least one debug channel is required.");
        } else if (invalid.length > 0) {
          info(`Unknown debug channel(s): ${invalid.join(", ")}`);
        } else {
          config.debugChannels = channels;
          saveConfig(config);
          debugCall(config, "config", "channels", { channels });
          info(`Debug channels set to: ${channels.join(", ")}`);
        }
        return;
      }

      if (sub === "channel") {
        const parts = arg.split(/\s+/);
        const name = (parts[0] ?? "").toLowerCase();
        const action = (parts[1] ?? "").toLowerCase();

        if (!DEBUG_CHANNELS.includes(name as DebugChannel)) {
          info(`Unknown debug channel: ${name || "(none)"}`);
          return;
        }

        if (action === "on") {
          if (!config.debugChannels.includes(name)) config.debugChannels.push(name);
          saveConfig(config);
          debugCall(config, "config", "channel_on", { channel: name });
          info(`Debug channel ${name} enabled.`);
        } else if (action === "off") {
          config.debugChannels = config.debugChannels.filter((channel) => channel !== name);
          saveConfig(config);
          debugCall(config, "config", "channel_off", { channel: name });
          info(`Debug channel ${name} disabled.`);
        } else {
          info("Usage: /debug channel <name> on|off");
        }
        return;
      }

      if (sub === "clear") {
        clearDebugLog();
        info("Debug log cleared.");
        return;
      }

      info(
        "Usage: /debug [show | on | off | channels <list> | channel <name> on|off | clear]",
      );
      return;
    }

    case "memory": {
      const memoryPersona = currentMemoryPersona();
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();
      const usage =
        [
          "Usage: /memory [command]",
          "  (none)                summary and paths",
          "  manage                open the memory manager popup",
          "  index               what the prompt carries: the index lines and their cost",
          "  list [kind]           list memories (newest/pinned first)",
          "  show <id>             show one memory with its history",
          '  add "<text>" [--kind=note|preference|decision|fact|reference] [--title=] [--tags=a,b]',
          '                        [--summary=] [--topic=] [--valid-until=YYYY-MM-DD] [--replaces=<id>] [--pin]',
          '  note <id> "<text>"    append a line to a memory',
          "  set <id> field=value  edit kind|title|content|tags|source|pinned",
          "  pin <id> | unpin <id> keep a memory at the top of the injected index",
          "  del <id>              delete a memory",
          "  search <text>         search every memory, all kinds",
          "  stale                 records set aside: expired, marked, or superseded",
          "  revive <id>           carry a set-aside record again",
          '  replace <id> "<text>"  retire a fact; it stays on disk for audit',
          "  stats | path | export regenerate MEMORY.md",
          "  on | off              include memory in the system prompt",
          "  local | global        coding memory: this folder's db, or the shared one",
          "  limit <chars>         injection budget",
        ].join("\n");

      if (sub === "local" || sub === "global") {
        // Code mode's switch. A chat persona's memory belongs to the persona,
        // so /memory does not silently re-point someone else's brain.
        if (state.cucodeMode === "chat") {
          info(`Chat mode keeps memory with the persona: /persona memory ${sub}.`);
          return;
        }
        config.memoryScope = sub;
        saveConfig(config);
        const store = syncMemoryStore(state);
        state.memoryBlockIds = null;
        applySystemPrompt(state, true);
        saveCurrentSession(state);
        info(`Coding memory is now ${sub}: ${store.dbPath}`);
        drawNow();
        return;
      }

      if (sub === "manage") {
        openMemoryManager();
        return;
      }

      if (!sub) {
        const paths = memoryPaths();
        info(
          [
            `memories: ${countMemories(memoryPersona)} (injection: ${config.memoryEnabled ? "on" : "off"}, budget ${config.memoryMaxChars} chars)`,
            `db:  ${paths.db}`,
            `md:  ${paths.md} (generated snapshot)`,
            usage,
          ].join("\n"),
        );
        return;
      }

      if (sub === "list") {
        if (arg && arg !== "all" && !(MEMORY_KINDS as readonly string[]).includes(arg)) {
          info(`Unknown memory kind "${arg}". use: ${MEMORY_KINDS.join("|")}`);
          return;
        }
        const rows = listMemories(arg || undefined, memoryPersona);
        if (!rows.length) {
          info(arg ? `No memories of kind "${arg}".` : "No memories yet. Add one with /memory add \"...\".");
        } else {
          info(
            [
              `${rows.length} memor${rows.length === 1 ? "y" : "ies"}${arg ? ` [${arg}]` : ""}:`,
              ...rows
                .slice(0, 30)
                .map(
                  (r) =>
                    `  #${String(r.id).padEnd(4)}${r.pinned ? " PIN" : "   "} ${r.kind.padEnd(11)} ${
                      r.title ? `${r.title}: ` : ""
                    }${r.content.replace(/\s+/g, " ").slice(0, 100)}`,
                ),
              rows.length > 30 ? `  … ${rows.length - 30} more …` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          );
        }
        return;
      }

      if (sub === "search") {
        if (!arg) {
          info("Usage: /memory search <text>");
          return;
        }
        const rows = searchMemories(arg, undefined, { persona: memoryPersona });
        info(
          rows.length
            ? [
                `${rows.length} match(es) for "${arg}":`,
                ...rows
                  .slice(0, 30)
                  .map(
                    (r) =>
                      `  #${String(r.id).padEnd(4)}${r.pinned ? " PIN" : "   "} ${r.kind.padEnd(11)} ${
                        r.title ? `${r.title}: ` : ""
                      }${r.content.replace(/\s+/g, " ").slice(0, 100)}`,
                  ),
              ].join("\n")
            : `No memories match "${arg}".`,
        );
        return;
      }

      if (sub === "index") {
        // What the prompt actually pays for memory, in the same terms the
        // setting is written in: lines, characters, and what did not fit.
        const chat = state.cucodeMode === "chat";
        const report = memoryIndexReport(config.memoryMaxChars, memoryPersona, chat);
        info(
          [
            `the prompt carries ${report.lines} index line(s), ${report.chars} of ${config.memoryMaxChars} chars; ` +
              `${activeMemories(memoryPersona).length} of ${countMemories(memoryPersona)} records are active (schema v${memorySchemaVersion()}, ` +
              `injection ${config.memoryEnabled ? "on" : "off"}).`,
            "",
            renderMemoryBlock(config.memoryMaxChars, activeMemories(memoryPersona), chat) ||
              "(nothing injected: memory is off, the budget is too small, or the store is empty)",
          ].join("\n"),
        );
        return;
      }

      if (sub === "stale") {
        const rows = inactiveMemories(memoryPersona);
        info(
          rows.length
            ? [
                `${rows.length} record(s) set aside - on disk, not in the prompt:`,
                ...rows
                  .slice(0, 30)
                  .map(
                    (r) =>
                      `  #${String(r.id).padEnd(4)} ${r.kind.padEnd(11)} ${(r.summary || r.content).replace(/\s+/g, " ").slice(0, 90)}`,
                  ),
                rows.length > 30 ? `  … ${rows.length - 30} more …` : "",
                "  /memory revive <id> carries one again",
              ]
                .filter(Boolean)
                .join("\n")
            : "Nothing set aside: no expired, marked or superseded records.",
        );
        return;
      }

      if (sub === "revive") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info("Usage: /memory revive <id>");
          return;
        }
        try {
          const revived = setStale(id, false);
          memoryChanged("revive", { id });
          const today = new Date().toISOString().slice(0, 10);
          info(
            revived.valid_until && revived.valid_until < today
              ? `Memory #${id} is no longer marked stale, but its date (${revived.valid_until}) has passed: clear the date too and it is carried again.`
              : `Memory #${id} is carried again.`,
          );
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "replace") {
        const match = /^(\d+)\s+([\s\S]+)$/.exec(arg);
        if (!match) {
          info('Usage: /memory replace <id> "<new text>"');
          return;
        }
        const oldId = Number(match[1]);
        const previous = getMemory(oldId);
        if (!previous) {
          info(`No memory #${oldId}.`);
          return;
        }
        try {
          const parsed = parseMemoryArgs(match[2]);
          const saved = addMemory({
            content: parsed.text,
            kind: parsed.flags.kind ?? previous.kind,
            title: parsed.flags.title ?? previous.title,
            tags: parsed.flags.tags ?? previous.tags,
            source: parsed.flags.source ?? previous.source,
            persona: memoryPersona || previous.persona,
            pin: previous.pinned === 1 || parsed.pin,
            replaces: oldId,
          });
          memoryChanged("replace", { id: saved.id, replaces: oldId });
          info(`Memory #${oldId} replaced by #${saved.id}; #${oldId} stays on disk for audit.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "show") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info("Usage: /memory show <id>");
          return;
        }
        const found = getMemory(id);
        if (!found) {
          info(`No memory #${id}.`);
          return;
        }
        const events = memoryEvents(id);
        info(
          [
            `#${found.id}  [${found.kind}]${found.pinned ? "  pinned" : ""}${found.stale ? "  stale" : ""}${found.replaced_by ? `  replaced by #${found.replaced_by}` : ""}`,
            found.title ? `title  : ${found.title}` : "",
            `index  : ${found.summary || "(derived at render time)"}`,
            `content: ${found.content}`,
            found.topic ? `topic  : ${found.topic}` : "",
            found.tags ? `tags   : ${found.tags}` : "",
            found.source ? `source : ${found.source}` : "",
            `created: ${found.created}   updated: ${found.updated}`,
            `${found.valid_until ? `valid until ${found.valid_until}   ` : ""}retrieved ${found.hits}×${found.last_hit ? ` (last ${found.last_hit})` : ""}`,
            events.length ? "history:" : "",
            ...events.map((e) => `  ${e.at}  ${e.what}`),
          ]
            .filter(Boolean)
            .join("\n"),
        );
        return;
      }

      if (sub === "add") {
        const parsed = parseMemoryArgs(arg);
        if (!parsed.text.trim()) {
          info('Usage: /memory add "<text>" [--kind=...] [--title=...] [--tags=a,b] [--summary=] [--topic=] [--valid-until=YYYY-MM-DD] [--replaces=<id>] [--pin]');
          return;
        }
        try {
          const replaces = Number(parsed.flags.replaces ?? 0);
          const saved = addMemory({
            content: parsed.text,
            kind: parsed.flags.kind,
            title: parsed.flags.title,
            tags: parsed.flags.tags,
            source: parsed.flags.source ?? (memoryPersona || undefined),
            persona: memoryPersona,
            pin: parsed.pin,
            summary: parsed.flags.summary,
            topic: parsed.flags.topic,
            validUntil: parsed.flags.valid_until ?? "",
            replaces: Number.isInteger(replaces) && replaces > 0 ? replaces : undefined,
          });
          memoryChanged("add", { id: saved.id, kind: saved.kind });
          // Keep it out of the frozen block; land the notice at the end of
          // the chat so the model still sees it on the next request.
          memorySavedThisSession(state, saved);
          info(
            `${saved.created !== saved.updated ? "Merged into" : "Saved"} memory #${saved.id} [${saved.kind}]` +
              `${saved.pinned ? " pinned" : ""}: ${saved.summary}`,
          );
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "note") {
        const id = Number((arg.split(/\s+/)[0] ?? "").trim());
        const text = arg.slice(String(arg.split(/\s+/)[0] ?? "").length).trim();
        if (!Number.isInteger(id) || id <= 0 || !text) {
          info('Usage: /memory note <id> "<text>"');
          return;
        }
        try {
          noteMemory(id, parseMemoryArgs(text).text || text);
          memoryChanged("note", { id });
          info(`Noted #${id}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "set") {
        const parts = arg.split(/\s+/);
        const id = Number(parts[0] ?? "");
        const patch: Record<string, unknown> = {};
        for (const token of parts.slice(1)) {
          const eq = token.indexOf("=");
          if (eq < 0) {
            info(`memory: bad arg "${token}" (want field=value)`);
            return;
          }
          const field = token.slice(0, eq).replace(/-/g, "_");
          if (!["kind", "title", "content", "tags", "source", "pinned"].includes(field)) {
            info(`memory: bad field "${field}". use: kind, title, content, tags, source, pinned`);
            return;
          }
          const value = token.slice(eq + 1);
          patch[field] = field === "pinned" ? /^(1|true|yes|on)$/i.test(value) : value;
        }
        if (!Number.isInteger(id) || id <= 0 || !Object.keys(patch).length) {
          info("Usage: /memory set <id> field=value ...");
          return;
        }
        try {
          updateMemory(id, patch as never);
          memoryChanged("set", { id, fields: Object.keys(patch) });
          info(`Updated #${id}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "pin" || sub === "unpin") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info(`Usage: /memory ${sub} <id>`);
          return;
        }
        try {
          setPinned(id, sub === "pin");
          memoryChanged(sub, { id });
          info(`${sub === "pin" ? "Pinned" : "Unpinned"} #${id}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "del" || sub === "rm") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info("Usage: /memory del <id>");
          return;
        }
        if (!deleteMemory(id)) {
          info(`No memory #${id}.`);
          return;
        }
        memoryChanged("del", { id });
        info(`Deleted memory #${id}.`);
        return;
      }

      if (sub === "stats") {
        const s = memoryStats();
        info(
          [
            `memories: ${s.total}  pinned: ${s.pinned}`,
            ...Object.entries(s.byKind).map(([kind, n]) => `  ${kind.padEnd(11)} ${n}`),
            `last change: ${s.updated || "(never)"}`,
            `injection: ${config.memoryEnabled ? "on" : "off"} (budget ${config.memoryMaxChars} chars)`,
            `db: ${MEMORY_DB_PATH}`,
            `md: ${MEMORY_MD_PATH}`,
          ].join("\n"),
        );
        return;
      }

      if (sub === "path") {
        const paths = memoryPaths();
        info(`Memory db:  ${paths.db}\nMemory md:  ${paths.md} (generated, do not hand-edit)`);
        return;
      }

      if (sub === "export" || sub === "sync") {
        syncMemoryMd();
        logAction("memory_export", { md: MEMORY_MD_PATH });
        info(`Regenerated ${MEMORY_MD_PATH} from ${MEMORY_DB_PATH}.`);
        return;
      }

      if (sub === "on" || sub === "off") {
        config.memoryEnabled = sub === "on";
        saveConfig(config);
        applySystemPrompt(state, true);
        saveCurrentSession();
        logAction("memory_toggle", { enabled: config.memoryEnabled });
        info(`Cross-session memory injection ${sub === "on" ? "enabled" : "disabled"}.`);
        return;
      }

      if (sub === "limit") {
        const n = parseNonNegativeInt(arg);
        if (n === null) {
          info(`Current memory injection budget: ${config.memoryMaxChars} characters.`);
        } else {
          config.memoryMaxChars = n;
          saveConfig(config);
          applySystemPrompt(state, true);
          saveCurrentSession();
          info(`Memory injection budget set to ${n} characters.`);
        }
        return;
      }

      info(usage);
      return;
    }

    case "guard":
      info(
        [
          `max steps:           ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`,
          `max tool calls:      ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`,
          `max repeated calls:  ${config.maxRepeatedCalls}`,
          `context reserve:     ${config.contextReserve}`,
          `max tool chars:      ${config.maxToolOutputChars}`,
          `provider retries:    ${config.maxRetries}`,
          `compact trigger:     ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens`,
          `compact keep:        ${config.compactKeepTokens} tokens`,
          `compact instructions: ${config.compactInstructions}`,
          `reasoning context:   ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display:   ${config.showReasoning ? "show" : "hide"}`,
          `shell mode:          ${config.shellMode}`,
          `workspace:           ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
        ].join("\n"),
      );
      return;

    case "visionprompt": {
      // The instruction appended to image reads when vision is on. Unlike
      // the system prompt it is not frozen: it lands on the NEXT image read.
      if (!rest) {
        info(`Current vision prompt: ${config.visionPrompt || "(built-in overview/crop wording)"}`);
      } else if (rest.trim().toLowerCase() === "reset") {
        config.visionPrompt = "";
        saveConfig(config);
        info("Vision prompt reset to the built-in wording.");
      } else {
        config.visionPrompt = rest.trim();
        saveConfig(config);
        info("Vision prompt updated. Applies to the next image read.");
      }
      return;
    }

    case "soul":
      if (state.cucodeMode !== "chat") {
        info("Usage: /soul <text>  (chat mode only)");
        return;
      }
    // Fall through: /system edits the active persona's SOUL.md in chat mode.
    case "system":
      if (state.cucodeMode === "chat") {
        const profile = state.persona ? getPersona(state.persona) : null;
        if (!profile) {
          info("No active persona. Use /nick:<name> first.");
          return;
        }
        if (!rest) {
          info(`SOUL.md for ${profile.name}: ${profile.path}\n${profile.soul || "(empty)"}`);
        } else {
          updatePersonaSoul(profile.name, rest);
          state.memoryBlockIds = null;
          applySystemPrompt(state, true);
          saveCurrentSession(state);
          info(`SOUL.md updated for persona "${profile.name}".`);
        }
        return;
      }
      if (!rest) {
        info(`Current system prompt: ${config.systemPrompt}`);
      } else {
        config.systemPrompt = rest;
        applySystemPrompt(state, true);
        saveConfig(config);
        info("System prompt updated.");
      }
      return;

    case "stats":
      state.statsPopup = true;
      drawNow();
      return;

    case "status":
      info(
        [
          `model:      ${config.model}`,
          `provider:   ${config.providerUrl}`,
          `shell:      ${config.shell === "bash" ? "bash (Git Bash)" : "pwsh"}`,
          `max ctx:    ${config.maxContext.toLocaleString("en-US")}`,
          `used ctx:   ${state.tokensUsed.toLocaleString("en-US")}`,
          `tok/s:      ${state.speedSession === null ? "—" : state.speedSession.toFixed(1)} session · ${state.speed === null ? "—" : state.speed.toFixed(1)} request · ${state.speedLive === null ? "—" : state.speedLive.toFixed(1)} live`,
          `generated:  ${state.genTokensTotal.toLocaleString("en-US")} tokens in ${(state.inferMsTotal / 1000).toFixed(1)}s of inference`,
          `prefill:    ${state.prefillSpeed === null ? "—" : `${state.prefillSpeed.toFixed(0)} tok/s`}`,
          `reasoning ctx: ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display: ${config.showReasoning ? "show" : "hide"}`,
          `thinking level: ${config.thinkingLevel}`,
          `shell mode: ${config.shellMode}`,
          `agent mode: ${state.mode} (${state.mode === "plan" ? "read-only" : "read-write"})`,
          `max steps: ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`,
          `max tool calls: ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`,
          `max repeats: ${config.maxRepeatedCalls}`,
          `reserve: ${config.contextReserve}`,
          `tool chars: ${config.maxToolOutputChars}`,
          `retries: ${config.maxRetries}`,
          `compact trigger: ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens`,
          `compact keep: ${config.compactKeepTokens}`,
          `workspace: ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
          `memory: ${config.memoryEnabled ? "on" : "off"} (${countMemories()} entries, ${config.memoryMaxChars} chars)`,
          `tools off: ${BUILTIN_TOOL_NAMES.filter((name) => !toolEnabled(config, name)).join(", ") || "none"}`,
          `settings:  ${config.settingsScope === "local" ? "local (this folder)" : "global"} -> ${settingsFileFor(config)}`,
          `  global layer:  ${CONFIG_FILE}${existsSync(CONFIG_FILE) ? "" : " (absent)"}`,
          `  project layer: ${projectConfigFile()}${existsSync(projectConfigFile()) ? "" : " (absent)"}`,
        ].join("\n"),
      );
      return;

    case "tools":
      info(allToolDefinitions(state.mode).map((tool) => `  ${tool.function.name} — ${tool.function.description}`).join("\n"));
      return;

    default:
      info(`Unknown command "${command}". Use /help.`);
  }
}
