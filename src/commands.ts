// The slash-command surface: every /command handler the composer can
// type, from /help and /model to /reload and /sessions. Carved from
// main.ts in the main-split refactor, verbatim; setConfig is the single
// seam (the /reload handler writes main's live config binding).

import { parseNonNegativeInt, parsePositiveInt, recoverQueuedMessage } from "./dispatch";
import { applySystemPrompt, applySystemPromptAfterReload, ensureModeNote, logAction, memoryChanged, memorySavedThisSession, restoreCompactSnapshot, saveCurrentSession, startNewSession, state, switchInstanceMode, switchMode, switchPersona, syncMemoryStore, systemPromptText, tabs } from "./sessions";
import { invokePluginHook, pluginCommandsFor, pluginCompaction, surfaceFor } from "./surfaces";
import { pluginInfos, pluginListText, reloadPlugins } from "./plugins";
import { normalizeCucodeMode } from "./mode";
import { CHAT_SLASH_COMMANDS, SLASH_COMMANDS } from "./helptext";
import { ARCHETYPES, archetypeById, createPersona, getPersona, listPersonas, normalizeArchetype, normalizePersonaMemoryScope, normalizePersonaName, personaMemoryScope, setPersonaMemoryScope, updatePersonaSoul, type PersonaMemoryScope } from "./plugins/personaProfiles";
import { estimateContextTokens, systemMessage } from "./api";
import { existsSync } from "node:fs";
import { CONFIG_FILE, configFileProblem, loadConfig, projectConfigFile, saveConfig, settingsFileFor, toolEnabled } from "./config";
import { BUILTIN_TOOL_NAMES, TOOL_DEFINITIONS } from "./tools";
import { MEMORY_DB_PATH, MEMORY_KINDS, MEMORY_MD_PATH, activeMemories, activeStore, addMemory, countMemories, deleteMemory, getMemory, inactiveMemories, listMemories, memoryEvents, memoryIndexReport, memoryPaths, memoryReview, memorySchemaVersion, memoryStats, noteMemory, parseMemoryArgs, renderMemoryBlock, searchMemories, setMemorySource, setPinned, setStale, syncMemoryMd, updateMemory } from "./memory";
import { allToolDefinitions, openMemoryManager, openMenu } from "./menu";
import { chooseCucodeMode, openJumpPopup, openPersonaPick, resumeSession, setFileIndex } from "./pickers";
import { clearProviderSelection } from "./providerProfiles";
import { bumpTranscript, addEntry, drawNow, rows } from "./render";
import { clearSessionEntries, readAllSessions, sessionFilePath, sessionLogLines, sessionLogPath, sessionsForMode } from "./session";
import { startDeferredStartupDetection, thinkingAllowedValues, thinkingCapabilities } from "./telemetry";
import { displayWidth, setAmbiguousWide, stripControls } from "./text";
import { applyMouseCapture, config, info, quit, setConfig, type AppState } from "./main";


