// Agent mode: plan (read-only) and build (read-write). Mode lives per tab and
// persists with the session record. Switching never touches the head system
// prompt — that is the provider's cached prefix — and instead rides to the
// model as a system message appended at the end of the conversation, the same
// pattern the mid-session tool switches use (see applySavedSettingsPrompt).

import type { ChatMessage } from "./api";
import { normalizeSurfaceId, surfaceFor } from "./surfaces";

export type AgentMode = "plan" | "build";

/** The top-level cucode surface id. Core code is "code"; plugins add others. */
export type CucodeMode = string;

export const AGENT_MODES: readonly AgentMode[] = ["plan", "build"];

export function normalizeCucodeMode(value: unknown): CucodeMode {
  return normalizeSurfaceId(value);
}

/** Built-in tools that write: unavailable while plan mode is active. */
export const WRITE_TOOLS = new Set(["write_file", "edit_file", "shell"]);

export function isWriteTool(name: string): boolean {
  return WRITE_TOOLS.has(name);
}

/** Whether a built-in tool is offered in this mode (config switches still apply). */
export function modeAllowsTool(mode: AgentMode, name: string): boolean {
  return mode === "build" || !WRITE_TOOLS.has(name);
}

/** Marker carried by the tail system message that announces a mode switch. */
export const MODE_NOTE = "Mode changed this session:";

/** The tail system note for a mode, worded so the model knows what it can do. */
export function modeSwitchNote(mode: AgentMode): string {
  return mode === "plan"
    ? `${MODE_NOTE} plan mode is active — read-only. write_file, edit_file and shell are unavailable; read_file, glob, grep, remember, recall and skill remain. Do not plan around writing files; switch to build mode (/mode build, or click the PLAN indicator) when edits are needed.`
    : `${MODE_NOTE} build mode is active — read-write. write_file, edit_file and shell are available again.`;
}

/** What a write tool answers when called while plan mode is active. */
export function modeDisabledMessage(name: string, mode: AgentMode): string {
  return (
    `Tool "${name}" is unavailable in plan mode (read-only): write_file, edit_file and shell are off; ` +
    "read_file, glob, grep, remember, recall and skill remain. Switch to build mode (/mode build, or click the PLAN indicator) to write."
  );
}

/** The status-bar indicator text: distinct wording for each mode. */
export function modeIndicator(mode: AgentMode): string {
  return mode === "plan" ? "PLAN read-only" : "BUILD read-write";
}

/** Validate a persisted mode value; anything else falls back to build. */
export function normalizeMode(value: unknown): AgentMode {
  return value === "plan" ? "plan" : "build";
}

/**
 * Whether the thinking channel belongs on the surface at all.
 *
 * Code mode answers to `showReasoning`, the debugging knob. Chat mode has its
 * own (`chatShowReasoning`, off by default): a persona is a person the user is
 * talking to, and a `think ›` row above every answer hands back the AI mask the
 * SOUL.md just put on. Each surface keeps its own setting, so showing thinking
 * while debugging an agent does not expose a persona's monologue.
 */
export function reasoningVisibleFor(
  mode: CucodeMode,
  showReasoning: boolean,
  chatShowReasoning: boolean,
): boolean {
  const surface = surfaceFor(mode);
  return surface?.reasoningKnob === "chatShowReasoning" ? chatShowReasoning : showReasoning;
}

/**
 * Keep the tail mode note in sync with a mode without touching the head
 * system message. Build mode with no note ever appended is the default state
 * and needs nothing; plan mode always carries a note, and a stale note from an
 * earlier mode is replaced by the current one (a repeated switch replaces the
 * tail note instead of stacking another). Returns true when messages changed.
 */
export function ensureModeNoteMessages(messages: ChatMessage[], mode: AgentMode): boolean {
  const desired = modeSwitchNote(mode);
  const latest = [...messages]
    .reverse()
    .find((message) => message.role === "system" && String(message.content).startsWith(MODE_NOTE));
  if (mode === "build" && !latest) return false;
  if (latest && String(latest.content) === desired) return false;
  const last = messages[messages.length - 1];
  if (last && last.role === "system" && String(last.content).startsWith(MODE_NOTE)) {
    messages[messages.length - 1] = { role: "system", content: desired };
  } else {
    messages.push({ role: "system", content: desired });
  }
  return true;
}