function currentMemoryPersona(): string {
  const surface = surfaceFor(state.cucodeMode);
  return surface?.memoryPersona?.(state) ?? "";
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

/** Rebuild prompts and normalize mode ids after plugins are activated/removed. */
function reconcileSurfacesAfterPluginReload(): void {
  for (const tab of tabs) {
    tab.cucodeMode = normalizeCucodeMode(tab.cucodeMode);
    applySystemPromptAfterReload(tab);
    tab.tokensUsed = estimateContextTokens(tab.messages);
  }
  state.cucodeMode = normalizeCucodeMode(state.cucodeMode);
  drawNow();
}

const PLUGIN_USAGE =
  "Usage: /plugins [list] · /plugins reload · /plugins enable <id> · /plugins disable <id>\n" +
  "Plugins are managed by id from the config menu's Plugins tab too.";

export function runMemoryCommand(rest: string, state: AppState): void {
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
        "  review [days]         active records never retrieved and unchanged for days+",
        '  replace <id> "<text>"  retire a fact; it stays on disk for audit',
        "  stats | path | export regenerate MEMORY.md",
        "  on | off              include memory in the system prompt",
        "  local | global        coding memory: this folder's db, or the shared one",
        "  limit <chars>         injection budget",
      ].join("\n");

    if (sub === "local" || sub === "global") {
      // Surfaces that own their memory namespace refuse this switch; the
      // hint says where the store is actually chosen.
      const surface = surfaceFor(state.cucodeMode);
      if (surface?.memoryScopeSwitch === false) {
        info(surface.memoryScopeHint?.(sub) ?? `${surface.label} keeps memory with its own namespace.`);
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
      const chat = surfaceFor(state.cucodeMode)?.chatMode ?? false;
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
      const s = memoryStats(memoryPersona);
      info(
        [
          `memories: ${s.total}  pinned: ${s.pinned}  active: ${s.active}`,
          ...Object.entries(s.byKind).map(([kind, n]) => `  ${kind.padEnd(11)} ${n}`),
          `retrieved: ${s.hits} hit(s)  never retrieved: ${s.neverRetrieved}`,
          ...Object.entries(s.topics).map(([topic, n]) => `  topic ${topic.padEnd(18)} ${n}`),
          `last change: ${s.updated || "(never)"}`,
          `injection: ${config.memoryEnabled ? "on" : "off"} (budget ${config.memoryMaxChars} chars)`,
          `db: ${MEMORY_DB_PATH}`,
          `md: ${MEMORY_MD_PATH}`,
        ].join("\n"),
      );
      return;
    }

    if (sub === "review") {
      const days = Number(arg) > 0 ? Number(arg) : 90;
      const rows = memoryReview(days, memoryPersona);
      info(
        rows.length
          ? [
            `${rows.length} active record(s) never retrieved and unchanged for ${days}+ days:`,
            ...rows
              .slice(0, 30)
              .map(
                (r) =>
                  `  #${String(r.id).padEnd(4)} ${r.kind.padEnd(11)} ${(r.summary || r.content).replace(/\s+/g, " ").slice(0, 90)}`,
              ),
            rows.length > 30 ? `  … ${rows.length - 30} more …` : "",
            "  /memory stale <id> sets one aside, /memory del <id> removes it",
          ]
            .filter(Boolean)
            .join("\n")
          : `No active record has gone unretrieved for ${days}+ days.`,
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

export function handleSlash(line: string): void {
  const body = line.slice(1);
  const command = body.split(/\s+/)[0] ?? "";
  const rest = body.slice(command.length).trim();
  const surface = surfaceFor(state.cucodeMode);
  const pluginCommands = pluginCommandsFor(state.cucodeMode);
  const allowed = new Set([
    ...(surface?.commands ?? SLASH_COMMANDS),
    ...pluginCommands.map((command) => command.name),
  ]);
  const colon = /^([a-z0-9_-]+):([\s\S]*)$/i.exec(body);
  if (colon) {
    const name = colon[1].toLowerCase();
    const pluginCommand = pluginCommands.find((candidate) => candidate.name.toLowerCase() === name);
    if (pluginCommand) {
      const handled = pluginCommand.handler(":" + colon[2], state, { config, cwd: process.cwd(), state });
      if (handled) return;
    }
    if (name === "nick") {
      handlePersonaNick(colon[2].trim());
      return;
    }
  }
  const lower = command.toLowerCase();
  const pluginCommand = pluginCommands.find((candidate) => candidate.name.toLowerCase() === lower);
  if (pluginCommand) {
    const handled = pluginCommand.handler(rest, state, { config, cwd: process.cwd(), state });
    if (handled) return;
  }
  if (!allowed.has(lower)) {
    info(`Command "/${command}" is not available on ${surface?.label ?? state.cucodeMode}. Use /help.`);
    return;
  }

  switch (command) {
    case "help":
      if (surface?.helpText) {
        info(surface.helpText);
        return;
      }
      const coreHelp = [
        "Commands:",
        "  /help              show this help",
        "  /quit, /exit       leave cucode",
        "  /clear             reset the conversation",
        "  /config            open the config menu (same as ESC)",
        "  /reload            reload config and settings from disk/environment",
        "  /plugins [list|reload|enable <id>|disable <id>]  list or toggle installed plugins",
        "  /url <url>         set the provider base URL",
        "  /key <key|clear>   set or clear the API key",
        "  /shell <bash|pwsh> set the tool shell",
        "  /maxctx <n>        set the maximum context size",
        "  /reasoning include|exclude  include or exclude reasoning in context",
        "  /think show|hide    show or hide reasoning in the transcript",
        "  /thinking [level]  show or set provider thinking level (auto, none, detected levels); Tab opens the level browser",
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
        "  /jump            pick a user message and jump to it in the transcript",
        "  /queue [recover|clear]  show, recover, or clear queued messages",
        "  /sessions           list saved sessions",
        "  /resume [id|name|last]  resume a session in a tab; no arg opens a picker, or launch: cucode --resume [id] / -r",
        "  /new [name]         open a new session tab (others stay open)",
        "  /save               save the current session",
        "  /session [show|name <name>|log [n]]  inspect, rename, or log current session",
        "  /guard             show guard settings",
        "  /system <text>     set the system prompt",
        "  /status            show current settings",
        "  /tools             list tools",
        "",
        "Use @path (or @\"path with spaces\") to attach a file to the prompt.",
        "@ opens a file-match popup; Up/Down choose, Enter inserts+sends, Tab inserts, Esc closes.",
        "Tab completes the current / command; repeated Tabs cycle matches; colon commands use completion providers.",
        "Tabs: the header lists open sessions and shell subtasks (labelled by task); click a session tab to switch, click a subtask tab to read its output pane (Esc or a session tab closes it), click × to close (kills a running subtask).",
        "Backspace deletes left of the cursor; Delete deletes right of the cursor.",
        "Keys: ESC config · ESC ESC interrupt stream · Enter send/queue · Shift+Enter newline · ←/→ cursor · Ctrl+←/→ words · ↑/↓ history · PgUp/PgDn scroll · Home/End top/bottom · mouse wheel scroll · LMB drag selects, RMB copies (click or drag) · Ctrl-R recover queued · Ctrl-C interrupt/quit · Ctrl-D quit · next-steps popup: click / ↑↓ / Enter / Esc",
      ];
      const mentioned = new Set(
        coreHelp
          .map((line) => /^\s*\/([a-z0-9_-]+)/.exec(line)?.[1]?.toLowerCase())
          .filter((name): name is string => Boolean(name)),
      );
      const pluginHelp = pluginCommandsFor(state.cucodeMode)
        .filter((command) => !mentioned.has(command.name.toLowerCase()))
        .map((command) => `  /${command.name}  ${command.description}`);
      const footerAt = coreHelp.indexOf("");
      info([
        ...coreHelp.slice(0, footerAt),
        ...pluginHelp,
        ...coreHelp.slice(footerAt),
      ].join("\n"));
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
      state.messages = [systemMessage(systemPromptText(state))];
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
      void reloadPlugins(process.cwd())
        .then(() => {
          reconcileSurfacesAfterPluginReload();
          invokePluginHook("configReload", { state, configFile: CONFIG_FILE });
          // Show the reload report first, then let the deferred provider
          // detection start on a later tick: its status note can overwrite
          // this row in the same terminal batch if the probe lands quickly.
          info("Reloaded config and settings from disk/environment. Session kept alive.");
          setTimeout(() => void startDeferredStartupDetection(true), 600);
        })
        .catch((error) => info(`Reload failed: ${(error as Error).message}`));
      return;
    }

    case "plugins": {
      const parts = rest.split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "").toLowerCase();
      const arg = parts.slice(1).join(" ").trim();
      if (!sub || sub === "list") {
        info(pluginListText(process.cwd()));
        return;
      }
      if (sub === "reload") {
        void reloadPlugins(process.cwd())
          .then(() => {
            reconcileSurfacesAfterPluginReload();
            invokePluginHook("configReload", { state, configFile: CONFIG_FILE });
            info(`Plugins reloaded.\n${pluginListText(process.cwd())}`);
          })
          .catch((error) => info(`Plugins reload failed: ${(error as Error).message}`));
        return;
      }
      if (sub === "enable" || sub === "disable") {
        if (!arg) {
          info(PLUGIN_USAGE);
          return;
        }
        const wanted = arg.toLowerCase();
        const plugin = pluginInfos(process.cwd()).find((entry) => entry.id.toLowerCase() === wanted);
        if (!plugin) {
          info(`Unknown plugin "${arg}". Installed ids: ${pluginInfos(process.cwd()).map((entry) => entry.id).join(", ") || "(none)"}`);
          return;
        }
        config.pluginStates[plugin.id] = sub === "enable";
        saveConfig(config);
        void reloadPlugins(process.cwd())
          .then(() => {
            reconcileSurfacesAfterPluginReload();
            invokePluginHook("configReload", { state, configFile: CONFIG_FILE });
            info(`Plugin ${plugin.id} ${sub === "enable" ? "enabled" : "disabled"}.\n${pluginListText(process.cwd())}`);
          })
          .catch((error) => info(`Plugin reload failed: ${(error as Error).message}`));
        return;
      }
      info(PLUGIN_USAGE);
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
      const surface = surfaceFor(state.cucodeMode);
      const knob = surface?.reasoningKnob ?? "showReasoning";
      const label = surface?.reasoningLabel ?? state.cucodeMode;
      const visible = knob === "chatShowReasoning" ? config.chatShowReasoning : config.showReasoning;
      if (!rest) {
        info(`Reasoning display (${label}): ${visible ? "show" : "hide"}`);
      } else if (rest === "show" || rest === "hide") {
        if (knob === "chatShowReasoning") config.chatShowReasoning = rest === "show";
        else config.showReasoning = rest === "show";
        saveConfig(config);
        info(`Reasoning is now ${rest} in the ${label} transcript.`);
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
              ? `Provider budgets: ${budgets || "none"}${caps.defaultBudget !== null ? `; default=${caps.defaultBudget}` : ""}${caps.defaultLevel ? `; engine default=${caps.defaultLevel}` : ""}`
              : "Provider thinking capabilities not detected yet.",
            "Tab on /thinking opens the level browser: the list with what each level does.",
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
      if (surfaceFor(state.cucodeMode)?.chatMode) {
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

    case "guard": {
      const compaction = pluginCompaction();
      info(
        [
          `max steps:           ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`,
          `max tool calls:      ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`,
          `max repeated calls:  ${config.maxRepeatedCalls}`,
          `context reserve:     ${config.contextReserve}`,
          `max tool chars:      ${config.maxToolOutputChars}`,
          `provider retries:    ${config.maxRetries}`,
          ...(compaction
            ? [
                `compact trigger:     ${compaction.triggerTokens(config).toLocaleString("en-US")} tokens`,
                `compact keep:        ${config.compactKeepTokens} tokens`,
                `compact instructions: ${config.compactInstructions}`,
              ]
            : []),
          `reasoning context:   ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display:   ${config.showReasoning ? "show" : "hide"}`,
          `shell mode:          ${config.shellMode}`,
          `workspace:           ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
        ].join("\n"),
      );
      return;
    }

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
      if (surface?.editPrompt) {
        surface.editPrompt(state, rest, "soul");
        return;
      }
      info("Usage: /soul <text>  (chat mode only)");
      return;

    case "system":
      if (surface?.editPrompt) {
        surface.editPrompt(state, rest, "system");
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

    case "status": {
      const compaction = pluginCompaction();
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
          ...(compaction
            ? [
                `compact trigger: ${compaction.triggerTokens(config).toLocaleString("en-US")} tokens`,
                `compact keep: ${config.compactKeepTokens}`,
              ]
            : []),
          `workspace: ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
          `memory: ${config.memoryEnabled ? "on" : "off"} (${countMemories()} entries, ${config.memoryMaxChars} chars)`,
          `tools off: ${BUILTIN_TOOL_NAMES.filter((name) => !toolEnabled(config, name)).join(", ") || "none"}`,
          `settings:  ${config.settingsScope === "local" ? "local (this folder)" : "global"} -> ${settingsFileFor(config)}`,
          `  global layer:  ${CONFIG_FILE}${existsSync(CONFIG_FILE) ? "" : " (absent)"}`,
          `  project layer: ${projectConfigFile()}${existsSync(projectConfigFile()) ? "" : " (absent)"}`,
        ].join("\n"),
      );
      return;
    }

    case "tools":
      info(allToolDefinitions(state.mode).map((tool) => `  ${tool.function.name} — ${tool.function.description}`).join("\n"));
      return;

    default:
      info(`Unknown command "${command}". Use /help.`);
  }
}
