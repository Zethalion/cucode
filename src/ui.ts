import type { ChatMessage } from "./api";
import { stripDSML } from "./dsml";
import { dsmlDialectFor, dsmlWireEnabled } from "./modelProfiles";
import type { MemoryRow } from "./memory";
import { redactSecrets } from "./redact";
import { highlightCodeLine, langForPath } from "./highlight";
import { charWidth, clusterWidth, displayToolArguments, displayWidth, graphemeClusters, stripControls } from "./text";
import { IMAGE_THUMB_H, IMAGE_THUMB_W, decodeKey, peekImage, renderHalfBlocks } from "./plugins/image";
import type { ImageCrop } from "./plugins/image";
import {
  imageMode,
  kittyMarker,
  placementFor,
  previewScale,
} from "./plugins/graphics";
import type { Config, DiffMode } from "./config";
import type { AppState } from "./main";
import { modeIndicator, reasoningVisibleFor, type AgentMode, type CucodeMode } from "./mode";
import { pluginStatusSegmentText, pluginStatusSegmentTexts, pluginTranscriptLines, startScreenSurfaces, surfaceFor } from "./surfaces";
import { speedSegmentText } from "./speed";
export { speedSegmentText } from "./speed";
import "./plugins";
import { ARCHETYPES, archetypeById, type PersonaPickState, type PersonaWizardState } from "./plugins/personaProfiles";
import type { DiffRow } from "./diff";

export type EntryKind = "user" | "assistant" | "reasoning" | "tool" | "error" | "info";

export interface Entry {
  kind: EntryKind;
  /**
   * Wall-clock stamp in epoch milliseconds, set at creation. The session
   * log persists the full date; the transcript renders only hh:mm:ss, in
   * the channel column on the row below the speaker name. Entries
   * predating stamps stay plain.
   */
  t?: number;
  text: string;
  fileRead?: boolean;
  /** Tool name shown in the collapsible box border (defaults to "read_file"). */
  toolName?: string;
  /** Source path behind a file-read box; picks the highlight language by extension. */
  filePath?: string;
  collapsed?: boolean;
  /** When set, the box renders a half-block truecolor preview of this image. */
  imagePath?: string;
  /** Structured line diff of a write/edit result, drawn per config.diffMode. */
  diff?: DiffRow[];
  /**
   * Internal entries that stay out of the transcript (empty assistant replies,
   * etc.). Memory operations use `memoryOp` instead so config.showMemoryOps can
   * reveal them.
   */
  hidden?: boolean;
  /**
   * Memory tool operation (`remember` / `recall`): its call and result entries.
   * Hidden by default; shown when config.showMemoryOps is on.
   */
  memoryOp?: boolean;
  /**
   * First visible row of a collapsed tool box's scrolling subwindow. Only a
   * streaming/generating box honors it; expanding ignores this offset and
   * shows the full wrapped output.
   */
  boxScroll?: number;
  /**
   * True while the box is still being filled by the stream (partial tool-call
   * arguments). Streaming boxes auto-follow their newest rows and accept a
   * mouse-wheel scroll inside the box; finished boxes show static top rows
   * and leave the wheel to the transcript.
   */
  streaming?: boolean;
}

export interface ClickRegion {
  start: number;
  end: number;
  entryIndex: number;
  /** Set on the status row's tok/s segment: clicking toggles live/avg. */
  speedToggle?: boolean;
  /** Set on the status row's mode segment: clicking toggles plan/build. */
  modeToggle?: boolean;
  /** Set on the chat status row's mode segment: clicking opens the persona chooser. */
  personaToggle?: boolean;
  /** Start-screen mode choice: 0 = code, 1 = chat. */
  startScreenChoice?: number;
  /** Start-screen persona choice: the i-th row of the open persona chooser. */
  startScreenPersona?: number;
  /** Set on the status row's ctx segment: clicking opens the stats window. */
  ctxStats?: boolean;
  /** True on the stats window's own rows: clicks inside stay inert. */
  statsBox?: boolean;
  /** Set on the job strip's "clear completed" chip: sweeps finished jobs. */
  jobClear?: boolean;
  /** Set on the status row's shell segment: clicking opens the shell picker. */
  shellPick?: boolean;
  /** Set on a shell-picker option row: clicking selects that shell. */
  shellPickOption?: number;
  /** Set on the status row's think segment: clicking opens the thinking-level picker. */
  thinkPick?: boolean;
  /** Set on a thinking-level picker option row: clicking selects that level. */
  thinkPickOption?: number;
  /** Click target: the i-th option row of an open ask_user popup. */
  askUserOption?: number;
  /** Set when the region belongs to a suggestion popup row, not a transcript entry. */
  suggestionIndex?: number;
  /** Slash-command typeahead hit region: index of the command row. */
  slashIndex?: number;
  /** Menu popup hit region: index of the submenu (group) this row belongs to. */
  menuGroup?: number;
  /** Field index within the group, or -1 when the row is the submenu tab strip. */
  menuField?: number;
  /** Resume-picker hit region: index of the session row this region selects. */
  sessionIndex?: number;
  /** Undo-picker hit region: index of the prompt-turn row this region selects. */
  undoIndex?: number;
  /** Model-picker hit region: index of the saved provider/model row. */
  modelIndex?: number;
  /** Jump-picker hit region: index of the user-message row. */
  jumpIndex?: number;
  /** Memory-manager hit region: index of the record row this region selects. */
  memoryIndex?: number;
  /** Memory-manager hit region: button action to run. */
  memoryAction?: "new" | "edit" | "del" | "pin" | "close";
  /** Header tab strip: index of the session tab this region switches to. */
  tabIndex?: number;
  /** Header tab strip: shell job id (body click focuses the job, the × on a
   * subtask tab kills a running one or closes a finished one). */
  jobId?: number;
  /** Header tab strip: subagent worker id (same body/× semantics as jobId). */
  workerId?: number;
  /** Header tab strip: session tab that owns a subtask (body click switches). */
  ownerIndex?: number;
  /** True when the region is the tab's × (close/kill), not its body. */
  tabClose?: boolean;
  /** Header strip buttons: "+" new session, or ◀/▶ tab-scroll. */
  headerAction?: "new" | "left" | "right" | "config";
  /** Second bar's Chat/Stats/Sys view selector. */
  sessionView?: string;
  /** Config menu: the region is a row's switch pill, not its name. */
  fieldSwitch?: boolean;
  /** Optional inclusive 1-based column range; rows without these are full-width. */
  xStart?: number;
  xEnd?: number;
}

export type MenuFieldKey =
  | "providerProfile"
  | "providerServer"
  | "providerUrl"
  | "apiKey"
  | "model"
  | "maxContext"
  | "reasoningInContext"
  | "shellMode"
  | "compactTriggerPercent"
  | "compactKeepTokens"
  | "compactInstructions"
  | "compactShowSummary"
  | "memoryEnabled"
  | "showMemoryOps"
  | "memoryScope"
  | "memoryMaxChars"
  | "chatMemoryPolicy"
  | "debugEnabled"
  | "debugRawSys"
  | "debugChannels"
  | "debugChannelState"
  | "ambiguousWide"
  | "diffMode"
  | "mcpState"
  | "mcpTool"
  | "mcpForm"
  | "mouseCapture"
  | "extendedSessionView"
  | "maxSteps"
  | "maxToolCalls"
  | "maxRepeatedCalls"
  | "contextReserve"
  | "maxToolOutputChars"
  | "maxRetries"
  | "temperature"
  | "topP"
  | "topK"
  | "minP"
  | "repeatPenalty"
  | "maxReasoningChars"
  | "showReasoning"
  | "chatShowReasoning"
  | "thinkingLevel"
  | "allowOutsideWorkspace"
  | "memoryManage"
  | "wheelScrollLines"
  | "shell"
  | "systemPrompt"
  | "userNick"
  | "imageVision"
  | "visionLowRes"
  | "visionOverviewPx"
  | "visionPrompt"
  | "skillsEnabled"
  | "projectDocsEnabled"
  | "skillsDir"
  | "skillState"
  | "toolState"
  | "pluginState"
  | "settingsScope"
  | "settingsFile"
  | "about"
  | (string & {});

export interface MenuField {
  key: MenuFieldKey;
  label: string;
  value: string;
  /** Info-only row (About panel): typing does not change it. */
  readonly?: boolean;
  /**
   * Clickable switch: the value is one of these choices, and Space or a
   * click cycles to the next one (the first entry renders as the "on"
   * state). Replaces free-text editing for booleans and small enums.
   */
  cycle?: string[];
  /** One-paragraph explanation shown in the popup's hint strip. */
  hint?: string;
  /**
   * The value is a number in [min, max]; with the row selected the mouse
   * wheel bumps it by `step` (default 1) per notch instead of moving the
   * selection. When `unlimited` is set the row also offers a no-cap state:
   * Space toggles the number against the word "unlimited" (saved as 0),
   * and `unlimited` is the number to restore when toggling back.
   */
  numeric?: { min: number; max: number; step?: number; unlimited?: number };
  /** Button row: Space or a click runs this instead of editing a value. */
  action?:
    | "memory"
    | "mcpAdd"
    | "mcpBack"
    | "mcpManageBack"
    | "mcpEditOne"
    | "mcpReconnectOne"
    | "mcpToolsOne"
    | "mcpDeleteOne"
    | "mcpFormSave"
    | "mcpFormBack"
    | (string & {});
  /**
   * Extra id the row's key needs beyond its label: the prefixed tool name for
   * an MCP tool switch, so the label can stay readable.
   */
  payload?: string;
}

export interface MenuGroup {
  name: string;
  fields: MenuField[];
}

export interface MenuState {
  open: boolean;
  groups: MenuGroup[];
  /** Index of the submenu (group) currently displayed. */
  groupIndex: number;
  /** Index of the selected field within the current group; -1 selects the submenu name bar. */
  index: number;
  notice: string;
}

/**
 * The MCP add/edit form the config menu's MCP tab shows in place of the
 * server list: transport-aware input rows (command + args for stdio,
 * url + headers for http). `editing` carries the server being edited, or
 * null for a new one; `values` is the full draft, including the fields the
 * current transport hides, and `rows` are its visible slice - typing edits
 * the rows, and each rebuild merges them back into `values`, so switching
 * the transport back and forth never throws away what was typed. Nothing is
 * written until "save server" runs.
 */
export interface McpFormValues {
  name: string;
  transport: string;
  command: string;
  args: string;
  url: string;
  headers: string;
  enabled: string;
}

export interface McpFormState {
  editing: string | null;
  values: McpFormValues;
  rows: MenuField[];
}

export interface FilePopupState {
  query: string;
  start: number;
  matches: string[];
  index: number;
}

/** The command typeahead shown while the composer contains a `/` token. */
export interface SlashPopupState {
  query: string;
  matches: string[];
  index: number;
}

/** One next-steps choice: a short title plus an optional explanation line. */
export interface SuggestionItem {
  title: string;
  detail: string;
}

export interface SuggestionPopupState {
  items: SuggestionItem[];
  index: number;
}

/** One row in the resume-session picker popup. */
export interface SessionPopupItem {
  id: string;
  name: string;
  /** Pre-formatted "YYYY-MM-DD HH:MM" taken from the record's updatedAt. */
  updated: string;
  model: string;
  /** Conversation turns in the snapshot (the system message is not counted). */
  messages: number;
  /** True for the session that is currently active. */
  current: boolean;
}

export interface SessionPopupState {
  items: SessionPopupItem[];
  index: number;
}

/** One row of the /undo history picker: a prompt turn to roll back to. */
export interface UndoPopupItem {
  /** 1-based turn number as shown on the row. */
  turn: number;
  /** hh:mm:ss of the turn, empty for turns predating clock stamps. */
  time: string;
  /** The prompt flattened to a single line for row display. */
  preview: string;
}

export interface UndoPopupState {
  items: UndoPopupItem[];
  index: number;
}

/** One saved provider/server/model choice in the /model picker. */
export interface ModelPopupItem {
  /** Saved profile id, or "manual" for the current unsaved connection. */
  profileId: string;
  /** Saved server id, empty for the manual connection. */
  serverId: string;
  /** Display names, kept separate from the stable ids used to apply a choice. */
  provider: string;
  server: string;
  url: string;
  model: string;
  /** True when this row is the live provider URL and model. */
  current: boolean;
}

export interface ModelPopupState {
  items: ModelPopupItem[];
  index: number;
}

/** One user-message row in the /jump picker. */
export interface JumpPopupItem extends UndoPopupItem {
  /** Absolute index in the session entry log. */
  entryIndex: number;
}

export interface JumpPopupState {
  items: JumpPopupItem[];
  index: number;
}

/**
 * Memory manager popup (over the config menu): browse, create, edit and
 * delete the records behind the remember/recall tools and /memory. The
 * three modes share one constant-size box so nothing jumps between them.
 */
export interface MemoryManagerState {
  mode: "list" | "view" | "edit";
  /** Snapshot of listMemories(); refreshed after every mutation. */
  records: MemoryRow[];
  /** Selected row in the list (also the record shown in view mode). */
  index: number;
  /** Transient feedback (saved / deleted / validation), replaces the hint. */
  notice: string;
  /** Record being edited; null while composing a new one. */
  editId: number | null;
  editKind: string;
  editTitle: string;
  editContent: string;
  editTags: string;
  editPinned: boolean;
  /** Focused edit field: 0 kind, 1 title, 2 content, 3 tags. */
  editField: number;
}

export interface ScreenState {
  cols: number;
  rows: number;
  config: Config;
  /** Agent mode shown in the status bar: plan (read-only) or build. */
  mode?: AgentMode;
  /** Top-level surface and active persona shown in the status bar. */
  cucodeMode?: CucodeMode;
  persona?: string | null;
  /** Fresh-launch mode chooser and the active new-persona wizard. */
  startScreen?: boolean;
  startScreenIndex?: number;
  /** Persona chooser, a stage of the start window (also reachable from /chat). */
  personaPick?: PersonaPickState | null;
  personaWizard?: PersonaWizardState | null;
  entries: Entry[];
  input: string;
  cursor: number;
  menu: MenuState | null;
  speed: number | null;
  /** Recent-window throughput (live mode); mirrors the speed worker. */
  speedLive?: number | null;
  /** Session-wide throughput (avg mode); mirrors the speed worker. */
  speedSession?: number | null;
  /** Which figure the status bar shows; toggled by clicking the readout. */
  speedMode?: "avg" | "live";
  /** Open tool-shell picker popup (from clicking the status shell segment). */
  shellPick?: { index: number } | null;
  /** Open thinking-level picker popup (from clicking the status think segment
   *  or Tab-completing `/thinking`). `descriptions`/`extended` come from the
   *  active model profile's card and drive the pink browser pane. */
  thinkPick?: {
    index: number;
    levels: readonly string[];
    defaultLevel?: string | null;
    descriptions?: Record<string, string>;
    extended?: readonly string[];
  } | null;
  usedTokens: number;
  streaming: boolean;
  /** Background shell jobs still running; drives the animated status spinner. */
  activeJobs?: number;
  scrollOffset: number;
  queueCount: number;
  /** Merged queued message shown as a strip above the input box. */
  queued?: string | null;
  /** Background shell jobs of the active tab: live monitor strip. Finished
   * ones stay listed (tab open) until the user closes their tab. */
  jobs?: { id: number; command: string; tail: string; elapsedS: number; done?: boolean; queued?: boolean }[];
  confirm: string | null;
  /** Answer suffix for the confirm box; defaults to " [y/N] ". Prompts with a
   *  third answer (a workspace-boundary write) carry their own. */
  confirmChoices?: string | null;
  /** Open ask_user popup: the model's question with numbered choices. */
  askUser?: { question: string; options: readonly string[]; index: number } | null;
  filePopup: FilePopupState | null;
  slashPopup?: SlashPopupState | null;
  suggestions: SuggestionPopupState | null;
  /**
   * Pre-rendered transcript (cached by the caller). When present, renderScreen
   * slices it instead of re-rendering every entry — this is what makes
   * scrolling O(viewport) instead of O(history).
   */
  transcript?: TranscriptRender;
  /** Transient notice (e.g. "Copied 42 characters") shown on the status row. */
  statusNote?: string | null;
  /** Overwrite mode (Insert key): the input cursor renders as a ▒ block. */
  overwrite?: boolean;
  /** Blink phase of the emulated overwrite cursor (false = cell hidden). */
  cursorBlinkOn?: boolean;
  /** Expanded image preview shown on top of the chat; any click or Esc closes it. */
  imagePopup?: { path: string; crop?: ImageCrop | null; zoom?: number } | null;
  /** Resume-session picker; centered over the chat like the config menu. */
  sessionPopup?: SessionPopupState | null;
  /** Saved provider/model picker opened by a bare /model. */
  modelPopup?: ModelPopupState | null;
  /** User-message picker opened by /jump. */
  jumpPopup?: JumpPopupState | null;
  undoPopup?: UndoPopupState | null;
  /**
   * Memory manager popup: layered over the config menu (which stays open
   * behind it), browsing / creating / editing / deleting memory records.
   */
  memoryPopup?: MemoryManagerState | null;
  /** System-prompt edit window, layered over the config menu. */
  promptEdit?: PromptEditorState | null;
  /** Session stats window rows (plain text); null when the window is closed. */
  statsRows?: string[] | null;
  /** Header tab strip: open sessions (and shell subtasks in legacy mode). */
  tabs?: TabInfo[];
  /** First visible tab when the strip overflows the width. */
  tabScroll?: number;
  /** Second bar: Chat, Stats, Sys and the active session's shell subtasks. */
  sessionTabs?: TabInfo[];
  /** First visible tab when the second strip overflows the width. */
  sessionTabScroll?: number;
}

const RESET = "\x1b[0m";

const ENTRY_COLOR: Record<EntryKind, string> = {
  user: "\x1b[96m",
  assistant: "\x1b[97m",
  reasoning: "\x1b[90m",
  tool: "\x1b[33m",
  error: "\x1b[31m",
  info: "\x1b[36m",
};

/** Every speaker label occupies this many cells before the " › " marker. */
const SPEAKER_WIDTH = 8;

/**
 * Build a speaker label: the name clipped or padded to exactly
 * SPEAKER_WIDTH cells, then the " › " marker. Keeps the transcript's
 * first column aligned no matter who speaks.
 */
export function speakerLabel(name: string): string {
  const clean = (name.trim() || "user").replace(/\s+/g, " ");
  const cell =
    displayWidth(clean) > SPEAKER_WIDTH
      ? truncatePlain(clean, SPEAKER_WIDTH)
      : clean.padEnd(SPEAKER_WIDTH);
  return `${cell} › `;
}


const ENTRY_LABEL: Record<EntryKind, string> = {
  user: speakerLabel("user"),
  assistant: speakerLabel("cucode"),
  reasoning: speakerLabel("think"),
  tool: speakerLabel("tool"),
  error: speakerLabel("err"),
  info: speakerLabel("info"),
};

/**
 * What the transcript is being drawn for. The renderer stays free of global
 * state, so the surface decides who is speaking and whether thinking is on:
 * in chat mode the assistant channel carries the persona's name, and a
 * persona's thinking stays off the screen unless `chatShowReasoning` says
 * otherwise. A bare `config` render (web export, tests) keeps the code-mode
 * look: "cucode" and `showReasoning`.
 */
export interface TranscriptView {
  /** Speaker label on the assistant channel. */
  assistantName: string;
  /** Draw reasoning entries at all? */
  showReasoning: boolean;
}

/** The view for a screen state, shared by the TUI, the shell smoke and tests. */
export function transcriptViewFor(state: ScreenState): TranscriptView {
  const mode = state.cucodeMode ?? "code";
  const surface = surfaceFor(mode);
  if (surface?.transcript) {
    const view = surface.transcript(state as unknown as AppState, state.config);
    return { assistantName: view.assistantName || "cucode", showReasoning: view.showReasoning };
  }
  return transcriptView(
    mode,
    state.persona ?? null,
    state.config.showReasoning,
    state.config.chatShowReasoning === true,
  );
}

/** The same view from its parts, for callers that hold an AppState, not a screen. */
export function transcriptView(
  mode: CucodeMode,
  persona: string | null,
  showReasoning: boolean,
  chatShowReasoning: boolean,
): TranscriptView {
  const surface = surfaceFor(mode);
  const name = surface?.chatMode ? (persona ?? "").trim() : "";
  return {
    assistantName: name || "cucode",
    showReasoning: reasoningVisibleFor(mode, showReasoning, chatShowReasoning),
  };
}

/** Label for an entry; the user row carries the /nick name, the assistant row
 *  the persona's name in chat mode. */
function entryLabel(kind: EntryKind, config: Config, view?: TranscriptView): string {
  if (kind === "user") return speakerLabel(config.userNick || "user");
  if (kind === "assistant") return speakerLabel(view?.assistantName || "cucode");
  return ENTRY_LABEL[kind];
}

/** Conversation kinds wear a wall clock; notes and errors stay bare. */
const CLOCKED_KINDS = new Set<EntryKind>(["user", "assistant", "reasoning", "tool"]);

/** hh:mm:ss local wall clock for a stamped entry; empty for unstamped. */
function entryClock(entry: Entry): string {
  return typeof entry.t === "number" && Number.isFinite(entry.t)
    ? new Date(entry.t).toTimeString().slice(0, 8)
    : "";
}

/** Box headers carry the clock as 'name · hh:mm:ss'; unstamped stay as-is. */
function boxClock(entry: Entry): string {
  const clock = entryClock(entry);
  return clock ? ` · ${clock}` : "";
}

export function truncatePlain(text: string, width: number): string {
  if (width <= 0) return "";
  if (displayWidth(text) <= width) return text;
  let out = "";
  let used = 0;
  const ellipsis = charWidth("…");
  for (const cluster of graphemeClusters(text)) {
    const cw = clusterWidth(cluster.text);
    if (used + cw > width - ellipsis) break; // leave room for the ellipsis
    out += cluster.text;
    used += cw;
  }
  return out + "…";
}

export interface ScrollbarInfo {
  col: number;
  top: number;
  height: number;
  thumbTop: number;
  thumbLen: number;
  total: number;
  area: number;
  start: number;
}

const ANSI_SEQ = /\x1b\[[0-9;]*[A-Za-z]/;
// Precompiled global twin for visibleLength: building a RegExp per call made
// every width measurement pay parse cost. replace() resets lastIndex itself,
// so the shared instance is safe.
const ANSI_SEQ_ALL = /\x1b\[[0-9;]*[A-Za-z]/g;

function visibleLength(text: string): number {
  return displayWidth(text.replace(ANSI_SEQ_ALL, ""));
}

/**
 * Split a styled string into pieces: whole grapheme clusters for content
 * (with their display width) and complete ANSI sequences for styling (zero
 * width). Wrapping and fitting consume these pieces, so a row never breaks
 * between the halves of an emoji, a ZWJ family, or an accented letter.
 */
function styledPieces(text: string): { text: string; width: number }[] {
  const pieces: { text: string; width: number }[] = [];
  const clusters = graphemeClusters(text);
  let ci = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\x1b") {
      const match = ANSI_SEQ.exec(text.slice(i));
      if (match && match.index === 0) {
        pieces.push({ text: match[0], width: 0 });
        i += match[0].length;
        continue;
      }
    }
    while (ci < clusters.length && clusters[ci].end <= i) ci += 1;
    if (ci >= clusters.length) break;
    const cluster = clusters[ci];
    pieces.push({ text: cluster.text, width: clusterWidth(cluster.text) });
    i = cluster.end;
  }
  return pieces;
}

/**
 * Build the escape sequence that replaces one screen row.
 *
 * The row is erased *before* the content is written and nothing is erased after.
 * Transcript rows are padded to the full terminal width because the scrollbar
 * occupies the last column, and a trailing `ESC[K` written from that last cell
 * erases the bar itself on terminals that keep the cursor at the margin
 * (xterm/mintty), or erases the following row on terminals that wrap immediately
 * (Windows Terminal/ConPTY). Either way the scrollbar blinks out.
 */
export function rowUpdate(row: number, line: string): string {
  return `\x1b[${row};1H\x1b[K${line}`;
}

function fitVisible(line: string, width: number): string {
  if (width <= 0) return "";
  const pieces = styledPieces(line);
  let out = "";
  let visible = 0;
  let index = 0;
  for (; index < pieces.length; index += 1) {
    if (visible >= width) break;
    const piece = pieces[index];
    if (visible + piece.width > width) break;
    out += piece.text;
    visible += piece.width;
  }
  if (index < pieces.length && pieces.slice(index).some((p) => p.width > 0)) out += RESET;
  return out + " ".repeat(width - visible);
}

function splitVisible(text: string, n: number): { head: string; rest: string } {
  let head = "";
  let rest = "";
  let visible = 0;
  let state = "";
  let split = false;
  for (const piece of styledPieces(text)) {
    if (piece.width === 0) {
      if (split) {
        rest += piece.text;
      } else {
        head += piece.text;
        state = piece.text === RESET ? "" : state + piece.text;
      }
      continue;
    }
    if (!split && visible + piece.width <= n) {
      head += piece.text;
      visible += piece.width;
      continue;
    }
    if (!split) {
      split = true;
      rest = state;
    }
    rest += piece.text;
  }
  return { head, rest };
}

function wrapText(text: string, width: number): string[] {
  const w = Math.max(1, width);
  const result: string[] = [];
  for (const raw of text.split("\n")) {
    if (visibleLength(raw) <= w) {
      result.push(raw);
      continue;
    }
    const tokens = raw.split(/(\s+)/).filter((token) => token.length > 0);
    let current = "";
    let currentLen = 0;
    for (const token of tokens) {
      const tokenLen = visibleLength(token);
      if (currentLen + tokenLen <= w) {
        current += token;
        currentLen += tokenLen;
      } else {
        if (current.trim().length > 0) {
          result.push(current.replace(/\s+$/, ""));
        }
        current = token;
        currentLen = tokenLen;
        while (currentLen > w) {
          const { head, rest } = splitVisible(current, w);
          result.push(head);
          current = rest;
          currentLen = visibleLength(rest);
        }
      }
    }
    if (current.trim().length > 0) {
      result.push(current.replace(/\s+$/, ""));
    }
  }
  return result;
}

/**
 * displayToolArguments lives in text.ts (the zero-import leaf, so tools.ts can
 * use it without dragging the render/plugin chain into its module evaluation);
 * ui re-exports it so existing importers keep resolving from here.
 */
export { displayToolArguments };

/**
 * Render a tool call for the transcript as `name(key="value", key=2)`.
 *
 * Parsing the JSON arguments lets string values print as plain readable text
 * (real line breaks, no \" and \n escape noise). When the model emits
 * malformed or non-object arguments we fall back to the raw JSON with its
 * newline escapes unescaped, so the display never hides what was sent.
 */
export function formatToolCall(name: string, redactedArgs: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(redactedArgs || "{}");
  } catch {
    return `${name}(${displayToolArguments(redactedArgs)})`;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return `${name}(${displayToolArguments(redactedArgs)})`;
  }
  const parts = Object.entries(parsed as Record<string, unknown>).map(([key, value]) => {
    if (typeof value === "string") return `${key}="${value}"`;
    return `${key}=${JSON.stringify(value)}`;
  });
  return `${name}(${parts.join(", ")})`;
}

/** A rectangle a selection may not leave: the floating stats window. */
export interface SelectionBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Drag-selection rectangle in 1-based screen coordinates. */
export interface ScreenSelection {
  anchor: { x: number; y: number };
  head: { x: number; y: number };
  /**
   * When set, the selection is imprisoned in this rectangle: both
   * endpoints are clamped into it before anything reads them, so the
   * highlight and the copied text of a window-internal drag stop at
   * the window edges no matter how far the mouse strays.
   */
  box?: SelectionBox;
}

interface SelSpan {
  top: number;
  bottom: number;
  topStart: number;
  bottomEnd: number;
  box?: SelectionBox;
}

function normalizeSelection(sel: ScreenSelection, width: number): SelSpan {
  let { anchor, head } = sel;
  const box = sel.box;
  if (box) {
    const clamp = (v: number, lo: number, hi: number): number =>
      Math.min(hi, Math.max(lo, v));
    anchor = {
      x: clamp(anchor.x, box.left, box.right),
      y: clamp(anchor.y, box.top, box.bottom),
    };
    head = {
      x: clamp(head.x, box.left, box.right),
      y: clamp(head.y, box.top, box.bottom),
    };
  }
  if (anchor.y > head.y || (anchor.y === head.y && anchor.x > head.x)) {
    [anchor, head] = [head, anchor];
  }
  return {
    top: Math.max(1, anchor.y),
    bottom: head.y,
    topStart: Math.max(1, anchor.x),
    bottomEnd: Math.min(width, head.x),
    box,
  };
}

/** Inclusive display-column span selected on a given 1-based screen row. */
function rowSpan(
  span: SelSpan,
  row: number,
  width: number,
): [number, number] | null {
  if (row < span.top || row > span.bottom) return null;
  if (span.box) {
    // Window-internal drag: every row spans the window instead of the
    // screen, the first and last additionally trimmed to the dragged
    // endpoints (already clamped into the box).
    if (span.top === span.bottom) return [span.topStart, span.bottomEnd];
    if (row === span.top) return [span.topStart, span.box.right];
    if (row === span.bottom) return [span.box.left, span.bottomEnd];
    return [span.box.left, span.box.right];
  }
  if (span.top === span.bottom) return [span.topStart, span.bottomEnd];
  if (row === span.top) return [span.topStart, width];
  if (row === span.bottom) return [1, span.bottomEnd];
  return [1, width];
}

const SGR_TOKEN = /\x1b\[[0-9;]*m/;

/**
 * Wrap one row's [start,end] display columns in inverse video. Existing SGR
 * sequences inside the span re-assert the inverse attribute, so a mid-line
 * color reset never drops the highlight.
 */
function invertRange(line: string, start: number, end: number): string {
  let out = "";
  let col = 0;
  let inSel = false;
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    if (!part) continue;
    if (SGR_TOKEN.test(part)) {
      out += part + (inSel ? "\x1b[7m" : "");
      continue;
    }
    for (const cluster of graphemeClusters(part)) {
      const c = col + 1;
      const selected = c >= start && c <= end;
      if (selected && !inSel) {
        out += "\x1b[7m";
        inSel = true;
      } else if (!selected && inSel) {
        out += "\x1b[27m";
        inSel = false;
      }
      out += cluster.text;
      col += clusterWidth(cluster.text);
    }
  }
  if (inSel) out += "\x1b[27m";
  return out;
}

/** Copy of the screen rows with the selection rectangle drawn inverse. */
export function applySelection(
  lines: string[],
  sel: ScreenSelection,
  width: number,
): string[] {
  const span = normalizeSelection(sel, width);
  const out = lines.slice();
  for (let row = span.top; row <= span.bottom; row += 1) {
    const i = row - 1;
    if (i < 0 || i >= out.length) continue;
    const cols = rowSpan(span, row, width);
    if (!cols || cols[1] < cols[0]) continue;
    out[i] = invertRange(out[i], cols[0], cols[1]);
  }
  return out;
}

/** Plain text of one row's [start,end] column span, right-trimmed. */
function rowText(line: string, start: number, end: number): string {
  const plain = line.replace(/\x1b\[[0-9;]*m/g, "");
  let out = "";
  let col = 0;
  for (const cluster of graphemeClusters(plain)) {
    const c = col + 1;
    if (c >= start && c <= end) out += cluster.text;
    col += clusterWidth(cluster.text);
  }
  return out.replace(/\s+$/, "");
}

/** Text inside the selection rectangle, rows joined with newlines. */
export function extractSelectedText(
  lines: string[],
  sel: ScreenSelection,
  width: number,
): string {
  const span = normalizeSelection(sel, width);
  const rows: string[] = [];
  for (let row = span.top; row <= span.bottom; row += 1) {
    const i = row - 1;
    if (i < 0 || i >= lines.length) continue;
    const cols = rowSpan(span, row, width);
    if (!cols) continue;
    rows.push(rowText(lines[i], cols[0], cols[1]));
  }
  while (rows.length && !rows[rows.length - 1]) rows.pop();
  return rows.join("\n");
}

const FILE_BOX_BORDER = "\x1b[90m";
// Collapsed tool boxes show at most eight output rows plus a header and a
// footer hint: the whole subwindow stays capped at ten rows high. Overflow
// scrolls inside the box with an inline scrollbar rather than flooding chat.
const FILE_BOX_MAX_LINES = 8;

// Text tool task boxes (read/write/edit/shell output) sit on a dark blue
// band instead of a lined border. Image boxes keep the border: the frame
// separates the preview from the chat and the pixels would fight the
// background.
const TOOL_BOX_BG = "\x1b[48;5;17m";
const TOOL_BOX_HEAD = "\x1b[1;97m";
const TOOL_BOX_HINT = "\x1b[38;5;81m";

// Left-edge accent bar per task family: green for reads (file/glob/grep),
// red for writes (write/edit), yellow for shell. The ▍ half block
// runs down column 0 of every band line, coloring the whole box edge.
const TOOL_ACCENTS: Record<string, string> = {
  read_file: "\x1b[92m",
  glob: "\x1b[92m",
  grep: "\x1b[92m",
  write_file: "\x1b[91m",
  edit_file: "\x1b[91m",
  shell: "\x1b[93m",
  compaction: "\x1b[96m",
};

function toolBoxAccent(toolName: string): string {
  return `${TOOL_ACCENTS[toolName] ?? "\x1b[90m"}▍\x1b[39m`;
}

/** Clip styled text to width, marking clipped content with a trailing ellipsis. */
function clipBandText(text: string, width: number): string {
  const w = Math.max(1, width);
  if (visibleLength(text) <= w) return fitVisible(text, w);
  // fitVisible already pads to w-1; the ellipsis occupies the last cell so
  // the row still fills the band width and a clipped line never looks cleanly
  // ended.
  return `${fitVisible(text, Math.max(1, w - 1))}${RESET}…`;
}

/** One band line: accent bar + configurable background, no borders. */
function toolBoxLine(text: string, width: number, accent = "", background = TOOL_BOX_BG): string {
  const inner = Math.max(1, width - 2 - (accent ? 1 : 0));
  const clipped = clipBandText(text, inner);
  const pad = Math.max(0, inner - visibleLength(clipped));
  // Highlighting ends with a full reset; re-arm the background after it so
  // the band survives inner escape codes.
  const body = clipped.replace(/\x1b\[0m/g, `\x1b[0m${background}`);
  return `${accent}${background} ${body}${" ".repeat(pad)} ${RESET}`;
}

/**
 * One content row of a collapsed scrolling box: the usual band line plus an
 * inline scrollbar column on its right edge (`█` thumb, `│` track).
 */
function toolBoxScrollLine(
  text: string,
  width: number,
  accent: string,
  thumb: boolean,
  background = TOOL_BOX_BG,
): string {
  // accent(1) + left space(1) + content + bar(1) + right space(1) = width.
  const inner = Math.max(1, width - 3 - (accent ? 1 : 0));
  const clipped = clipBandText(text, inner);
  const pad = Math.max(0, inner - visibleLength(clipped));
  const body = clipped.replace(/\x1b\[0m/g, `\x1b[0m${background}`);
  const bar = thumb ? `\x1b[97m█${background}` : `\x1b[90m│${background}`;
  return `${accent}${background} ${body}${" ".repeat(pad)}${bar} ${RESET}`;
}

function fileBoxTopBorder(label: string, width: number): string {
  const text = ` ${truncatePlain(label, width - 6)} `;
  const fill = Math.max(0, width - 3 - text.length);
  return `${FILE_BOX_BORDER}┌─${text}${"─".repeat(fill)}┐${RESET}`;
}

function fileBoxBottomBorder(label: string, width: number): string {
  // No hint (a box with nothing hidden): a plain unbroken border.
  if (!label) return `${FILE_BOX_BORDER}└${"─".repeat(Math.max(0, width - 2))}┘${RESET}`;
  const text = ` ${truncatePlain(label, width - 6)} `;
  const fill = Math.max(0, width - 3 - text.length);
  return `${FILE_BOX_BORDER}└─${text}${"─".repeat(fill)}┘${RESET}`;
}

function fileBoxContentLine(text: string, width: number): string {
  const innerWidth = width - 2;
  // fitVisible is ANSI-aware, so highlighted chunks keep their colors and
  // still fit the box exactly; padding after the chunk's reset is invisible.
  return `${FILE_BOX_BORDER}│${fitVisible(text, innerWidth)}${RESET}${FILE_BOX_BORDER}│${RESET}`;
}

function imageBaseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * The render-time DSML safety net is scoped to the DeepSeek dialect exactly
 * like the wire: with a native engine opted out, its own tool-call spellings
 * reach the screen whole instead of being stripped as foreign markup.
 */
function dsmlRenderText(text: string, config: Config): string {
  return dsmlWireEnabled(config.model) ? stripDSML(text, dsmlDialectFor(config.model)).text : text;
}

/**
 * Collapsed-box body rows: raw text rows plus diff rows rendered for the
 * configured layout. This mirrors renderFileReadEntry's body construction, so
 * the scroll range and the "more" count agree with what the box shows.
 */
function collapsedBoxParts(entry: Entry, width: number, config: Config): {
  rawLines: string[];
  diffRows: DiffRow[];
  renderedDiff: string[];
} {
  const cleaned = stripControls(redactSecrets(dsmlRenderText(entry.text, config), config));
  const rawLines = cleaned.split(/\r?\n/);
  const diffRows = entry.diff ?? [];
  const renderedDiff = diffRows.length
    ? renderDiffRows(diffRows, config.diffMode, Math.max(20, width) - 3)
    : [];
  return { rawLines, diffRows, renderedDiff };
}

/**
 * Largest starting row a streaming collapsed box's subwindow can show. Zero
 * means the box is finished, the output fits in the eight-row viewport, or it
 * does not scroll internally.
 */
export function collapsedBoxScrollMax(entry: Entry, width: number, config: Config): number {
  if (entry.streaming !== true || !entry.fileRead || entry.imagePath || entry.collapsed === false) {
    return 0;
  }
  const { rawLines, renderedDiff } = collapsedBoxParts(entry, width, config);
  return Math.max(0, rawLines.length + renderedDiff.length - FILE_BOX_MAX_LINES);
}

/**
 * Whether a tool box has anything the collapsed view does not show: lines
 * beyond the preview, or lines too wide for the box (clipped collapsed,
 * wrapped when expanded). Images always open a preview, and an expanded box
 * can always collapse again.
 */
export function boxHasMoreToSee(entry: Entry, width: number, config: Config): boolean {
  if (entry.imagePath || entry.collapsed === false) return true;
  if (!entry.fileRead) return false;
  const { rawLines, diffRows, renderedDiff } = collapsedBoxParts(entry, width, config);
  if (rawLines.length + renderedDiff.length > FILE_BOX_MAX_LINES) return true;
  // Band content is clipped at width - 3 (accent + one space each side).
  const limit = Math.max(20, width) - 3;
  if (rawLines.some((l) => displayWidth(l) > limit)) return true;
  // Merged diff lines clip when collapsed; side-by-side lines are built to
  // fit the box, so they never hide anything by width.
  return (
    config.diffMode === "merged" &&
    diffRows.some((r) => displayWidth(stripControls(r.text)) + 2 > limit)
  );
}

const DIFF_DEL = "\x1b[91m";
const DIFF_ADD = "\x1b[92m";
const DIFF_CTX = "\x1b[90m";
const DIFF_DIV = "\x1b[90m│\x1b[39m";

/** The line number a merged row shows: the old file for deletions, else new. */
function mergedRowNumber(r: DiffRow): number | undefined {
  return r.kind === "del" ? r.o : r.n ?? r.o;
}

/** Digits needed to number `rows` through `get`; 0 when no row carries one. */
function gutterWidthFor(rows: DiffRow[], get: (r: DiffRow) => number | undefined): number {
  let max = -1;
  for (const r of rows) max = Math.max(max, get(r) ?? -1);
  return max >= 0 ? String(max).length : 0;
}

/** Cells the merged layout spends on its line-number gutter (0 when unnumbered). */
function mergedGutterWidth(rows: DiffRow[]): number {
  return gutterWidthFor(rows, mergedRowNumber);
}

/** Right-aligned dim number cell (digits + a space); empty when width is 0. */
function numCell(v: number | undefined, w: number): string {
  if (w === 0) return "";
  return `${DIFF_CTX}${v === undefined ? " ".repeat(w) : String(v).padStart(w)} ${RESET}`;
}

/**
 * Style diff rows for the configured layout. Merged: one unified column with
 * red "- " / green "+ " lines. Side-by-side: old text left, new text right,
 * split by a dim divider; change blocks pad the shorter side with blanks.
 * Rows carrying line numbers (fresh edits) get a dim gutter: merged shows
 * the line number each row refers to (old file for "-", new file otherwise),
 * side-by-side prefixes the left column with the old number and the right
 * column with the new. Number-less rows (resumed old transcripts) draw as
 * before. Every line is built to fit `innerWidth` cells (side-by-side
 * truncates).
 */
function renderDiffRows(rows: DiffRow[], mode: DiffMode, innerWidth: number): string[] {
  if (mode !== "side-by-side") {
    const gW = mergedGutterWidth(rows);
    return rows.map((row) => {
      const text = stripControls(row.text);
      const head = numCell(mergedRowNumber(row), gW);
      if (row.kind === "del") return `${head}${DIFF_DEL}- ${text}${RESET}`;
      if (row.kind === "add") return `${head}${DIFF_ADD}+ ${text}${RESET}`;
      if (row.kind === "skip") return `${head}${DIFF_CTX}⋮${RESET}`;
      return `${head}${DIFF_CTX}  ${text}${RESET}`;
    });
  }

  const lG = gutterWidthFor(rows, (r) => (r.kind === "add" ? undefined : r.o));
  const rG = gutterWidthFor(rows, (r) => (r.kind === "del" ? undefined : r.n ?? r.o));
  const lPad = lG > 0 ? lG + 1 : 0;
  const rPad = rG > 0 ? rG + 1 : 0;
  const leftW = Math.max(lG > 0 ? 2 : 4, Math.floor((innerWidth - 1) / 2) - lPad);
  const leftTotal = leftW + lPad;
  const rightW = Math.max(rG > 0 ? 2 : 4, innerWidth - leftTotal - 1 - rPad);
  const rightTotal = rightW + rPad;
  const cell = (text: string, w: number, color: string): string => {
    const fit = fitVisible(color + stripControls(text), w);
    return fit + " ".repeat(Math.max(0, w - visibleLength(fit))) + RESET;
  };
  const pair = (left: string, right: string): string => `${left}${DIFF_DIV}${right}`;
  const out: string[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (row.kind === "ctx") {
      out.push(
        pair(
          numCell(row.o, lG) + cell(row.text, leftW, DIFF_CTX),
          numCell(row.n ?? row.o, rG) + cell(row.text, rightW, DIFF_CTX),
        ),
      );
      i += 1;
      continue;
    }
    if (row.kind === "skip") {
      out.push(
        pair(
          numCell(row.o, lG) + `${DIFF_CTX}⋮${RESET}${" ".repeat(Math.max(0, leftW - 1))}`,
          numCell(row.n ?? row.o, rG) + `${DIFF_CTX}⋮${RESET}${" ".repeat(Math.max(0, rightW - 1))}`,
        ),
      );
      i += 1;
      continue;
    }
    const dels: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (i < rows.length && rows[i].kind === "del") {
      dels.push(rows[i]);
      i += 1;
    }
    while (i < rows.length && rows[i].kind === "add") {
      adds.push(rows[i]);
      i += 1;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k += 1) {
      const d = dels[k];
      const a = adds[k];
      out.push(
        pair(
          d ? numCell(d.o, lG) + cell(d.text, leftW, DIFF_DEL) : " ".repeat(leftTotal),
          a ? numCell(a.n, rG) + cell(a.text, rightW, DIFF_ADD) : " ".repeat(rightTotal),
        ),
      );
    }
  }
  return out;
}

function renderFileReadEntry(entry: Entry, width: number, config: Config): string[] {
  const boxWidth = Math.max(20, width);
  const lines: string[] = [];

  // Image reads show a preview instead of text: native pixels through the
  // kitty/sixel protocol when the terminal paints them, half-block truecolor
  // otherwise. Both live inside the same box chrome.
  if (entry.imagePath) {
    const gfx = imageMode() !== "blocks";
    const s = previewScale();
    const tw = IMAGE_THUMB_W * s.w;
    const th = (IMAGE_THUMB_H / 2) * s.h;
    const img = peekImage(entry.imagePath, tw, th);
    const name = imageBaseName(entry.imagePath);
    // The preview well has a fixed height in every mode and every decode state:
    // IMAGE_THUMB_H / 2 is the thumbnail pixel budget expressed in CELL rows,
    // and the three renderers divide it identically (blocks packs 2px per row
    // into 32px, kitty 8px into 128px, sixel cellH into 16*cellH — 16 rows
    // each). Keeping the box that tall from its first frame is what makes
    // scrolling survive images: an async decode landing 16 lines taller in the
    // middle of a transcript reflows every line below it, so a wheel notch that
    // paged the image in at its loading height is followed, half a second later
    // and with no keypress, by everything under it jumping down. Fixed height
    // turns that reflow into a repaint of rows the layout already reserved.
    const well = IMAGE_THUMB_H / 2;
    if (!img) {
      lines.push(fileBoxTopBorder(`image · ${name}${boxClock(entry)}`, boxWidth));
      lines.push(fileBoxContentLine(`\x1b[90mloading preview…${RESET}`, boxWidth));
      for (let i = 1; i < well; i += 1) lines.push(fileBoxContentLine("", boxWidth));
      lines.push(fileBoxBottomBorder("LMB expand", boxWidth));
      return lines;
    }
    lines.push(fileBoxTopBorder(`image · ${name}${boxClock(entry)} · ${img.origW}×${img.origH}`, boxWidth));
    const place = gfx ? placementFor(decodeKey(entry.imagePath, tw, th)) : null;
    if (place) {
      // The image floats over the first place.rows of these cells; the text
      // under it must be blank, and the rest of the well stays blank with it.
      const inner = Math.max(1, boxWidth - 2);
      for (let i = 0; i < well; i += 1) {
        const content = (i === 0 ? kittyMarker(place) : "") + " ".repeat(place.cols);
        const pad = " ".repeat(Math.max(0, inner - place.cols));
        lines.push(`${FILE_BOX_BORDER}│${content}${pad}${RESET}${FILE_BOX_BORDER}│${RESET}`);
      }
    } else {
      const blocks = renderHalfBlocks(img).slice(0, well);
      for (let i = 0; i < well; i += 1) lines.push(fileBoxContentLine(blocks[i] ?? "", boxWidth));
    }
    lines.push(fileBoxBottomBorder("LMB expand", boxWidth));
    return lines;
  }

  const cleaned = stripControls(redactSecrets(dsmlRenderText(entry.text, config), config));
  const rawLines = cleaned.split(/\r?\n/);
  const collapsed = entry.collapsed ?? true;
  const name = entry.toolName ?? "read_file";
  const lang = langForPath(entry.filePath ?? "");
  const accent = toolBoxAccent(name);

  // Write/edit boxes append their diff rows after the summary line, styled
  // for the configured layout (merged or side-by-side).
  const diffRows = entry.diff ?? [];
  const body: string[] = rawLines.map((line) => highlightCodeLine(line, lang));
  if (diffRows.length) body.push(...renderDiffRows(diffRows, config.diffMode, boxWidth - 3));
  const added = diffRows.reduce((n, r) => n + (r.kind === "add" ? 1 : 0), 0);
  const removed = diffRows.reduce((n, r) => n + (r.kind === "del" ? 1 : 0), 0);
  const countLabel = diffRows.length
    ? `${DIFF_ADD}+${added}${RESET} ${DIFF_DEL}−${removed}${RESET}`
    : `${body.length} lines`;

  if (collapsed) {
    const visibleRows = FILE_BOX_MAX_LINES;
    const totalRows = body.length;
    const scrollable = totalRows > visibleRows;
    const streaming = entry.streaming === true;
    const maxStart = Math.max(0, totalRows - visibleRows);
    // Only a box still streaming/generating scrolls inside itself: it follows
    // the newest rows unless the user wheeled it up. A finished collapsed box
    // always shows its first rows and leaves wheel scrolling to the transcript.
    const start = streaming
      ? Math.min(maxStart, Math.max(0, entry.boxScroll ?? Number.MAX_SAFE_INTEGER))
      : 0;
    const shownCount = Math.min(visibleRows, totalRows);
    const shown = body.slice(start, start + shownCount);
    const hidden = Math.max(0, totalRows - visibleRows);
    // Collapsed lines are clipped to the box; expanded ones wrap. So even
    // with no hidden lines there is more to see when a line is too wide.
    const limit = boxWidth - 3;
    const clipped =
      rawLines.some((l) => displayWidth(l) > limit) ||
      (config.diffMode === "merged" &&
        diffRows.some((r) => displayWidth(stripControls(r.text)) + 2 > limit));
    lines.push(toolBoxLine(`${TOOL_BOX_HEAD}${name}${boxClock(entry)} · ${countLabel}\x1b[0m`, boxWidth, accent));
    if (scrollable && streaming) {
      // While the stream is still generating, the collapsed output lives in a
      // capped scrolling subwindow: the inline scrollbar and wheel over the box
      // move the window instead of scrolling the transcript or letting the box
      // grow past ten rows.
      const thumbLen = Math.max(1, Math.round((shownCount / totalRows) * shownCount));
      const thumbTop =
        maxStart > 0 ? Math.round((start / maxStart) * (shownCount - thumbLen)) : 0;
      for (let row = 0; row < shownCount; row += 1) {
        lines.push(
          toolBoxScrollLine(
            shown[row],
            boxWidth,
            accent,
            row >= thumbTop && row < thumbTop + thumbLen,
          ),
        );
      }
    } else {
      for (const line of shown) lines.push(toolBoxLine(line, boxWidth, accent));
    }
    const hintParts: string[] = [];
    // A finished box does not scroll inside; only a streaming box takes wheel
    // notches away from the transcript.
    if (scrollable && streaming) hintParts.push("wheel scroll");
    if (hidden > 0) hintParts.push(`LMB expand · ${hidden} more`);
    else if (clipped) hintParts.push("LMB expand");
    const hint = hintParts.join(" · ");
    if (hint) lines.push(toolBoxLine(`${TOOL_BOX_HINT}${hint}\x1b[0m`, boxWidth, accent));
    return lines;
  }

  lines.push(
    toolBoxLine(
      `${TOOL_BOX_HEAD}${name} · ${countLabel} · expanded\x1b[0m`,
      boxWidth,
      accent,
    ),
  );
  const innerWidth = boxWidth - 3;
  for (const styled of body) {
    const wrapped = wrapText(styled, innerWidth);
    for (const chunk of wrapped) {
      lines.push(toolBoxLine(chunk, boxWidth, accent));
    }
  }
  lines.push(toolBoxLine(`${TOOL_BOX_HINT}LMB collapse\x1b[0m`, boxWidth, accent));
  return lines;
}

const MD_BOLD = "\x1b[1m";
const MD_BOLD_OFF = "\x1b[22m";
const MD_ITALIC = "\x1b[3m";
const MD_ITALIC_OFF = "\x1b[23m";
const MD_STRIKE = "\x1b[9m";
const MD_STRIKE_OFF = "\x1b[29m";
const MD_CODE = "\x1b[33m";
const MD_HEADING = "\x1b[1;96m";
const MD_LINK = "\x1b[4;94m";
const MD_URL = "\x1b[90m";
const MD_BULLET = "\x1b[93m";
const MD_QUOTE = "\x1b[90m";

const INLINE_MD_RE =
  /`([^`\n]+)`|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|(?<!\*)\*([^*\n]+)\*(?!\*)|(?<![\w_])__([^_\n]+)__(?![\w_])|(?<![\w_])_([^_\n]+)_(?![\w_])|~~([^~\n]+)~~|\[([^\]\n]+)\]\(([^)\n]+)\)/g;

/**
 * Style the inside of a marker. `**`code`**` and `**bold with _italic_**` are
 * the shapes people actually write, and a renderer that stops at the outer pair
 * hands the user literal backticks sitting inside a bold run. Recursing is safe
 * because the inner text can no longer contain the markers that were just
 * consumed: the character classes exclude them, so every level strips at least
 * one pair and the walk terminates.
 *
 * The base passed down re-applies the outer style after each inner RESET, so a
 * code span inside bold comes back bold instead of leaking the row's colour.
 */
function styleInner(text: string, base: string): string {
  return /[`*_~]|\]\(/.test(text) ? styleInline(text, base) : text;
}

function styleInline(text: string, base: string): string {
  return text.replace(
    INLINE_MD_RE,
    (
      match,
      code,
      boldItalic,
      starBold,
      starItalic,
      underBold,
      underItalic,
      strike,
      linkText,
      linkUrl,
    ) => {
      if (code !== undefined) return `${MD_CODE}${code}${RESET}${base}`;
      if (boldItalic !== undefined) {
        const on = `${MD_BOLD}${MD_ITALIC}`;
        return `${on}${styleInner(boldItalic, `${base}${on}`)}${MD_ITALIC_OFF}${MD_BOLD_OFF}${base}`;
      }
      const bold = starBold ?? underBold;
      if (bold !== undefined) {
        return `${MD_BOLD}${styleInner(bold, `${base}${MD_BOLD}`)}${MD_BOLD_OFF}${base}`;
      }
      const italic = starItalic ?? underItalic;
      if (italic !== undefined) {
        return `${MD_ITALIC}${styleInner(italic, `${base}${MD_ITALIC}`)}${MD_ITALIC_OFF}${base}`;
      }
      if (strike !== undefined) {
        return `${MD_STRIKE}${styleInner(strike, `${base}${MD_STRIKE}`)}${MD_STRIKE_OFF}${base}`;
      }
      if (linkText !== undefined) {
        return `${MD_LINK}${linkText}${RESET}${base}${MD_URL}(${linkUrl})${RESET}${base}`;
      }
      return match;
    },
  );
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/** Parse a `|---|:--:|--:|` separator row into per-column alignments. */
function tableAlignments(line: string): ("left" | "center" | "right")[] | null {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  if (cells.length === 0) return null;
  const aligns: ("left" | "center" | "right")[] = [];
  for (const cell of cells) {
    const m = /^\s*(:?)-{1,}\s*(:?)\s*$/.exec(cell);
    if (!m) return null;
    aligns.push(m[1] && m[2] ? "center" : m[2] ? "right" : "left");
  }
  return aligns;
}

function padCell(styled: string, w: number, align: "left" | "center" | "right"): string {
  const fit = fitVisible(styled, w);
  if (align === "left") return fit;
  const content = fit.replace(/\s+$/, "");
  const gap = Math.max(0, w - visibleLength(content));
  if (align === "right") return " ".repeat(gap) + content;
  const left = Math.floor(gap / 2);
  return " ".repeat(left) + content + " ".repeat(gap - left);
}

function renderTable(
  header: string[],
  aligns: ("left" | "center" | "right")[],
  body: string[][],
  base: string,
  width: number,
): string[] {
  const cols = Math.max(header.length, aligns.length);
  const norm = (cells: string[]): string[] => {
    const row = cells.slice(0, cols);
    while (row.length < cols) row.push("");
    return row;
  };
  const headerCells = norm(header).map(
    (cell) => `${MD_BOLD}${styleInline(cell, MD_BOLD)}${MD_BOLD_OFF}`,
  );
  const bodyCells = body.map((row) => norm(row).map((cell) => styleInline(cell, base)));
  const widths: number[] = [];
  for (let c = 0; c < cols; c += 1) {
    let w = Math.max(3, visibleLength(headerCells[c]));
    for (const row of bodyCells) w = Math.max(w, visibleLength(row[c]));
    widths.push(w);
  }
  // Shrink the widest column until the framed table fits the content width.
  const total = (): number => widths.reduce((a, b) => a + b, 0) + 3 * cols + 1;
  while (total() > width) {
    let widest = 0;
    for (let c = 1; c < cols; c += 1) if (widths[c] > widths[widest]) widest = c;
    if (widths[widest] <= 3) break;
    widths[widest] -= 1;
  }
  const border = (left: string, mid: string, right: string): string =>
    `${MD_QUOTE}${left}${widths.map((w) => "─".repeat(w + 2)).join(mid)}${right}${RESET}`;
  const row = (cells: string[]): string =>
    `${MD_QUOTE}│${RESET}${cells
      .map((cell, c) => ` ${padCell(cell, widths[c], aligns[c] ?? "left")} ${MD_QUOTE}│${RESET}`)
      .join("")}`;
  const out: string[] = [border("┌", "┬", "┐"), row(headerCells), border("├", "┼", "┤")];
  for (const r of bodyCells) out.push(row(r));
  out.push(border("└", "┴", "┘"));
  return out;
}

function renderMarkdown(text: string, base: string, width: number): string[] {
  const lines: string[] = [];
  const src = text.split(/\r?\n/);
  let inCode = false;
  let codeLang = "";
  for (let i = 0; i < src.length; i += 1) {
    const raw = src[i];
    if (/^\s*(?:```|~~~)/.test(raw)) {
      if (!inCode) codeLang = raw.trim().replace(/^[`~]+/, "").trim().toLowerCase();
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      lines.push(highlightCodeLine(raw, codeLang));
      continue;
    }
    if (TABLE_ROW.test(raw) && i + 1 < src.length) {
      const aligns = tableAlignments(src[i + 1]);
      if (aligns) {
        const body: string[][] = [];
        let j = i + 2;
        while (j < src.length && TABLE_ROW.test(src[j])) {
          body.push(tableCells(src[j]));
          j += 1;
        }
        lines.push(...renderTable(tableCells(raw), aligns, body, base, width));
        i = j - 1;
        continue;
      }
    }
    if (raw.trim() && /^\s*(?:[-*_]\s*){3,}$/.test(raw)) {
      lines.push(`${MD_QUOTE}${"─".repeat(Math.max(4, Math.min(width, 40)))}${RESET}${base}`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (heading) {
      lines.push(
        `${MD_HEADING}${heading[1]} ${styleInline(heading[2], MD_HEADING)}${RESET}${base}`,
      );
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(raw);
    if (quote) {
      lines.push(`${MD_QUOTE}│ ${styleInline(quote[1], MD_QUOTE)}${RESET}${base}`);
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(raw);
    if (bullet) {
      lines.push(
        `${bullet[1]}${MD_BULLET}•${RESET}${base}${styleInline(bullet[2], base)}`,
      );
      continue;
    }
    const numbered = /^(\s*)(\d+)([.)])\s+(.*)$/.exec(raw);
    if (numbered) {
      lines.push(
        `${numbered[1]}${MD_BULLET}${numbered[2]}${numbered[3]}${RESET}${base}${styleInline(numbered[4], base)}`,
      );
      continue;
    }
    lines.push(styleInline(raw, base));
  }
  return lines;
}

function renderEntry(entry: Entry, width: number, config: Config, view?: TranscriptView): string[] {
  if (entry.fileRead) return renderFileReadEntry(entry, width, config);

  const cleaned = stripControls(redactSecrets(dsmlRenderText(entry.text, config), config));
  if (!cleaned.trim()) return [];
  const label = entryLabel(entry.kind, config, view);
  const clock = CLOCKED_KINDS.has(entry.kind) ? entryClock(entry) : "";
  const color = ENTRY_COLOR[entry.kind] ?? "";
  const contentWidth = Math.max(8, width - label.length);
  const styledLines = renderMarkdown(cleaned, color, contentWidth);

  // Two fixed columns: the channel on the left (name + marker row, then
  // its clock on the row below) and the chat on the right, which flows
  // through the clock row untouched - the content column never shifts.
  const gap = label.slice(SPEAKER_WIDTH); // the ' › ' marker zone
  const clockRow = clock + " ".repeat(gap.length);
  const lines: string[] = [];
  for (const styled of styledLines) {
    const wrapped = wrapText(styled, contentWidth);
    for (const line of wrapped) {
      const prefix =
        lines.length === 0
          ? label
          : clock && lines.length === 1
            ? clockRow
            : " ".repeat(label.length);
      lines.push(`${color}${prefix}${line}${RESET}`);
    }
  }
  if (clock && lines.length === 1) {
    // Clock-only row: no content to align, so no trailing padding.
    lines.push(`${color}${clock}`);
  }
  return lines;
}

/** Line span of one rendered entry inside the transcript array. */
export interface EntryRange {
  entryIndex: number;
  start: number;
  end: number;
}

/**
 * Per-entry render memo. Streaming bumps the transcript revision on every
 * chunk, but only one entry's text actually moves; the other entries re-render
 * byte-identical lines. Memoizing per entry turns a full-transcript repaint
 * into one renderEntry call plus cheap array copies. Keyed per Entry object
 * (WeakMap: evicted entries fall out with the transcript), then per render key.
 */
interface EntryRenderCache {
  textSnapshot: string;
  diffRef: DiffRow[] | undefined;
  diffLen: number;
  collapsed: boolean | undefined;
  filePath: string | undefined;
  toolName: string | undefined;
  imagePath: string | undefined;
  fileRead: boolean | undefined;
  t: number | undefined;
  boxScroll: number | undefined;
  streaming: boolean | undefined;
  lines: string[];
  hasMoreToSee: boolean;
}
const entryRenderCache = new WeakMap<Entry, Map<string, EntryRenderCache>>();

/**
 * Render key for one entry: width plus every knob renderEntry reads, so a
 * settings change (or a terminal resize, or an image-mode probe landing)
 * misses instead of serving stale lines. entry.hidden/kind are filter-time
 * inputs too. Mutable entry fields are NOT in the key; they are snapshot
 * compared (entryCacheFresh).
 */
function entryRenderKey(entry: Entry, width: number, config: Config, view?: TranscriptView): string {
  let gfx = "";
  if (entry.imagePath) {
    // Image boxes change without the entry changing: the async decode lands
    // (peekImage null -> pixels) and, in kitty/sixel mode, the placement
    // lands after that (placementFor null -> placement). Mirror the exact
    // lookups renderFileReadEntry performs at the same thumb size so a
    // transition misses the cache instead of freezing "loading preview…".
    const s = previewScale();
    const tw = IMAGE_THUMB_W * s.w;
    const th = (IMAGE_THUMB_H / 2) * s.h;
    const decoded = peekImage(entry.imagePath, tw, th) !== null ? 1 : 0;
    const placed =
      imageMode() !== "blocks" && placementFor(decodeKey(entry.imagePath, tw, th))
        ? 1
        : 0;
    gfx = `|g${decoded}${placed}`;
  }
  return (
    `${width}\x00${config.showReasoning ? 1 : 0}${config.ambiguousWide ? 1 : 0}` +
    `\x00${config.diffMode}\x00${config.userNick}\x00${config.model}\x00${config.apiKey}` +
    `\x00${imageMode()}\x00${previewScale().w}x${previewScale().h}` +
    // The speaker name and the surface's thinking setting change the drawn
    // label, so they belong in the key: switching persona must not serve an
    // answer cached under the previous name.
    `\x00v:${view?.assistantName ?? ""}${view ? (view.showReasoning ? 1 : 0) : -1}` +
    `\x00${entry.hidden ? 1 : 0}\x00${entry.kind}${gfx}`
  );
}

/** Snapshot compare for the mutable parts of an entry (text, diff, box state). */
function entryCacheFresh(cache: EntryRenderCache, entry: Entry): boolean {
  return (
    entry.text === cache.textSnapshot &&
    entry.diff === cache.diffRef &&
    (entry.diff?.length ?? 0) === cache.diffLen &&
    entry.collapsed === cache.collapsed &&
    entry.filePath === cache.filePath &&
    entry.toolName === cache.toolName &&
    entry.imagePath === cache.imagePath &&
    entry.fileRead === cache.fileRead &&
    entry.t === cache.t &&
    entry.boxScroll === cache.boxScroll &&
    entry.streaming === cache.streaming
  );
}

export interface TranscriptRender {
  lines: string[];
  regions: ClickRegion[];
  ranges: EntryRange[];
  width: number;
  showBar: boolean;
}

export function renderTranscriptDetailed(
  entries: Entry[],
  width: number,
  config: Config,
  view?: TranscriptView,
): { lines: string[]; regions: ClickRegion[]; ranges: EntryRange[] } {
  const pluginLines = pluginTranscriptLines({ entries, width, config, view });
  if (pluginLines) return { lines: pluginLines, regions: [], ranges: [] };
  const lines: string[] = [];
  const regions: ClickRegion[] = [];
  const ranges: EntryRange[] = [];
  const showReasoning = view ? view.showReasoning : config.showReasoning;
  const showMemoryOps = config.showMemoryOps === true;

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex];
    if (entry.hidden) continue;
    if (entry.memoryOp === true && !showMemoryOps) continue;
    if (entry.kind === "reasoning" && !showReasoning) continue;

    // Per-entry memo: on a hit the lines array is reused as-is (callers only
    // read it), so a streaming frame pays for the one entry whose text moved.
    const key = entryRenderKey(entry, width, config, view);
    let byKey = entryRenderCache.get(entry);
    if (!byKey) {
      byKey = new Map();
      entryRenderCache.set(entry, byKey);
    }
    const cached = byKey.get(key);
    let rendered: string[];
    let hasMore: boolean;
    if (cached && entryCacheFresh(cached, entry)) {
      rendered = cached.lines;
      hasMore = cached.hasMoreToSee;
    } else {
      rendered = renderEntry(entry, width, config, view);
      hasMore =
        rendered.length > 0 &&
        entry.fileRead === true &&
        boxHasMoreToSee(entry, width, config);
      // Resize storms could grow the per-entry map forever; a handful of
      // widths/knobs coexist in practice, so forget the rest.
      if (byKey.size >= 8) byKey.clear();
      byKey.set(key, {
        textSnapshot: entry.text,
        diffRef: entry.diff,
        diffLen: entry.diff?.length ?? 0,
        collapsed: entry.collapsed,
        filePath: entry.filePath,
        toolName: entry.toolName,
        imagePath: entry.imagePath,
        fileRead: entry.fileRead,
        t: entry.t,
        boxScroll: entry.boxScroll,
        streaming: entry.streaming,
        lines: rendered,
        hasMoreToSee: hasMore,
      });
    }
    if (!rendered.length) continue;

    const start = lines.length;
    lines.push(...rendered);
    lines.push("");
    ranges.push({ entryIndex, start, end: start + rendered.length - 1 });

    if (entry.fileRead && hasMore) {
      regions.push({
        start,
        end: start + rendered.length - 1,
        entryIndex,
      });
    }
  }

  return { lines, regions, ranges };
}

export function renderTranscript(
  entries: Entry[],
  width: number,
  config: Config,
  view?: TranscriptView,
): string[] {
  return renderTranscriptDetailed(entries, width, config, view).lines;
}

/**
 * Render the transcript for a visible area of `area` rows. When the content
 * overflows, the scrollbar occupies the last column, so the transcript is
 * re-rendered two columns narrower: content wraps at `cols - 2`, one blank
 * column separates it from the bar at `cols`. Without the bar the transcript
 * keeps the full terminal width.
 */
export function fitTranscript(
  entries: Entry[],
  cols: number,
  config: Config,
  area: number,
  view?: TranscriptView,
): TranscriptRender {
  const full = renderTranscriptDetailed(entries, cols, config, view);
  if (area <= 0 || full.lines.length <= area) {
    return { ...full, width: cols, showBar: false };
  }
  const narrower = renderTranscriptDetailed(entries, Math.max(1, cols - 2), config, view);
  return { ...narrower, width: cols - 2, showBar: true };
}

/**
 * Full-size Stats-tab content. Unlike the compact status-bar popup, this is
 * ordinary transcript content: it uses the full available width, participates
 * in scrolling and selection, and has no floating stats-box hit regions.
 */
export function renderStatsView(rowsText: string[], cols: number): TranscriptRender {
  const line = (text: string, color: string): string =>
    `${color}${fitVisible(text, cols)}${RESET}`;
  return {
    lines: [
      line("session statistics", "\x1b[1;36m"),
      "",
      ...rowsText.map((row) => line(row, "\x1b[97m")),
      "",
      line("Esc or Chat returns to the conversation", "\x1b[90m"),
    ],
    regions: [],
    ranges: [],
    width: cols,
    showBar: false,
  };
}

/**
 * Full-size Sys view: every system message in the session, in message order.
 * The default view shows the message content; Debug's raw switch exposes the
 * complete JSON message objects instead.
 */
export function renderSysView(
  messages: readonly ChatMessage[],
  raw: boolean,
  cols: number,
  fallbackTimestamp?: number,
): TranscriptRender {
  const line = (text: string, color: string): string =>
    `${color}${fitVisible(text, cols)}${RESET}`;
  const clock = (timestamp: number | undefined): string => {
    if (timestamp === undefined || !Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp);
    return Number.isFinite(date.getTime()) ? date.toTimeString().slice(0, 8) : "";
  };
  const systemMessages = messages.filter((message) => message.role === "system");
  const lines: string[] = [
    line(raw ? "system messages · raw JSON" : "system messages", "\x1b[1;36m"),
    "",
  ];
  if (!systemMessages.length) lines.push(line("no system messages", "\x1b[90m"));
  systemMessages.forEach((message, index) => {
    const timestamp =
      typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
        ? message.timestamp
        : fallbackTimestamp;
    const stamp = clock(timestamp);
    lines.push(line(`system message ${index + 1}${stamp ? ` · ${stamp}` : ""}`, "\x1b[1;97m"));
    const text = raw ? JSON.stringify(message, null, 2) ?? "" : message.content;
    for (const wrapped of wrapPromptLines(text, Math.max(8, cols))) {
      lines.push(line(wrapped.text, "\x1b[97m"));
    }
    lines.push("");
  });
  lines.push(line("Esc or Chat returns to the conversation", "\x1b[90m"));
  return { lines, regions: [], ranges: [], width: cols, showBar: false };
}

/** One tab in a header strip: a session, shell subtask, or session view. */
export interface TabInfo {
  kind: "session" | "shell" | "worker" | "view";
  /** Chat/Stats/Sys selector on the extended session bar. */
  view?: string;
  label: string;
  active: boolean;
  /** Session tab streaming/compacting, or shell job still running. */
  streaming: boolean;
  /** A modal confirm on this tab is waiting for an answer. */
  waiting?: boolean;
  /** Session tab index (switch/close target). */
  index?: number;
  /** Shell job id (kill target). */
  jobId?: number;
  /** Subagent worker id (kill target). */
  workerId?: number;
  /** Session tab index that owns a shell job. */
  owner?: number;
  /** Running background shell jobs owned by this session tab. */
  jobs?: number;
}

export interface HeaderRegion {
  xStart: number;
  xEnd: number;
  tab?: TabInfo;
  close: boolean;
  /** Non-tab buttons: "+" new session, ◀/▶ tab-scroll, wordmark → config. */
  action?: "new" | "left" | "right" | "config";
}

/** Rendering choices shared by the session and extended-session strips. */
export interface HeaderTabOptions {
  prefix?: string;
  wordmark?: boolean;
  newButton?: boolean;
  /** Paint the one-cell gap after tabs black instead of the input bg. */
  blackSessionGaps?: boolean;
}

/**
 * Which tabs fit in the header strip starting at `scroll`. Shared by the
 * renderer and by main.ts, which uses it to keep the active tab visible.
 */
export function tabWindow(
  tabs: TabInfo[],
  cols: number,
  scroll: number,
  options: HeaderTabOptions = {},
): { first: number; last: number; overflow: boolean } {
  const prefix = options.prefix ?? "cucode ";
  const newButton = options.newButton ?? true;
  const budget = Math.max(0, cols - prefix.length);
  const labelMax = 18;
  // View tabs have no mark or close button: leading/trailing spaces plus one
  // inter-tab gap occupy label + 3 cells. Session/shell tabs keep their mark,
  // close button and gap (label + 6 including the accounting gap).
  const width = (t: TabInfo) =>
    Math.min(displayWidth(t.label), labelMax) + (t.kind === "view" ? 2 : 5);
  const total = tabs.reduce((s, t) => s + width(t) + 1, 0);
  const buttonWidth = newButton ? 2 : 0;
  // When they do not all fit, two 3-column scroll arrows flank the tabs.
  const overflow = total + buttonWidth > budget;
  const avail = Math.max(0, budget - buttonWidth - (overflow ? 6 : 0));
  // When everything fits the window is the whole strip, whatever the
  // remembered scroll says (it only matters while overflowing).
  const first = overflow
    ? Math.min(Math.max(0, scroll), Math.max(0, tabs.length - 1))
    : 0;
  let acc = 0;
  let last = first;
  for (let i = first; i < tabs.length; i += 1) {
    const w = width(tabs[i]) + 1;
    if (i > first && acc + w > avail) break;
    acc += w;
    last = i;
  }
  return { first, last, overflow };
}

/**
 * The command as a human typed it, minus the boilerplate the agent always
 * wraps its shell calls in: the leading `cd <dir> &&` chain and the trailing
 * output pipes (`2>&1 | tail -20`) carry no information about the task, so
 * they are cut. Whitespace is collapsed; the result stays recognizable.
 */
export function shellCommandSummary(command: string): string {
  let text = command.replace(/\s+/g, " ").trim();
  text = text.replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*)+/i, "");
  text = text.replace(/\s*(?:2>&1\s*)?\|\s*(?:tail|head|grep|less|more|out-file|select-object)\b.*$/i, "");
  text = text.split(/\s*(?:;|&&)\s*/)[0];
  return text.trim();
}

/**
 * A subagent worker's tab label: the brief's opening words, so the strip shows
 * which reading job a yellow tab belongs to.
 */
export function subagentLabel(task: string): string {
  const first = task.replace(/\s+/g, " ").trim();
  return first.slice(0, 18) || "worker";
}

/**
 * Short tab label for a shell job: what the job *is*, not how it was
 * launched. The raw command would label every agent-spawned tab "cd /c/...",
 * so the boilerplate is stripped first, then the runner (`bun`, `git`, …)
 * and a generic verb (`run`, `x`) drop out in favour of the program or task
 * that follows, and a file argument contributes its bare name.
 *   cd /x && bun test tests/speed.test.ts 2>&1 | tail -5  ->  test speed.test
 *   cd /x && bun run tmp/smoke.ts                          ->  run smoke
 *   cd /x && git log --oneline -5                          ->  log
 */
export function shellJobLabel(command: string): string {
  const RUNNERS = new Set([
    "bun", "bunx", "node", "npm", "npx", "pnpm", "yarn", "deno", "dotnet",
    "cargo", "make", "git", "docker", "python", "python3", "pwsh", "bash", "sh",
  ]);
  const VERBS = new Set([
    "test", "build", "fmt", "lint", "check", "typecheck", "audit", "start",
    "dev", "watch", "serve", "commit", "log", "status", "diff", "add",
    "install", "update", "remove", "repl",
  ]);
  const EXEC = new Set(["run", "x", "exec", "execute", "script"]);
  const base = (p: string) =>
    (p.split(/[\\/]/).pop() ?? p).replace(/^["']|["']$/g, "");
  const stem = (p: string) => base(p).replace(/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|sh|ps1)$/i, "");

  const tokens = shellCommandSummary(command).split(/\s+/).filter(Boolean);
  if (!tokens.length) return "shell";
  let rest = tokens;
  let head = "";
  if (RUNNERS.has(rest[0].toLowerCase())) {
    const second = (rest[1] ?? "").toLowerCase();
    if (EXEC.has(second)) {
      head = stem(rest[2] ?? "");
      rest = rest.slice(3);
    } else if (VERBS.has(second)) {
      head = second;
      rest = rest.slice(2);
    } else {
      rest = rest.slice(1);
    }
  }
  if (!head) {
    head = base(rest[0]).toLowerCase();
    rest = rest.slice(1);
  }
  // The first real argument (not a flag, not a bare number) names the task.
  const arg = rest.find((t) => t && !t.startsWith("-") && !/^\d+[;.]?$/.test(t) && t !== "2>&1");
  // A bare directory change is about the directory itself: keep the path.
  const label = arg
    ? head === "cd"
      ? `cd ${arg}`
      : `${head} ${stem(arg)}`
    : head;
  return truncatePlain(label || "shell", 24);
}

/**
 * The header line: "cucode" plus one tab per open session and per running
 * background shell job. Each tab is `mark label ×`; the body switches (or,
 * for a subtask, jumps to its owning session) and the × closes / kills.
 * A bold "+" right of the tabs opens a new session. When the tabs do not
 * all fit, 3-column ◀/▶ arrows (input-box background) scroll the strip.
 * Returns the clickable column ranges so the caller can route mouse presses.
 */
export function renderHeaderTabs(
  tabs: TabInfo[],
  cols: number,
  scroll = 0,
  options: HeaderTabOptions = {},
): { line: string; regions: HeaderRegion[] } {
  const prefix = options.prefix ?? "cucode ";
  const showWordmark = options.wordmark ?? true;
  const showNew = options.newButton ?? true;
  const blackSessionGaps = options.blackSessionGaps ?? false;
  const labelMax = 18;
  const { first, last, overflow } = tabWindow(tabs, cols, scroll, options);
  const canLeft = overflow && first > 0;
  const canRight = overflow && last < tabs.length - 1;

  const regions: HeaderRegion[] = [];
  let line = showWordmark ? `\x1b[1;36m${prefix}${RESET}` : "";
  // The "cucode" wordmark itself is a button: it opens the config menu.
  if (showWordmark) {
    regions.push({ xStart: 1, xEnd: prefix.length - 1, close: false, action: "config" });
  }
  let x = showWordmark ? prefix.length + 1 : 1;
  const arrow = (glyph: string, enabled: boolean, action: "left" | "right") => {
    // 3 columns wide, same background as the input box; dim when the arrow
    // has nowhere to scroll.
    line += `${INPUT_BG}${enabled ? INPUT_FG : "\x1b[38;5;244m"} ${glyph} ${RESET}`;
    regions.push({ xStart: x, xEnd: x + 2, close: false, action });
    x += 3;
  };
  if (overflow) arrow("◀", canLeft, "left");
  for (const t of tabs.slice(first, last + 1)) {
    // View selectors have no mark or ×. Their body is a padded label and their
    // hit region excludes the inter-tab gap. Extended mode paints that gap
    // black so neighbouring view tabs remain visually separate.
    if (t.kind === "view") {
      const label = truncatePlain(t.label, labelMax);
      const lw = displayWidth(label);
      const body = ` ${label} `;
      const gap = blackSessionGaps ? `\x1b[40m \x1b[0m` : " ";
      if (t.active) line += `\x1b[7m${body}${RESET}${gap}`;
      else if (gap === " ") line += `${INPUT_BG}\x1b[38;5;244m${body} ${RESET}`;
      else line += `${INPUT_BG}\x1b[38;5;244m${body}${RESET}${gap}`;
      regions.push({ xStart: x, xEnd: x + lw + 1, tab: t, close: false });
      x += lw + 3;
      continue;
    }
    // A subagent worker tab is a yellow band: it is the one place the user can
    // see what the delegated conversation is actually doing, and yellow is the
    // one colour the rest of the strip never uses (sessions are dim gray, shells
    // carry a green/yellow "$" mark but sit on the input background). Running
    // workers spin, finished ones sit still with a static "w" until closed.
    if (t.kind === "worker") {
      const wlabel = truncatePlain(t.label, labelMax);
      const wlw = displayWidth(wlabel);
      const wmark = t.waiting ? "!" : t.streaming ? spinnerFrame() : "w";
      const wbody = `${wmark} ${wlabel} ×`;
      // The yellow band stays yellow when the tab is active — that is the whole
      // point of the colour — so activity reads as bold black instead of the
      // usual inversion, which would swap the band away. Extended mode keeps
      // the same black separator as the other tab kinds.
      const gap = blackSessionGaps ? `\x1b[40m \x1b[0m` : " ";
      if (t.active) line += `\x1b[1m${WORKER_BG}\x1b[38;5;16m${wbody}${RESET}${gap}`;
      else if (gap === " ") line += `${WORKER_BG}\x1b[38;5;102m${wbody} ${RESET}`;
      else line += `${WORKER_BG}\x1b[38;5;102m${wbody}${RESET}${gap}`;
      regions.push({ xStart: x, xEnd: x + wlw + 2, tab: t, close: false });
      regions.push({ xStart: x + wlw + 3, xEnd: x + wlw + 3, tab: t, close: true });
      x += wlw + 5;
      continue;
    }
    // A session tab with running background jobs shows it: spinner mark
    // (activity) plus a ·$N count, so the tab to monitor is obvious.
    const suffix = t.kind === "session" && t.jobs ? `·$${t.jobs}` : "";
    const label = `${truncatePlain(t.label, Math.max(1, labelMax - suffix.length))}${suffix}`;
    const lw = displayWidth(label);
    const mark = t.waiting
      ? "!"
      : t.streaming || t.jobs
        ? spinnerFrame()
        : t.kind === "shell"
          ? "$"
          : "o";
    // The active tab is an inverted block with a default-background gap
    // after it; unfocused tabs sit on the input box's background (the gap
    // included, so neighbouring tabs read as one quiet band) in the same
    // dim gray the disabled scroll arrows use. Column math is identical for
    // both: mark, gap, label, gap, ×, gap = lw + 5 cells. In extended mode
    // the trailing gap is explicitly black, making neighbouring tabs visually
    // separate without changing the column math.
    const gap = blackSessionGaps ? `\x1b[40m \x1b[0m` : " ";
    if (t.active) {
      line += `\x1b[7m${mark} ${label} ×${RESET}${gap}`;
    } else if (gap === " ") {
      line += `${INPUT_BG}\x1b[38;5;244m${mark} ${label} × ${RESET}`;
    } else {
      line += `${INPUT_BG}\x1b[38;5;244m${mark} ${label} ×${RESET}${gap}`;
    }
    // Body region covers the mark, the label, and the gap before the × so
    // clicks near the close button still switch tabs; only the × column
    // itself closes.
    regions.push({ xStart: x, xEnd: x + lw + 2, tab: t, close: false });
    regions.push({ xStart: x + lw + 3, xEnd: x + lw + 3, tab: t, close: true });
    x += lw + 5;
  }
  if (showNew) {
    line += `\x1b[1m +${RESET}`;
    regions.push({ xStart: x, xEnd: x + 1, close: false, action: "new" });
    x += 2;
  }
  if (overflow) {
    // The right-scroll arrow is a 3-column button pinned to the last three
    // screen columns, so it stays at the far right edge regardless of which
    // tabs are visible. Pad/clip the preceding strip to leave exactly those
    // three columns free, keeping the arrow itself on screen.
    line = fitVisible(line, Math.max(0, cols - 3));
    const glyph = canRight ? INPUT_FG : "\x1b[38;5;244m";
    line += `${INPUT_BG}${glyph} ▶ ${RESET}`;
    regions.push({ xStart: cols - 2, xEnd: cols, close: false, action: "right" });
  } else {
    // A strip that fits stays inside the terminal width; on a narrow screen
    // an oversized first tab is clipped rather than overflowing the header.
    line = fitVisible(line, cols);
  }
  return { line, regions };
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/** Braille spinner frames shown on the status row while work is running. */
const SPINNER_FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export function spinnerFrame(now = Date.now()): string {
  return SPINNER_FRAMES[Math.floor(now / 120) % SPINNER_FRAMES.length];
}

/** The plain status-row segments, shared with the click-region sizing. */
export function statusSegments(state: ScreenState): {
  speed: string;
  ctx: string;
  thinking: string;
  shell: string;
  mode: string;
} {
  const surface = surfaceFor(state.cucodeMode ?? "code");
  const custom = surface?.status?.(state as unknown as AppState, state.config);
  const chat = surface?.chatMode ?? false;
  const contributedSpeed = pluginStatusSegmentText("speed", state as unknown as AppState, state.config);
  return {
    speed: contributedSpeed ?? (state.config.pluginStates?.["speed-status"] === false ? "" : speedSegmentText(state)),
    ctx: `ctx ${formatNumber(state.usedTokens)}/${formatNumber(state.config.maxContext)}`,
    thinking: custom?.thinking ?? (chat ? "" : `think ${state.config.thinkingLevel}`),
    shell: custom?.shell ?? (chat ? "no tools" : state.config.shell === "bash" ? "bash (git)" : "pwsh"),
    mode: custom?.mode ?? (chat ? `CHAT ${state.persona || "persona"}` : modeIndicator(state.mode ?? "build")),
  };
}

/**
 * The tool-shell picker: a small centered box offered when the status row's
 * shell segment is clicked. Two options (Git Bash / PowerShell), arrows or
 * clicks choose, Enter applies and saves, Esc cancels.
 */
export function renderShellPick(
  index: number,
  cols: number,
): { lines: string[]; boxLines: string[]; left: number; width: number; optionRows: { start: number; end: number; option: number }[] } {
  const width = Math.max(24, Math.min(50, cols - 4));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const padL = " ".repeat(left);
  const padR = " ".repeat(Math.max(0, cols - left - width));
  const inner = width - 2;
  const textWidth = inner - 2; // one padding cell on each side of the text
  const row = (text: string, color: string): string => {
    const clipped = fitVisible(text, textWidth);
    const pad = Math.max(0, textWidth - visibleLength(clipped));
    return `\x1b[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET} \x1b[36m│${RESET}`;
  };
  const title = " tool shell ";
  const option = (i: number, name: string, hint: string): string =>
    row(
      `${index === i ? "▸ " : "  "}${name}\x1b[90m  ${hint}${RESET}`,
      index === i ? "\x1b[35;1m" : "\x1b[97m",
    );
  const boxLines = [
    `\x1b[36m┌─${title}${"─".repeat(Math.max(0, width - 3 - title.length))}┐${RESET}`,
    option(0, "Git Bash", "bash (git)"),
    option(1, "PowerShell", "pwsh"),
    row(`\x1b[90m↑↓ select · 1/2 pick · Enter set · Esc close${RESET}`, "\x1b[90m"),
    `\x1b[36m└${"─".repeat(inner)}┘${RESET}`,
  ];
  const lines = boxLines.map((line) => `${padL}${line}${padR}`);
  const optionRows = [
    { start: 1, end: 1, option: 0 },
    { start: 2, end: 2, option: 1 },
  ];
  return { lines, boxLines, left, width, optionRows };
}

// Thinking-level colours: blue for none, then green, yellow, orange, red and
// purple for max, with bright white for auto. Each level carries its own
// palette colour rather than a blue-to-purple interpolation.
const THINKING_LEVEL_COLOR = new Map<string, string>([
  ["none", "\x1b[38;2;0;135;255m"], // blue
  ["minimal", "\x1b[38;2;0;200;0m"], // green
  ["low", "\x1b[38;2;0;200;0m"], // green
  ["medium", "\x1b[38;2;255;255;0m"], // yellow
  ["high", "\x1b[38;2;255;165;0m"], // orange
  ["xhigh", "\x1b[38;2;255;0;0m"], // red
  ["max", "\x1b[38;2;175;0;255m"], // purple
]);
const THINKING_FALLBACK_COLOR = "\x1b[38;2;255;255;0m"; // yellow for unknown levels

export function thinkingLevelColor(level: string): string {
  const l = level.trim().toLowerCase();
  if (l === "auto") return "\x1b[97m";
  return THINKING_LEVEL_COLOR.get(l) ?? THINKING_FALLBACK_COLOR;
}

/**
 * The thinking-level picker: a centered box offered when the status row's
 * think segment is clicked. Rows are the provider's available levels (auto,
 * none, detected named levels), each painted in its own blue-to-purple shade
 * with auto in bright white. Arrows, digits and clicks choose; Enter applies
 * and saves, Esc cancels.
 */
/**
 * The thinking-level picker. A Qwen 3.8 mods serve states 30+ levels, more
 * than the box (and the digit shortcuts) can show, so the list is a sliding
 * nine-row window centred on the selection; ↑↓ move through the whole list and
 * the optionRows carry absolute indices, so a click picks the level it shows.
 * `defaultLevel`, when the template named one, is marked on its row: it is what
 * the engine resolves when the request sends no effort at all.
 */
export const THINK_PICK_ROWS = 9;
/** Rows the browser pane may spend on the highlighted level's description. */
export const THINK_PICK_DESC_ROWS = 3;

/** Card data the picker shows beside the list: what each level does, and
 *  which names are family extensions rather than the provider's own ladder. */
export interface ThinkPickInfo {
  descriptions?: Record<string, string>;
  extended?: readonly string[];
  /** Terminal height; the pane is skipped when the screen is too short for it. */
  rows?: number;
}

/**
 * Which slice of the level list the picker shows: a nine-row window centred on
 * the selection, clamped at both ends. Rendering, the digit shortcuts and the
 * click regions all go through this, or they disagree about which row is which
 * level when a mods serve states more than fit.
 */
export function thinkPickWindow(
  index: number,
  count: number,
  rows: number = THINK_PICK_ROWS,
): { first: number; last: number } {
  const first = Math.min(Math.max(0, index - Math.floor(rows / 2)), Math.max(0, count - rows));
  return { first, last: Math.min(count, first + rows) - 1 };
}

/**
 * The thinking-level picker. A Qwen 3.8 mods serve states 30+ levels, more
 * than the box (and the digit shortcuts) can show, so the list is a sliding
 * nine-row window centred on the selection; ↑↓ move through the whole list and
 * the optionRows carry absolute indices, so a click picks the level it shows.
 * `defaultLevel`, when the template named one, is marked on its row: it is what
 * the engine resolves when the request sends no effort at all.
 *
 * `info` comes from the model profile's card. When it describes the highlighted
 * level, a browser pane grows under the list in the chat persona window's
 * format - accent-ribbon band rows on the input-box grey - explaining what the
 * ▸ row's level does, tagged "extended" when the card lists it as a family
 * extra rather than a native effort level. A serve with no card keeps the
 * plain list.
 */
export function renderThinkPick(
  index: number,
  levels: readonly string[],
  cols: number,
  defaultLevel: string | null = null,
  info: ThinkPickInfo = {},
): { lines: string[]; boxLines: string[]; left: number; width: number; optionRows: { start: number; end: number; option: number }[] } {
  const { first } = thinkPickWindow(index, levels.length);
  const shown = levels.slice(first, first + THINK_PICK_ROWS);
  const width = Math.max(24, Math.min(64, cols - 4));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const padL = " ".repeat(left);
  const padR = " ".repeat(Math.max(0, cols - left - width));
  const inner = width - 2;
  const textWidth = inner - 2; // one padding cell on each side of the text
  const row = (styled: string): string => {
    const clipped = fitVisible(styled, textWidth);
    const pad = Math.max(0, textWidth - visibleLength(clipped));
    return `\x1b[36m│${RESET} ${clipped}${" ".repeat(pad)}${RESET} \x1b[36m│${RESET}`;
  };
  const scrolled = `${first > 0 ? ` ↑ +${first}` : ""}${first + shown.length < levels.length ? ` +${levels.length - first - shown.length} ↓` : ""}`;
  const title = ` thinking level${scrolled} `;
  const extended = new Set((info.extended ?? []).map((l) => l.trim().toLowerCase()));
  const option = (i: number, level: string): string => {
    const marker = index === i ? "\x1b[97m▸\x1b[0m " : "  ";
    const name = `${thinkingLevelColor(level)}${level}${RESET}`;
    const at = level.trim().toLowerCase();
    const tag =
      at === defaultLevel
        ? ` \x1b[90m(engine default)${RESET}`
        : extended.has(at)
          ? ` \x1b[35mextended${RESET}`
          : "";
    return row(`${marker}${name}${tag}`);
  };
  // The browser pane, in the chat persona window's format: band rows with an
  // accent ribbon on the input-box grey. Shell boxes wear yellow; this one is
  // pink, so the pane reads as explanation, not as tool output.
  const PINK_RIBBON = "\x1b[35m▍\x1b[39m";
  const level = levels[index];
  const description = level ? info.descriptions?.[level.trim().toLowerCase()] : undefined;
  // The box is 12 rows without the pane and up to 17 with it; below 26 screen
  // rows the transcript would be squeezed out, so short terminals keep the
  // plain list.
  const showPane = description !== undefined && (info.rows === undefined || info.rows >= 26);
  const pane: string[] = [];
  if (showPane && description && level) {
    const band = (text: string): string =>
      toolBoxLine(`${text}\x1b[0m`, width, PINK_RIBBON, INPUT_BG);
    const tag = extended.has(level!.trim().toLowerCase())
      ? ` \x1b[35m· extended mode${RESET}`
      : "";
    pane.push(band(`${TOOL_BOX_HEAD}${level}${RESET}\x1b[90m · what this level does${tag}`));
    const wrapped = wrapText(description, width - 5).slice(0, THINK_PICK_DESC_ROWS);
    for (const line of wrapped) pane.push(band(`\x1b[38;5;251m${line}${RESET}`));
  }
  const help = `\x1b[90m↑↓ select · 1-${shown.length} pick · Enter set · Esc close${RESET}`;
  const paneHint = `\x1b[90mthe pink band explains the ▸ row${RESET}`;
  const boxLines = [
    `\x1b[36m┌─${title}${"─".repeat(Math.max(0, width - 3 - displayWidth(title)))}┐${RESET}`,
    ...shown.map((lv, i) => option(first + i, lv)),
    ...pane,
    ...(showPane ? [row(help), row(paneHint)] : [row(help)]),
    `\x1b[36m└${"─".repeat(inner)}┘${RESET}`,
  ];
  const lines = boxLines.map((line) => `${padL}${line}${padR}`);
  const optionRows = shown.map((_, i) => ({ start: i + 1, end: i + 1, option: first + i }));
  return { lines, boxLines, left, width, optionRows };
}

/**
 * The ask_user popup: the model's question with numbered choices, in the same
 * box language as the tool-shell picker. The pick travels back to the model
 * as the tool's result; the provider is never allowed to render this box -
 * it is cucode's own affordance, identical whatever serves the conversation.
 */
export function renderAskUser(
  question: string,
  options: readonly string[],
  index: number,
  cols: number,
): { lines: string[]; left: number; width: number; optionRows: { start: number; end: number }[] } {
  const width = Math.max(24, Math.min(96, cols - 4));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const padL = " ".repeat(left);
  const padR = " ".repeat(Math.max(0, cols - left - width));
  const inner = width - 2;
  const textWidth = inner - 2; // one padding cell on each side of the text
  const row = (text: string, color: string): string => {
    const clipped = fitVisible(text, textWidth);
    const pad = Math.max(0, textWidth - visibleLength(clipped));
    return `${padL}\x1b[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET} \x1b[36m│${RESET}${padR}`;
  };
  // Wrap, never clip: an option the person cannot read in full is not a
  // choice. A wrapped option's continuation rows line up under its own text,
  // and the whole block belongs to that option for the click target below.
  const block = (marker: string, text: string): string[] => {
    const pad = " ".repeat(marker.length);
    return wrapText(text, Math.max(8, textWidth - marker.length)).map((line, i) => (i === 0 ? `${marker}${line}` : `${pad}${line}`));
  };
  const title = " ask ";
  const lines: string[] = [
    `${padL}\x1b[36m┌─${title}${"─".repeat(Math.max(0, width - 3 - title.length))}┐${RESET}${padR}`,
    ...wrapText(stripControls(question), textWidth).map((line) => row(`\x1b[1m${line}${RESET}`, "\x1b[97m")),
  ];
  const optionRows: { start: number; end: number }[] = [];
  options.forEach((option, i) => {
    const hot = index === i;
    const rows = block(`${hot ? "▸ " : "  "}${i + 1}. `, stripControls(option));
    const start = lines.length;
    for (const line of rows) lines.push(row(line, hot ? "\x1b[35;1m" : "\x1b[97m"));
    optionRows.push({ start, end: lines.length - 1 });
  });
  lines.push(
    row(
      `\x1b[90m↑↓ select · 1-${Math.min(9, options.length)} pick · Enter send · type your own · Esc stop${RESET}`,
      "\x1b[90m",
    ),
    `${padL}\x1b[36m└${"─".repeat(inner)}┘${RESET}${padR}`,
  );
  return { lines, left, width, optionRows };
}

/**
 * Cells for the floating stats rectangle: flat rows (no border lines)
 * painted in the same background the input box uses, with a bold title
 * and a dim close hint centered inside. One pre-styled string per screen
 * row, padded to exactly `width` display cells.
 */
function statsBoxCells(
  rowsText: string[],
  cols: number,
): { rows: string[]; left: number; width: number } {
  const width = Math.max(12, Math.min(27, cols - 2));
  const inner = width - 2; // one pad cell on each side
  const fit = (text: string): [string, number] => {
    const clipped = fitVisible(text, inner);
    return [clipped, Math.max(0, inner - visibleLength(clipped))];
  };
  const row = (text: string, color: string): string => {
    const [clipped, pad] = fit(text);
    return INPUT_BG + color + " " + clipped + " ".repeat(pad + 1) + RESET;
  };
  const centered = (text: string, color: string): string => {
    const [clipped, pad] = fit(text);
    const l = Math.floor(pad / 2);
    return (
      INPUT_BG + color + " ".repeat(1 + l) + clipped + " ".repeat(pad - l + 1) + RESET
    );
  };
  const rows = [
    centered("session stats", INPUT_FG + "\x1b[1m"),
    row("", INPUT_FG),
    ...rowsText.map((text) => row(text, INPUT_FG)),
    row("", INPUT_FG),
    centered("esc or click outside", "\x1b[90m"),
  ];
  return { rows, left: Math.max(0, Math.floor((cols - width) / 2)), width };
}

/**
 * Paint pre-styled cells over one row display-column span: the prefix is
 * kept, base text under the span is skipped (its SGR held and re-emitted
 * at the exit so the tail keeps its own style), and the chat flows back
 * past the panel's right edge. A base row shorter than the panel is
 * blank-padded up to the panel column first, so the cells always sit
 * exactly inside their hit region.
 */
function paintRange(base: string, start: number, width: number, cells: string): string {
  const end = start + width - 1;
  let out = "";
  let col = 0;
  let painted = false;
  let held = ""; // base styles seen under the panel, resumed after it
  const inside = (): boolean => col + 1 >= start && col + 1 <= end;
  for (const part of base.split(new RegExp("(" + SGR_TOKEN.source + ")"))) {
    if (!part) continue;
    if (SGR_TOKEN.test(part)) {
      if (painted && col + 1 > end) {
        out += held;
        held = "";
        out += part;
      } else if (painted) {
        held += part; // under the panel: stash, restore at the exit
      } else {
        out += part; // before the panel: normal base styling
      }
      continue;
    }
    for (const cluster of graphemeClusters(part)) {
      if (!painted && inside()) {
        out += cells;
        painted = true;
      }
      if (!painted) out += cluster.text;
      else if (col + 1 > end) {
        out += held;
        held = "";
        out += cluster.text;
      }
      col += clusterWidth(cluster.text);
    }
  }
  // Shorter than the panel: blank-pad to the column, then draw the cells.
  if (!painted) out += " ".repeat(Math.max(0, start - 1 - col)) + cells;
  return out;
}

function renderStatus(
  state: ScreenState,
  cols: number,
  segs?: { speed: string; ctx: string; thinking: string; shell: string; mode: string },
): string {
  const { speed, ctx, thinking, shell, mode: modeText } = segs ?? statusSegments(state);
  const agentMode = state.mode ?? "build";
  const surface = surfaceFor(state.cucodeMode ?? "code");
  // Distinct indicator per mode: cyan bold for plan (read-only), green bold
  // for build (read-write), and the surface's own colour when a plugin owns
  // the mode segment. The trailing 90m keeps separators dim after reset.
  const modeStyled = surface?.modeColor
    ? `${surface.modeColor}${modeText}${RESET}\x1b[90m`
    : agentMode === "plan"
      ? `\x1b[36;1m${modeText}${RESET}\x1b[90m`
      : `\x1b[32;1m${modeText}${RESET}\x1b[90m`;
  // While a turn is streaming or background shell jobs are still running, the
  // activity slot shows an animated spinner (yellow) so activity is visible at
  // a glance even when the transcript is quiet.
  const jobs = state.activeJobs ?? 0;
  const busy = state.streaming || jobs > 0;
  const frame = spinnerFrame();
  const label = state.streaming ? "streaming" : jobs > 0 ? "working" : "idle";
  const bgSuffix = jobs > 0 ? ` · ${jobs} bg` : "";
  const activity = busy ? `${frame} ${label}${bgSuffix}` : "idle";
  const activityStyled = busy
    ? `\x1b[33m${frame}${RESET}\x1b[90m ${label}${bgSuffix}`
    : "idle";
  const scroll = state.scrollOffset > 0 ? `  ·  ↑${state.scrollOffset}` : "";
  const queue = state.queueCount > 0 ? `  ·  queue ${state.queueCount}` : "";
  // Segments join with the dim separator; an empty one (chat mode's thinking
  // readout) leaves the row alone rather than printing a bare " · ". The think
  // segment wears its level colour (auto is bright white) and restores the dim
  // gray after its reset so the separators that follow stay quiet.
  const pluginParts = pluginStatusSegmentTexts(state as unknown as AppState, state.config);
  const plainParts = [speed, ctx, thinking, shell, modeText, ...pluginParts, activity].filter((part) => part !== "");
  const thinkingStyled =
    thinking !== "" ? `${thinkingLevelColor(state.config.thinkingLevel)}${thinking}${RESET}\x1b[90m` : "";
  const styledParts = [speed, ctx, thinkingStyled, shell, modeStyled, ...pluginParts, activityStyled].filter(
    (part) => part !== "",
  );
  const base = `${plainParts.join("  ·  ")}${scroll}${queue}`;
  const baseStyled = `${styledParts.join("  ·  ")}${scroll}${queue}`;
  // One column narrower than the window, always. The status row is the frame's
  // last row, and a write that fills the final column parks the cursor one line
  // past the bottom on terminals that wrap immediately (Windows Terminal/ConPTY
  // — the class named in the note above rowUpdate). Anywhere above the bottom
  // the next positioning hides that; on the last row the screen scrolls up one
  // line, the header rows ride off the top, and drawNow's row diff never
  // repaints them because their own text never changed. That is the PgUp/PgDn
  // bug: the `↑offset` segment is what pushes the readout into the final column
  // exactly when the user scrolls, while typing looks fine.
  const limit = Math.max(1, cols - 1);
  const note = state.statusNote?.trim();
  if (!note) {
    return displayWidth(base) > limit
      ? `\x1b[90m${fitVisible(baseStyled, limit)}${RESET}`
      : `\x1b[90m${baseStyled}${RESET}`;
  }
  // Transient notices (copy confirmations, slash-command feedback, and
  // friends) trail the status row in yellow so the usual readout keeps its
  // position and the chat transcript stays clean. A notice too long to trail
  // takes the whole row — it is the message of the moment — and the readout
  // returns when the notice expires.
  const restWidth = Math.max(0, limit - displayWidth(base) - 4);
  if (displayWidth(note) <= restWidth) {
    return `\x1b[90m${baseStyled}  · ${RESET}\x1b[33m${note}${RESET}`;
  }
  return `\x1b[33m${truncatePlain(note, limit)}${RESET}`;
}

const MENU_LABEL_WIDTH = 16;

/**
 * Render the config menu as a centered popup window: a titled box with a
 * submenu tab row, the fields of the active group (scrolled with an inline
 * scrollbar when they do not all fit), and an optional notice row.
 */
/** A clickable row inside the config popup, in menu-local coordinates. */
export interface MenuRegion {
  /** 0-based index into the popup's own lines. */
  row: number;
  /** Inclusive 1-based column range. */
  xStart: number;
  xEnd: number;
  group: number;
  /** Field index within the group, or -1 for the submenu tab strip. */
  field: number;
  /** True when the region is the switch pill of a row, not its name. Only a
   * click here cycles the value; clicking the name just selects the row. */
  fieldSwitch?: boolean;
}

/** Word-wrap plain text into lines no wider than `width` cells. */
function wrapPlain(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      out.push(line);
      line = word;
    }
    while (line.length > width) {
      out.push(line.slice(0, width));
      line = line.slice(width);
    }
  }
  out.push(line || " ");
  return out;
}

// ------------------------------------------------------------------ prompt editor

/**
 * The system-prompt edit window: a multi-line text area over the config
 * menu, opened from the System prompt row (Space or click). The text is
 * pre-selected so the first thing a visitor can do is copy it (Ctrl-C /
 * right-click) or paste a replacement over the whole thing. Editing is by
 * caret + selection over the raw string; rendering wraps it into rows that
 * remember their source offsets, which is also how clicks map back.
 */
export interface PromptEditorState {
  text: string;
  /** Caret offset into text. */
  caret: number;
  /** Selection anchor offset; null = caret only, no selection. */
  anchor: number | null;
  /** First visible wrapped row. */
  scroll: number;
  /**
   * Which menu row this window edits. Wall-of-text rows (the system prompt
   * and compaction instructions) open this full window; MCP servers have
   * their own form rows.
   */
  purpose?: MenuFieldKey;
  /** The box title without the surrounding spaces; defaults to "system prompt". */
  title?: string;
}

/** One wrapped row of the editor, with its span in the source text. */
export interface PromptLine {
  start: number;
  end: number;
  text: string;
}

/**
 * Wrap `text` into rows no wider than `width` cells, tracking source
 * offsets. Newlines break rows directly; long lines wrap at spaces, and a
 * word wider than the row is hard-broken. A trailing newline yields a
 * final empty row so the caret can sit at the very end.
 */
export function wrapPromptLines(text: string, width: number): PromptLine[] {
  const w = Math.max(8, width);
  const out: PromptLine[] = [];
  let pos = 0;
  const wrapSegment = (segStart: number, segEnd: number) => {
    if (segStart >= segEnd) {
      out.push({ start: segStart, end: segStart, text: "" });
      return;
    }
    let lineStart = segStart;
    let line = "";
    let lineCol = 0;
    const push = (s: string) => {
      out.push({ start: lineStart, end: lineStart + s.length, text: s });
      lineStart += s.length;
    };
    let i = segStart;
    while (i < segEnd) {
      let j = i;
      while (j < segEnd && !/\s/.test(text[j])) j += 1;
      while (j < segEnd && (text[j] === " " || text[j] === "\t")) j += 1;
      let word = text.slice(i, j);
      // Count trailing whitespace too: it is rendered in the row, and using
      // only the trimmed word can leave a row one cell wider than the box.
      if (lineCol > 0 && lineCol + displayWidth(word) > w) {
        push(line);
        line = "";
        lineCol = 0;
      }
      while (displayWidth(word) > w) {
        let cut = 0;
        let cutCol = 0;
        while (cut < word.length && cutCol + charWidth(word[cut]) <= w) {
          cutCol += charWidth(word[cut]);
          cut += 1;
        }
        cut = Math.max(1, cut);
        push(word.slice(0, cut));
        word = word.slice(cut);
      }
      line += word;
      lineCol += displayWidth(word);
      i = j;
    }
    if (line !== "") push(line);
    if (lineStart < segEnd) push(text.slice(lineStart, segEnd));
  };
  for (const seg of text.split("\n")) {
    wrapSegment(pos, pos + seg.length);
    pos += seg.length + 1;
  }
  return out;
}

/** Shared geometry so rendering and click hit-testing agree on the grid. */
export function promptEditorLayout(cols: number, rows: number): {
  left: number;
  top: number;
  width: number;
  textWidth: number;
  textRows: number;
} {
  const width = Math.max(24, Math.min(cols - 6, 100));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  // Chrome: header row, box top border, hint separator + hint row, box
  // bottom border, help row, status row.
  const textRows = Math.max(3, rows - 7);
  const area = Math.max(1, rows - 3);
  const top = Math.max(0, Math.floor((area - (textRows + 4)) / 2));
  // The content rows are "│ <textWidth> │": border + space + text + border
  // must span exactly `width`, so the text is width - 3 (same math as the
  // config menu's inner - 1). Anything narrower leaves the right border a
  // column left of the ┐/┘ corners.
  const textWidth = Math.max(8, width - 3);
  return { left, top, width, textWidth, textRows };
}

export const PROMPT_EDITOR_HELP =
  "arrows move · Ctrl-A select all · drag selects · Ctrl-C / right-click copy · paste replaces · Enter applies · Esc discards";

export function renderPromptEditor(
  ed: PromptEditorState,
  cols: number,
  rows: number,
): { lines: string[]; cursorRow: number; cursorCol: number } {
  const { left, width, textWidth, textRows } = promptEditorLayout(cols, rows);
  const all = wrapPromptLines(ed.text, textWidth);
  const caretLine = Math.max(
    0,
    all.findIndex((l) => ed.caret >= l.start && ed.caret <= l.end),
  );
  // Keep the caret inside the window without mutating the state.
  let scroll = Math.max(0, Math.min(ed.scroll, Math.max(0, all.length - textRows)));
  if (caretLine < scroll) scroll = caretLine;
  else if (caretLine >= scroll + textRows) scroll = caretLine - textRows + 1;

  const selStart = ed.anchor === null ? -1 : Math.min(ed.anchor, ed.caret);
  const selEnd = ed.anchor === null ? -1 : Math.max(ed.anchor, ed.caret);

  const padLeft = " ".repeat(left);
  const padRight = " ".repeat(Math.max(0, cols - left - width));
  const title = ` ${(ed.title ?? "system prompt").trim()} `;
  const lines: string[] = [];
  lines.push(
    `${padLeft}\x1b[36m┌─${title}${"─".repeat(Math.max(0, width - 3 - title.length))}┐${RESET}${padRight}`,
  );
  for (let r = 0; r < textRows; r += 1) {
    const line = all[scroll + r];
    let content = "";
    if (line) {
      // Split the row into before / selected / after for the inverse bar.
      const from = line.start;
      const to = line.end;
      const s = selStart >= 0 ? Math.max(selStart, from) : -1;
      const e = selEnd >= 0 ? Math.min(selEnd, to) : -1;
      const plain = line.text;
      if (s >= 0 && e > s) {
        const a = plain.slice(0, s - from);
        const b = plain.slice(s - from, e - from);
        const c = plain.slice(e - from);
        content = `\x1b[97m${a}${RESET}\x1b[7m\x1b[97m${b}${RESET}\x1b[97m${c}${RESET}`;
      } else {
        content = `\x1b[97m${plain}${RESET}`;
      }
      const pad = Math.max(0, textWidth - displayWidth(plain));
      content += " ".repeat(pad);
    } else {
      content = " ".repeat(textWidth);
    }
    lines.push(`${padLeft}\x1b[36m│${RESET} ${content}\x1b[36m│${RESET}${padRight}`);
  }
  lines.push(`${padLeft}\x1b[36m├${"─".repeat(width - 2)}┤${RESET}${padRight}`);
  lines.push(
    `${padLeft}\x1b[36m│${RESET} \x1b[90m${fitVisible(
      "Type to edit · Ctrl-S or Enter applies to the menu (Enter there saves) · Esc discards this window",
      textWidth,
    )}${RESET}${" ".repeat(Math.max(0, textWidth - visibleLength(fitVisible("Type to edit · Ctrl-S or Enter applies to the menu (Enter there saves) · Esc discards this window", textWidth))))}\x1b[36m│${RESET}${padRight}`,
  );
  lines.push(`${padLeft}\x1b[36m└${"─".repeat(width - 2)}┘${RESET}${padRight}`);

  const caretRow = 1 + (caretLine - scroll); // box-local row of the caret line
  const caretRowData = all[scroll + (caretRow - 1)];
  const caretCol = caretRowData
    ? Math.min(left + width - 1, left + 3 + displayWidth(caretRowData.text.slice(0, Math.max(0, ed.caret - caretRowData.start))))
    : left + 3;
  return { lines, cursorRow: caretRow, cursorCol: caretCol };
}

function renderMenu(
  menu: MenuState,
  cols: number,
  rows: number,
): { lines: string[]; cursorCol: number; cursorRow: number; regions: MenuRegion[] } {
  const groupIndex = Math.min(Math.max(menu.groupIndex, 0), Math.max(0, menu.groups.length - 1));
  const group = menu.groups[groupIndex];
  const fields = group ? group.fields : [];
  const groupSelected = menu.index < 0;

  // A generous popup window: up to 100 columns wide when the terminal
  // allows, centered. The old 64-column strip felt like a form list.
  const width = Math.max(24, Math.min(cols - 6, 100));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const inner = width - 2;

  // Constant box height: the field area is sized to the largest submenu
  // (short groups pad with blanks) and the hint strip below it is fixed,
  // so switching submenus — or a notice appearing — never moves the box
  // vertically.
  const maxGroupFields = Math.max(1, ...menu.groups.map((g) => g.fields.length));
  const hintRows = Math.max(1, Math.min(4, rows - 10));
  const chrome = 5 + hintRows; // top border, tab row, separator, hint separator, bottom border
  const maxFieldRows = Math.max(1, rows - 3 - 2 - chrome);
  const visible = Math.max(1, Math.min(maxGroupFields, maxFieldRows));
  const showBar = fields.length > visible;
  const start = showBar
    ? Math.max(0, Math.min(menu.index - Math.floor(visible / 2), fields.length - visible))
    : 0;

  // Plain-text width available between the left padding and the scrollbar.
  const textWidth = Math.max(8, inner - 1 - (showBar ? 2 : 0));

  const thumbLen = showBar
    ? Math.max(1, Math.round((visible / fields.length) * visible))
    : 0;
  const thumbTop = showBar
    ? Math.round((start / Math.max(1, fields.length - visible)) * (visible - thumbLen))
    : 0;

  const padLeft = " ".repeat(left);
  const padRight = " ".repeat(Math.max(0, cols - left - width));

  const barFor = (thumb: boolean): string =>
    showBar ? `${thumb ? "\x1b[97m█" : "\x1b[90m│"}${RESET} ` : "";

  // Rows may carry inline styling (switch widgets), so clipping and
  // padding measure visible cells, not raw string length.
  const row = (text: string, color: string, rowInView = -1, thumb = false): string => {
    const clipped = fitVisible(text, textWidth);
    const pad = Math.max(0, textWidth - visibleLength(clipped));
    const bar = rowInView >= 0 ? barFor(thumb) : showBar ? `\x1b[90m│${RESET} ` : "";
    return `${padLeft}\x1b[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET}${bar}\x1b[36m│${RESET}${padRight}`;
  };

  const lines: string[] = [];
  const regions: MenuRegion[] = [];
  let cursorCol = left + 3;
  let cursorRow = 0;

  // Top border with title.
  const title = " config ";
  lines.push(
    `${padLeft}\x1b[36m┌─${title}${"─".repeat(Math.max(0, width - 3 - title.length))}┐${RESET}${padRight}`,
  );

  // Submenu tab row: the active group is highlighted in brackets; ▸ marks
  // the keyboard-selected name bar.
  {
    const labels = menu.groups.map((g, i) => {
      const label = i === groupIndex ? `[${g.name}]` : g.name;
      return groupSelected && i === groupIndex ? `▸${label}` : label;
    });
    // The tab row has to stay inside the box. Three spaces between labels is
    // the comfortable default; with many submenus (Tools and Files joined the
    // original set) the gap is what gives first, because clipping a tab name or
    // the right border is worse than a tighter row.
    let gap = "   ";
    while (gap.length > 1 && displayWidth(labels.join(gap)) > textWidth) {
      gap = gap.slice(0, -1);
    }
    const plain = labels.join(gap);
    const segs = labels
      .map((label, i) =>
        i === groupIndex ? `\x1b[35;1m${label}${RESET}` : `\x1b[90m${label}${RESET}`,
      )
      .join(`\x1b[90m${gap}${RESET}`);
    const pad = Math.max(0, textWidth - displayWidth(plain));
    const bar = showBar ? `\x1b[90m│${RESET} ` : "";
    lines.push(`${padLeft}\x1b[36m│${RESET} ${segs}${" ".repeat(pad)}${bar}\x1b[36m│${RESET}${padRight}`);

    // Each tab label is a click target for switching submenus.
    let x = left + 3;
    for (let i = 0; i < labels.length; i += 1) {
      if (groupSelected && i === groupIndex) {
        cursorRow = lines.length - 1;
        cursorCol = x;
      }
      regions.push({ row: lines.length - 1, xStart: x, xEnd: x + displayWidth(labels[i]) - 1, group: i, field: -1 });
      x += displayWidth(labels[i]) + gap.length;
    }
  }

  // Separator.
  lines.push(`${padLeft}\x1b[36m├${"─".repeat(inner)}┤${RESET}${padRight}`);

  // Field rows (scroll window around the selection).
  for (let i = start; i < start + visible; i += 1) {
    const field = fields[i];
    if (!field) {
      // Padding row: keeps every submenu the same height.
      lines.push(row("", "\x1b[90m", i - start, i - start >= thumbTop && i - start < thumbTop + thumbLen));
      continue;
    }
    const selected = i === menu.index;
    let value = field.value;
    if (!selected && field.key === "apiKey" && value) value = "********";

    // Switch fields render as a pill: filled dot + value when the first
    // choice is active, hollow dot otherwise. Click / Space cycles it.
    let valueText = value;
    if (field.cycle) {
      const on = field.value === field.cycle[0];
      valueText = `${on ? "\x1b[92m●" : "\x1b[38;5;244m○"}\x1b[0m ${on ? "\x1b[92m" : "\x1b[38;5;244m"}${field.value}${RESET}`;
    }

    // The selection marker shows on every selected row, read-only ones
    // included: without it the ↑↓ movement through rows like the skills'
    // folder paths looks dead even though the index moves fine. Read-only
    // rows just never get the text caret.
    const prefix = selected ? "▸ " : "  ";
    const label = field.label.padEnd(MENU_LABEL_WIDTH);
    const caret = selected && !field.readonly && !field.cycle ? "▏" : "";
    const text = `${prefix}${label} ${valueText}${caret}`;
    const rowInView = i - start;
    const color = selected
      ? field.readonly
        ? "\x1b[37m"
        : "\x1b[35;1m"
      : "\x1b[90m";
    lines.push(row(text, color, rowInView, rowInView >= thumbTop && rowInView < thumbTop + thumbLen));
    if (field.cycle) {
      // Split the hit area: clicking the name only selects the row, only a
      // click on the pill itself flips the switch. The pill starts one cell
      // after the padded label and is as wide as the rendered value.
      const nameEnd = left + 3 + displayWidth(prefix) + MENU_LABEL_WIDTH;
      regions.push({ row: lines.length - 1, xStart: left + 1, xEnd: nameEnd, group: groupIndex, field: i });
      const pillWidth = Math.max(1, Math.min(visibleLength(valueText), Math.max(0, left + width - 1 - nameEnd)));
      regions.push({
        row: lines.length - 1,
        xStart: nameEnd + 1,
        xEnd: nameEnd + pillWidth,
        group: groupIndex,
        field: i,
        fieldSwitch: true,
      });
    } else {
      regions.push({ row: lines.length - 1, xStart: left + 1, xEnd: left + width, group: groupIndex, field: i });
    }
    if (selected) {
      cursorRow = lines.length - 1;
      cursorCol = Math.min(left + width - 2, left + 3 + displayWidth(prefix) + MENU_LABEL_WIDTH + 1 + visibleLength(valueText));
    }
  }

  // Hint strip: a fixed-height area explaining the selected option, set
  // off by its own separator. A validation/save notice temporarily
  // replaces the hint (in red), which keeps the box the same size either way.
  const selected = groupSelected ? undefined : fields[Math.min(menu.index, Math.max(0, fields.length - 1))];
  const hintText = menu.notice
    ? `! ${menu.notice}`
    : selected?.hint ?? (groupSelected
      ? "Use ← / → to switch submenus. Press ↓ to select a field."
      : "This option has no description.");
  const hintColor = menu.notice ? "\x1b[31m" : "\x1b[90m";
  lines.push(`${padLeft}\x1b[36m├${"─".repeat(inner)}┤${RESET}${padRight}`);
  const hintLines = wrapPlain(hintText, textWidth);
  for (let h = 0; h < hintRows; h += 1) {
    lines.push(row(hintLines[h] ?? "", hintColor, -1, false));
  }

  // Bottom border.
  lines.push(`${padLeft}\x1b[36m└${"─".repeat(inner)}┘${RESET}${padRight}`);

  return { lines, cursorCol, cursorRow, regions };
}

/** A clickable row inside the memory popup: a record row or a button. */
interface MemoryRegion {
  row: number;
  xStart: number;
  xEnd: number;
  index?: number;
  action?: "new" | "edit" | "del" | "pin" | "close";
}

/**
 * Render the memory manager popup: a constant-size box whose body swaps
 * between the record list (scrolled, with an inline scrollbar), the full
 * view of one record, and the edit form. Below the body a button row and
 * a two-row hint strip stay put in every mode.
 */
function renderMemoryManager(
  mm: MemoryManagerState,
  cols: number,
  rows: number,
): { lines: string[]; regions: MemoryRegion[]; cursorCol: number; cursorRow: number } {
  const width = Math.max(24, Math.min(cols - 6, 100));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const inner = width - 2;
  // top border, separator, body, separator, buttons, 2 hint rows, bottom.
  const bodyRows = Math.max(4, rows - 3 - 2 - 7);

  const n = mm.records.length;
  const showBar = mm.mode === "list" && n > bodyRows;
  const textWidth = Math.max(8, inner - 1 - (showBar ? 2 : 0));
  const thumbLen = showBar ? Math.max(1, Math.round((bodyRows / n) * bodyRows)) : 0;
  const start = showBar
    ? Math.max(0, Math.min(mm.index - Math.floor(bodyRows / 2), n - bodyRows))
    : 0;
  const thumbTop = showBar
    ? Math.round((start / Math.max(1, n - bodyRows)) * (bodyRows - thumbLen))
    : 0;

  const padLeft = " ".repeat(left);
  const padRight = " ".repeat(Math.max(0, cols - left - width));
  const barFor = (thumb: boolean): string =>
    showBar ? `${thumb ? "\x1b[97m█" : "\x1b[90m│"}${RESET} ` : "";

  const row = (text: string, color: string, bar = ""): string => {
    const clipped = fitVisible(text, textWidth);
    const pad = Math.max(0, textWidth - visibleLength(clipped));
    return `${padLeft}\x1b[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET}${bar}\x1b[36m│${RESET}${padRight}`;
  };
  const fullRow = (l: string, m: string, r: string): string =>
    `${padLeft}\x1b[36m${l}${m.repeat(inner)}${r}${RESET}${padRight}`;

  const lines: string[] = [];
  const regions: MemoryRegion[] = [];
  let cursorCol = left + 3;
  let cursorRow = 0;

  // Title border.
  const title =
    mm.mode === "edit"
      ? ` memory — ${mm.editId === null ? "new record" : `edit #${mm.editId}`} `
      : ` memory records (${n}) `;
  lines.push(
    `${padLeft}\x1b[36m┌─${title}${"─".repeat(Math.max(0, width - 3 - title.length))}┐${RESET}${padRight}`,
  );
  lines.push(fullRow("├", "─", "┤"));

  if (mm.mode === "list") {
    for (let i = 0; i < bodyRows; i += 1) {
      const rec = mm.records[start + i];
      const bar = barFor(i >= thumbTop && i < thumbTop + thumbLen);
      if (!rec) {
        lines.push(
          row(i === 0 && n === 0 ? "no memories yet — press n to create one" : "", "\x1b[90m", bar),
        );
        continue;
      }
      const selected = start + i === mm.index;
      const label = rec.title || rec.content.replace(/\s+/g, " ");
      const text = `${selected ? "▸" : " "} #${String(rec.id).padStart(3)} \x1b[90m${rec.kind.padEnd(10)}${RESET}${rec.pinned ? " \x1b[33m●\x1b[0m" : "  "} ${label}`;
      lines.push(row(text, selected ? "\x1b[35;1m" : "\x1b[37m", bar));
      regions.push({ row: lines.length - 1, xStart: left + 1, xEnd: left + width, index: start + i });
    }
  } else if (mm.mode === "view") {
    const rec = mm.records[mm.index];
    if (rec) {
      const meta = `#${rec.id} · ${rec.kind}${rec.pinned ? " · pinned" : ""}${rec.tags ? ` · ${rec.tags}` : ""} · updated ${rec.updated.slice(0, 16)}${rec.source ? ` · from ${rec.source}` : ""}`;
      lines.push(row(meta, "\x1b[36m"));
      const contentLines = wrapPlain(rec.content, textWidth);
      const room = bodyRows - 1;
      for (let i = 0; i < room; i += 1) {
        const overflow = contentLines.length - room;
        const text =
          i === room - 1 && overflow > 0
            ? `${contentLines[i] ?? ""} … (+${overflow} more lines)`
            : contentLines[i] ?? "";
        lines.push(row(text, "\x1b[37m"));
      }
    } else {
      for (let i = 0; i < bodyRows; i += 1) lines.push(row("", "\x1b[90m"));
    }
  } else {
    // Edit form: kind / title / tags lines, then the content area.
    const fieldLine = (idx: number, label: string, value: string, caret: boolean): void => {
      const focused = mm.editField === idx;
      const text = `${focused ? "▸ " : "  "}${label.padEnd(7)} ${value}${caret && focused ? "▏" : ""}`;
      lines.push(row(text, focused ? "\x1b[35;1m" : "\x1b[90m"));
      if (focused && caret) {
        cursorRow = lines.length - 1;
        cursorCol = Math.min(left + width - 2, left + 3 + 2 + 7 + 1 + displayWidth(value));
      }
    };
    const pinMark = mm.editPinned
      ? "  \x1b[33m● pinned\x1b[0m"
      : "  \x1b[90m○ pinned\x1b[0m";
    fieldLine(0, "kind", `${mm.editKind}${pinMark}${mm.editField === 0 ? "   \x1b[90m←→ switch · p toggle\x1b[0m" : ""}`, false);
    fieldLine(1, "title", mm.editTitle, true);
    fieldLine(3, "tags", mm.editTags, true);
    const contentRows = Math.max(1, bodyRows - 3);
    const contentLines = wrapPlain(mm.editContent || " ", textWidth);
    const cStart = Math.max(0, contentLines.length - contentRows);
    for (let i = 0; i < contentRows; i += 1) {
      const text = contentLines[cStart + i] ?? "";
      const focused = mm.editField === 2;
      lines.push(row(i === 0 ? `content ${text}` : text, focused ? "\x1b[35;1m" : "\x1b[90m"));
      if (focused && cStart + i === contentLines.length - 1) {
        cursorRow = lines.length - 1;
        cursorCol = Math.min(
          left + width - 2,
          left + 3 + (i === 0 ? 8 : 0) + displayWidth(text) + 1,
        );
      }
    }
  }

  // Separator + button row.
  lines.push(fullRow("├", "─", "┤"));
  const buttons: { label: string; action?: MemoryRegion["action"] }[] =
    mm.mode === "edit"
      ? [
          { label: "[Tab] field" },
          { label: "[←→] kind" },
          { label: "[p] pin" },
          { label: "[Enter] save" },
          { label: "[Esc] cancel" },
        ]
      : [
          { label: "[n] new", action: "new" },
          { label: "[e] edit", action: "edit" },
          { label: "[d] delete", action: "del" },
          { label: "[p] pin", action: "pin" },
          { label: mm.mode === "view" ? "[Esc] back" : "[Esc] close", action: "close" },
        ];
  {
    const plain = buttons.map((b) => b.label).join("   ");
    const segs = buttons
      .map((b) => `\x1b[36;1m${b.label}${RESET}`)
      .join(`\x1b[90m   ${RESET}`);
    const pad = Math.max(0, textWidth - displayWidth(plain));
    lines.push(`${padLeft}\x1b[36m│${RESET} ${segs}${" ".repeat(pad)}${RESET}\x1b[36m│${RESET}${padRight}`);
    let x = left + 3;
    for (const b of buttons) {
      if (b.action) {
        regions.push({ row: lines.length - 1, xStart: x, xEnd: x + displayWidth(b.label) - 1, action: b.action });
      }
      x += displayWidth(b.label) + 3;
    }
  }

  // Two-row hint strip: a preview of the selection in list mode, the key
  // map in the other modes; a notice (red) temporarily replaces it.
  const hintText = mm.notice
    ? `! ${mm.notice}`
    : mm.mode === "list"
      ? mm.records[mm.index]?.content ?? ""
      : mm.mode === "view"
        ? "e edit · d delete · p pin · Esc back to the list"
        : "Tab moves between fields · ←→ cycles kind · p toggles pin (on the kind row) · Enter saves · Esc discards";
  const hintColor = mm.notice ? "\x1b[31m" : "\x1b[90m";
  const hintLines = wrapPlain(hintText, textWidth).slice(0, 2);
  for (let h = 0; h < 2; h += 1) lines.push(row(hintLines[h] ?? "", hintColor));

  lines.push(fullRow("└", "─", "┘"));
  return { lines, regions, cursorCol, cursorRow };
}

/**
 * Render the resume-session picker as a centered popup window: a titled box
 * listing recent sessions (newest first), scrolled with an inline scrollbar
 * around the selection. Each session row is a click target; the caller maps
 * the returned regions to absolute screen rows, like the config menu does.
 */
export function renderSessionPopup(
  popup: SessionPopupState,
  cols: number,
  rows: number,
): { lines: string[]; regions: { row: number; index: number }[] } {
  const width = Math.max(30, Math.min(cols - 4, 88));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const inner = width - 2;

  const chrome = 3; // top border, separator, bottom border
  const maxItems = Math.max(1, Math.min(popup.items.length, rows - 3 - 2 - chrome));
  const start = Math.max(
    0,
    Math.min(popup.index - Math.floor(maxItems / 2), Math.max(0, popup.items.length - maxItems)),
  );
  const showBar = popup.items.length > maxItems;
  const textWidth = Math.max(8, inner - 1 - (showBar ? 2 : 0));

  const thumbLen = showBar
    ? Math.max(1, Math.round((maxItems / popup.items.length) * maxItems))
    : 0;
  const thumbTop = showBar
    ? Math.round((start / Math.max(1, popup.items.length - maxItems)) * (maxItems - thumbLen))
    : 0;

  const padLeft = " ".repeat(left);
  const padRight = " ".repeat(Math.max(0, cols - left - width));

  const barFor = (thumb: boolean): string =>
    showBar ? `${thumb ? "\x1b[97m█" : "\x1b[90m│"}${RESET} ` : "";

  const row = (text: string, color: string, rowInView = -1, thumb = false): string => {
    const clipped = truncatePlain(text, textWidth);
    const pad = Math.max(0, textWidth - displayWidth(clipped));
    const bar = rowInView >= 0 ? barFor(thumb) : showBar ? `\x1b[90m│${RESET} ` : "";
    return `${padLeft}\x1b[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET}${bar}\x1b[36m│${RESET}${padRight}`;
  };

  const lines: string[] = [];
  const regions: { row: number; index: number }[] = [];

  // Top border with title.
  const title = ` resume session (${popup.items.length}) `;
  const titleFill = Math.max(0, inner - displayWidth(title));
  lines.push(`${padLeft}\x1b[36m┌${title}${"─".repeat(titleFill)}┐${RESET}${padRight}`);

  // Separator.
  lines.push(`${padLeft}\x1b[36m├${"─".repeat(inner)}┤${RESET}${padRight}`);

  // Session rows (scroll window around the selection).
  for (let i = start; i < start + maxItems; i += 1) {
    const item = popup.items[i];
    if (!item) break;
    const selected = i === popup.index;
    const prefix = selected ? "▸ " : "  ";
    const msgs = item.messages === 1 ? "1 msg" : `${item.messages} msgs`;
    const text =
      `${prefix}${item.updated}  ${truncatePlain(item.name, 28)}  ` +
      `${item.id.slice(0, 8)}  ${msgs}  ${item.model}${item.current ? "  (current)" : ""}`;
    const rowInView = i - start;
    lines.push(
      row(
        text,
        selected ? "\x1b[35;1m" : "\x1b[90m",
        rowInView,
        rowInView >= thumbTop && rowInView < thumbTop + thumbLen,
      ),
    );
    regions.push({ row: lines.length - 1, index: i });
  }

  // Bottom border.
  lines.push(`${padLeft}\x1b[36m└${"─".repeat(inner)}┘${RESET}${padRight}`);

  return { lines, regions };
}

/**
 * The /model picker: saved provider/server/model rows in a centered window.
 * The current connection is marked, and rows carry hit regions for mouse
 * selection just like the resume and undo pickers.
 */
export function renderModelPopup(
  popup: ModelPopupState,
  cols: number,
  rows: number,
): { lines: string[]; regions: { row: number; index: number }[] } {
  const width = Math.max(30, Math.min(cols - 4, 96));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const inner = width - 2;
  const chrome = 3;
  const maxItems = Math.max(1, Math.min(popup.items.length, rows - 3 - 2 - chrome));
  const start = Math.max(
    0,
    Math.min(popup.index - Math.floor(maxItems / 2), Math.max(0, popup.items.length - maxItems)),
  );
  const showBar = popup.items.length > maxItems;
  const textWidth = Math.max(8, inner - 1 - (showBar ? 2 : 0));
  const thumbLen = showBar
    ? Math.max(1, Math.round((maxItems / popup.items.length) * maxItems))
    : 0;
  const thumbTop = showBar
    ? Math.round((start / Math.max(1, popup.items.length - maxItems)) * (maxItems - thumbLen))
    : 0;
  const padLeft = " ".repeat(left);
  const padRight = " ".repeat(Math.max(0, cols - left - width));
  const barFor = (thumb: boolean): string =>
    showBar ? `${thumb ? "\x1b[97m█" : "\x1b[90m│"}${RESET} ` : "";
  const row = (text: string, color: string, rowInView = -1, thumb = false): string => {
    const clipped = truncatePlain(text, textWidth);
    const pad = Math.max(0, textWidth - displayWidth(clipped));
    const bar = rowInView >= 0 ? barFor(thumb) : showBar ? `\x1b[90m│${RESET} ` : "";
    return `${padLeft}\x1b[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET}${bar}\x1b[36m│${RESET}${padRight}`;
  };

  const lines: string[] = [];
  const regions: { row: number; index: number }[] = [];
  const title = ` select model (${popup.items.length}) `;
  const titleFill = Math.max(0, inner - displayWidth(title));
  lines.push(`${padLeft}\x1b[36m┌${title}${"─".repeat(titleFill)}┐${RESET}${padRight}`);
  lines.push(`${padLeft}\x1b[36m├${"─".repeat(inner)}┤${RESET}${padRight}`);

  for (let i = start; i < start + maxItems; i += 1) {
    const item = popup.items[i];
    if (!item) break;
    const selected = i === popup.index;
    const prefix = selected ? "▸ " : "  ";
    const current = item.current ? "  (current)" : "";
    const text = `${prefix}${item.provider} / ${item.server}  ${item.model}${current}`;
    const rowInView = i - start;
    lines.push(
      row(
        text,
        selected ? "\x1b[35;1m" : "\x1b[90m",
        rowInView,
        rowInView >= thumbTop && rowInView < thumbTop + thumbLen,
      ),
    );
    regions.push({ row: lines.length - 1, index: i });
  }

  lines.push(`${padLeft}\x1b[36m└${"─".repeat(inner)}┘${RESET}${padRight}`);
  return { lines, regions };
}

/**
 * The /undo history picker: a big centered window listing every prompt turn
 * with its clock stamp. Enter rolls the conversation back to the selected
 * row, f forks the chat there; rows carry hit regions so a click selects.
 */
export function renderUndoPopup(
  popup: UndoPopupState,
  cols: number,
  rows: number,
  titleOverride?: string,
): { lines: string[]; regions: { row: number; index: number }[] } {
  const width = Math.max(30, Math.min(cols - 4, 96));
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const inner = width - 2;

  const chrome = 3; // top border, separator, bottom border
  const maxItems = Math.max(1, Math.min(popup.items.length, rows - 3 - 2 - chrome));
  const start = Math.max(
    0,
    Math.min(popup.index - Math.floor(maxItems / 2), Math.max(0, popup.items.length - maxItems)),
  );
  const showBar = popup.items.length > maxItems;
  const textWidth = Math.max(8, inner - 1 - (showBar ? 2 : 0));

  const thumbLen = showBar
    ? Math.max(1, Math.round((maxItems / popup.items.length) * maxItems))
    : 0;
  const thumbTop = showBar
    ? Math.round((start / Math.max(1, popup.items.length - maxItems)) * (maxItems - thumbLen))
    : 0;

  const padLeft = " ".repeat(left);
  const padRight = " ".repeat(Math.max(0, cols - left - width));

  const barFor = (thumb: boolean): string =>
    showBar ? `${thumb ? "[97m█" : "[90m│"}${RESET} ` : "";

  const row = (text: string, color: string, rowInView = -1, thumb = false): string => {
    const clipped = truncatePlain(text, textWidth);
    const pad = Math.max(0, textWidth - displayWidth(clipped));
    const bar = rowInView >= 0 ? barFor(thumb) : showBar ? `[90m│${RESET} ` : "";
    return `${padLeft}[36m│${RESET} ${color}${clipped}${" ".repeat(pad)}${RESET}${bar}[36m│${RESET}${padRight}`;
  };

  const lines: string[] = [];
  const regions: { row: number; index: number }[] = [];

  const title = titleOverride ?? ` undo & fork (${popup.items.length}) `;
  const titleFill = Math.max(0, inner - displayWidth(title));
  lines.push(`${padLeft}[36m┌${title}${"─".repeat(titleFill)}┐${RESET}${padRight}`);
  lines.push(`${padLeft}[36m├${"─".repeat(inner)}┤${RESET}${padRight}`);

  for (let i = start; i < start + maxItems; i += 1) {
    const item = popup.items[i];
    if (!item) break;
    const selected = i === popup.index;
    const prefix = selected ? "▸ " : "  ";
    const clock = item.time || "        ";
    const text = `${prefix}#${String(item.turn).padStart(3)} ${clock}  ${item.preview}`;
    const rowInView = i - start;
    lines.push(
      row(
        text,
        selected ? "[35;1m" : "[90m",
        rowInView,
        rowInView >= thumbTop && rowInView < thumbTop + thumbLen,
      ),
    );
    regions.push({ row: lines.length - 1, index: i });
  }

  lines.push(`${padLeft}[36m└${"─".repeat(inner)}┘${RESET}${padRight}`);

  return { lines, regions };
}

/** The /jump picker shares the history rows, but only changes the viewport. */
export function renderJumpPopup(
  popup: JumpPopupState,
  cols: number,
  rows: number,
): { lines: string[]; regions: { row: number; index: number }[] } {
  return renderUndoPopup(popup, cols, rows, ` jump to message (${popup.items.length}) `);
}

export function renderFilePopup(
  popup: FilePopupState,
  cols: number,
  rows: number,
): string[] {
  const width = Math.max(20, cols);
  const maxItems = Math.max(1, Math.min(popup.matches.length, rows - 8));
  const start = Math.max(
    0,
    Math.min(popup.index - Math.floor(maxItems / 2), popup.matches.length - maxItems),
  );
  const shown = popup.matches.slice(start, start + maxItems);
  const windowIndex = popup.index - start;

  const label = popup.query ? `@ files: ${popup.query}` : "@ files";
  const topText = ` ${truncatePlain(label, width - 6)} `;
  const topFill = Math.max(0, width - 3 - topText.length);
  const lines: string[] = [
    `\x1b[36m┌─${topText}${"─".repeat(topFill)}┐${RESET}`,
  ];

  if (shown.length === 0) {
    const text = "  (no matching files)";
    const pad = Math.max(0, width - 2 - text.length);
    lines.push(`\x1b[90m│${text}${" ".repeat(pad)}│${RESET}`);
  } else {
    for (let i = 0; i < shown.length; i += 1) {
      const selected = i === windowIndex;
      const marker = selected ? "▸ " : "  ";
      const text = marker + shown[i];
      const pad = Math.max(0, width - 2 - text.length);
      lines.push(
        `${selected ? "\x1b[35;1m" : "\x1b[33m"}│${text}${" ".repeat(pad)}│${RESET}`,
      );
    }
  }

  lines.push(`\x1b[36m└${"─".repeat(width - 2)}┘${RESET}`);
  lines.push(
    `\x1b[90m${truncatePlain("↑↓ choose · Enter insert · Esc close", width)}${RESET}`,
  );

  return lines;
}

export function filePopupHeight(
  popup: FilePopupState | null,
  cols: number,
  rows: number,
): number {
  if (!popup) return 0;
  return renderFilePopup(popup, cols, rows).length;
}

export interface SlashPopupRender {
  lines: string[];
  regions: { row: number; index: number }[];
}

/** Render the command typeahead above the composer. */
export function renderSlashPopup(
  popup: SlashPopupState,
  cols: number,
  rows: number,
): SlashPopupRender {
  const width = Math.max(20, cols);
  const maxItems = Math.max(1, Math.min(popup.matches.length, rows - 8));
  const start = Math.max(
    0,
    Math.min(popup.index - Math.floor(maxItems / 2), popup.matches.length - maxItems),
  );
  const shown = popup.matches.slice(start, start + maxItems);
  const windowIndex = popup.index - start;
  const label = popup.query ? ` commands: ${popup.query} ` : " commands ";
  const topText = ` ${truncatePlain(label, width - 6)} `;
  const topFill = Math.max(0, width - 3 - topText.length);
  const lines: string[] = [
    `\x1b[36m┌─${topText}${"─".repeat(topFill)}┐${RESET}`,
  ];
  const regions: { row: number; index: number }[] = [];

  if (shown.length === 0) {
    const text = "  (no matching commands)";
    const pad = Math.max(0, width - 2 - text.length);
    lines.push(`\x1b[90m│${text}${" ".repeat(pad)}│${RESET}`);
  } else {
    for (let i = 0; i < shown.length; i += 1) {
      const selected = i === windowIndex;
      const marker = selected ? "▸ " : "  ";
      const text = truncatePlain(marker + shown[i], width - 2);
      const pad = Math.max(0, width - 2 - text.length);
      regions.push({ row: lines.length, index: start + i });
      lines.push(
        `${selected ? "\x1b[35;1m" : "\x1b[33m"}│${text}${" ".repeat(pad)}│${RESET}`,
      );
    }
  }

  lines.push(`\x1b[36m└${"─".repeat(width - 2)}┘${RESET}`);
  lines.push(
    `\x1b[90m${truncatePlain("↑↓ choose · Enter run · Tab insert · Esc close", width)}${RESET}`,
  );
  return { lines, regions };
}

export function slashPopupHeight(
  popup: SlashPopupState | null | undefined,
  cols: number,
  rows: number,
): number {
  if (!popup) return 0;
  return renderSlashPopup(popup, cols, rows).lines.length;
}

/** Rendered popup rows plus which rows belong to which choice. */
export interface SuggestionPopupRender {
  lines: string[];
  spans: { item: number; start: number; end: number }[];
}

export function renderSuggestionPopup(
  popup: SuggestionPopupState,
  cols: number,
  rows: number,
): SuggestionPopupRender {
  const width = Math.max(20, cols);
  const budget = Math.max(6, rows - 10);
  const topText = " next steps ";
  const lines: string[] = [
    `\x1b[36m┌─${topText}${"─".repeat(Math.max(0, width - 3 - topText.length))}┐${RESET}`,
  ];
  const spans: { item: number; start: number; end: number }[] = [];

  for (let i = 0; i < popup.items.length; i += 1) {
    const item = popup.items[i];
    // Each choice gets its title row plus wrapped explanation sublines in
    // normal white, so the option is actually understandable at a glance.
    const detailLines = item.detail ? wrapText(item.detail, width - 6) : [];
    // +2 reserves the bottom border and the key-hint row.
    if (lines.length + 1 + detailLines.length + 2 > budget) break;
    const selected = i === popup.index;
    const marker = selected ? "▸ " : "  ";
    const text = truncatePlain(`${marker}${i + 1}. ${item.title}`, width - 2);
    const pad = Math.max(0, width - 2 - text.length);
    const start = lines.length;
    lines.push(
      `${selected ? "\x1b[35;1m" : "\x1b[33m"}│${text}${" ".repeat(pad)}│${RESET}`,
    );
    for (const detail of detailLines) {
      const row = `    ${detail}`;
      const detailPad = Math.max(0, width - 2 - displayWidth(row));
      lines.push(`\x1b[36m│\x1b[0m${row}${" ".repeat(detailPad)}\x1b[36m│${RESET}`);
    }
    spans.push({ item: i, start, end: lines.length - 1 });
  }

  lines.push(`\x1b[36m└${"─".repeat(width - 2)}┘${RESET}`);
  lines.push(
    `\x1b[90m${truncatePlain("click · ↑↓ choose · Enter send · Esc close", width)}${RESET}`,
  );

  return { lines, spans };
}

export function suggestionPopupHeight(
  popup: SuggestionPopupState | null,
  cols: number,
  rows: number,
): number {
  if (!popup) return 0;
  return renderSuggestionPopup(popup, cols, rows).lines.length;
}

const INPUT_BG = "\x1b[48;5;236m";
const INPUT_FG = "\x1b[97m";
/** The subagent worker tab's band: the strip's only yellow, so a delegated
 *  conversation is unmistakable next to sessions and shell subtasks. */
const WORKER_BG = "\x1b[48;5;226m";
const INPUT_MAX_CONTENT_ROWS = 10;

function normalizeInput(input: string): string {
  return input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function normalizedCursor(input: string, cursor: number): number {
  let count = 0;
  let i = 0;
  while (i < cursor) {
    if (input[i] === "\r" && input[i + 1] === "\n") {
      count += 1;
      i += 2;
    } else if (input[i] === "\r" || input[i] === "\n") {
      count += 1;
      i += 1;
    } else {
      count += 1;
      i += 1;
    }
  }
  return count;
}

/**
 * Single-slot memo for the input box. A frame renders it up to three times
 * (transcriptForScreen, maxScrollOffset, renderScreen) with identical
 * arguments, and the wrap pass is grapheme-by-grapheme. Typing changes the
 * key, so the cache costs one extra comparison per keystroke and saves the
 * duplicate wraps on every redraw that does not touch the input.
 */
interface InputBoxCache {
  key: string;
  lines: string[];
  cursorRow: number;
  cursorCol: number;
}
let inputBoxCache: InputBoxCache | null = null;

export function renderInputBox(
  input: string,
  cursor: number,
  cols: number,
  rows: number,
  prompt = "❯ ",
  overwriteCursor = false,
): { lines: string[]; cursorRow: number; cursorCol: number } {
  const key =
    `${overwriteCursor ? 1 : 0}\x00${rows}\x00${cols}\x00${prompt.length}\x00${prompt}` +
    `\x00${cursor}\x00${input}`;
  const hit = inputBoxCache;
  if (hit && hit.key === key) return hit;
  const box = computeInputBox(input, cursor, cols, rows, prompt, overwriteCursor);
  inputBoxCache = { key, lines: box.lines, cursorRow: box.cursorRow, cursorCol: box.cursorCol };
  return inputBoxCache;
}

function computeInputBox(
  input: string,
  cursor: number,
  cols: number,
  rows: number,
  prompt = "❯ ",
  overwriteCursor = false,
): { lines: string[]; cursorRow: number; cursorCol: number } {
  const width = Math.max(20, cols);
  const prefixWidth = displayWidth(prompt);
  const maxContentRows = Math.max(1, Math.min(INPUT_MAX_CONTENT_ROWS, rows - 5));

  const normalized = normalizeInput(input);
  const normCursor = Math.min(Math.max(0, normalizedCursor(input, cursor)), normalized.length);
  const logicalLines = normalized.split("\n");

  // Wrap by display columns, never between the halves of a grapheme cluster:
  // a wide character at the edge moves to the next row instead of splitting.
  // Wrapping runs for a chosen text width: when content overflows, the
  // scroll track claims the last column and wrapping re-runs one column
  // narrower. A narrower wrap can only add visual rows, so the overflow
  // verdict of the first pass stands.
  const wrap = (textWidth: number) => {
    const visualLines: string[] = [];
    const visualStarts: number[] = []; // code-unit offset of each visual line
    let pos = 0;

    for (let li = 0; li < logicalLines.length; li += 1) {
      const line = logicalLines[li];

      if (line.length === 0) {
        visualStarts.push(pos);
        visualLines.push("");
      } else {
        let chunkStart = 0;
        let chunkWidth = 0;
        for (const cluster of graphemeClusters(line)) {
          const cw = clusterWidth(cluster.text);
          if (chunkWidth + cw > textWidth && chunkWidth > 0) {
            visualStarts.push(pos + chunkStart);
            visualLines.push(line.slice(chunkStart, cluster.start));
            chunkStart = cluster.start;
            chunkWidth = 0;
          }
          chunkWidth += cw;
        }
        visualStarts.push(pos + chunkStart);
        visualLines.push(line.slice(chunkStart));
      }

      pos += line.length;
      if (li < logicalLines.length - 1) pos += 1;
    }
    return { visualLines, visualStarts };
  };

  let textWidth = Math.max(1, width - prefixWidth);
  let wrapped = wrap(textWidth);
  const showBar = wrapped.visualLines.length > maxContentRows && textWidth > 1;
  if (showBar) {
    textWidth -= 1;
    wrapped = wrap(textWidth);
  }
  const { visualLines, visualStarts } = wrapped;

  // The visual line holding the cursor is the last one that starts at or
  // before it; the column is the display width of the text in between.
  let visualIndex = 0;
  for (let v = 0; v < visualStarts.length; v += 1) {
    if (visualStarts[v] <= normCursor) visualIndex = v;
    else break;
  }
  const visualLineStart = visualStarts[visualIndex];
  const visualLineEnd = visualLineStart + visualLines[visualIndex].length;
  const cursorOffset = Math.min(Math.max(normCursor, visualLineStart), visualLineEnd);
  const relativeCursorCol = Math.min(
    width - (showBar ? 1 : 0),
    1 + prefixWidth + displayWidth(normalized.slice(visualLineStart, cursorOffset)),
  );

  const totalLines = visualLines.length;
  const visibleRows = Math.min(maxContentRows, totalLines);
  const startLine = Math.max(
    0,
    Math.min(visualIndex - visibleRows + 1, totalLines - visibleRows),
  );
  const relativeCursorRow = visualIndex - startLine;
  const thumbLen = showBar
    ? Math.max(1, Math.round((visibleRows / totalLines) * visibleRows))
    : 0;
  const thumbTop = showBar
    ? Math.round((startLine / Math.max(1, totalLines - visibleRows)) * (visibleRows - thumbLen))
    : 0;

  const lines: string[] = [];
  // Overwrite mode draws the cursor itself: the terminal cursor is hidden
  // and the cell under it shows a dithered checkerboard block (▒) over the
  // character that typing would replace — full size, blinking in step with
  // the caller's blink phase.
  const cursorCell = relativeCursorCol - 1 - prefixWidth;

  for (let lineIndex = startLine; lineIndex < startLine + visibleRows; lineIndex += 1) {
    const chunk = visualLines[lineIndex] ?? "";
    const prefix = lineIndex === 0 ? prompt : " ".repeat(prefixWidth);
    let text = prefix + chunk;
    let plainWidth = prefixWidth + displayWidth(chunk);
    if (overwriteCursor && lineIndex === visualIndex) {
      let rep: { start: number; end: number; width: number } | null = null;
      let acc = 0;
      for (const cluster of graphemeClusters(chunk)) {
        if (acc >= cursorCell) {
          rep = { start: cluster.start, end: cluster.start + cluster.text.length, width: clusterWidth(cluster.text) };
          break;
        }
        acc += clusterWidth(cluster.text);
      }
      if (rep) {
        const before = chunk.slice(0, rep.start);
        const after = chunk.slice(rep.end);
        text = `${prefix}${before}\x1b[97m${"▒".repeat(rep.width)}${INPUT_FG}${after}`;
        plainWidth = prefixWidth + displayWidth(before) + rep.width + displayWidth(after);
      } else {
        // Cursor at end of line: the block lands on the first padding cell.
        text = `${prefix}${chunk}\x1b[97m▒${INPUT_FG}`;
        plainWidth = prefixWidth + displayWidth(chunk) + 1;
      }
    }
    const padding = Math.max(0, width - (showBar ? 1 : 0) - plainWidth);
    const rel = lineIndex - startLine;
    const barCell = showBar
      ? rel >= thumbTop && rel < thumbTop + thumbLen
        ? "[97m█"
        : "[90m│"
      : "";
    lines.push(
      `${INPUT_BG}${INPUT_FG}${text}${" ".repeat(padding)}${barCell}${RESET}`,
    );
  }

  return {
    lines,
    cursorRow: relativeCursorRow,
    cursorCol: relativeCursorCol,
  };
}

/**
 * The pending queued message as a strip rendered just above the input box:
 * a yellow label (with the shift-↑ hint) plus up to two dim content lines,
 * so what is waiting for the current turn stays visible without polluting
 * the transcript.
 */
/**
 * The expanded image preview: a centered box over the chat with the image
 * decoded to the popup's pixel budget (cols-10 wide, (rows-10)*2 tall).
 */
function renderImagePopup(
  popup: { path: string; crop?: ImageCrop | null; zoom?: number },
  cols: number,
  rows: number,
): string[] {
  const name = imageBaseName(popup.path);
  const gfx = imageMode() !== "blocks";
  const s = previewScale();
  const pw = Math.max(40, (cols - 10) * s.w);
  const ph = Math.max(40, (rows - 10) * s.h);
  const img = peekImage(popup.path, pw, ph, popup.crop ?? null);
  const place = gfx ? placementFor(decodeKey(popup.path, pw, ph, popup.crop ?? null)) : null;
  const boxWidth = Math.max(20, Math.min(cols - 4, ((place?.cols ?? img?.w) ?? 40) + 2));
  const lines: string[] = [];
  if (!img) {
    lines.push(fileBoxTopBorder(`image · ${name}`, boxWidth));
    lines.push(fileBoxContentLine(`\x1b[90mloading preview…${RESET}`, boxWidth));
    lines.push(fileBoxBottomBorder("Esc / click to close", boxWidth));
    return lines;
  }
  const zoomed = (popup.zoom ?? 1) > 1 && popup.crop;
  const pct = ` · ${Math.round((popup.zoom ?? 1) * 100)}%`;
  lines.push(fileBoxTopBorder(`image · ${name} · ${img.origW}×${img.origH}${zoomed ? pct : ""}`, boxWidth));
  const maxRows = Math.max(1, rows - 6);
  if (place) {
    const inner = Math.max(1, boxWidth - 2);
    for (let i = 0; i < Math.min(place.rows, maxRows); i += 1) {
      const content = (i === 0 ? kittyMarker(place) : "") + " ".repeat(place.cols);
      const pad = " ".repeat(Math.max(0, inner - place.cols));
      lines.push(`${FILE_BOX_BORDER}│${content}${pad}${RESET}${FILE_BOX_BORDER}│${RESET}`);
    }
  } else {
    for (const row of renderHalfBlocks(img).slice(0, maxRows)) {
      lines.push(fileBoxContentLine(row, boxWidth));
    }
  }
  // Footers truncate from the tail, so lead with the state-dependent hint.
  const footer = zoomed
    ? `arrows pan · +/-/0 zoom${pct} · s send view · o open · Esc / click to close`
    : "s send view · o open · Esc / click to close";
  lines.push(fileBoxBottomBorder(footer, boxWidth));
  return lines;
}

function renderQueued(queued: string, cols: number): string[] {
  const out = [`\x1b[33m\u23ce queued  (shift-\u2191 to edit)${RESET}`];
  const parts = queued
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const part of parts.slice(0, 2)) {
    out.push(`\x1b[90m  ${truncatePlain(part, cols - 2)}${RESET}`);
  }
  if (parts.length > 2) {
    out.push(`\x1b[90m  ${truncatePlain(`\u2026 +${parts.length - 2} more line(s)`, cols - 2)}${RESET}`);
  }
  return out;
}

interface JobMonitorRender {
  lines: string[];
  /** Column span of the "clear completed" chip, on the strip's first row. */
  clear: { xStart: number; xEnd: number } | null;
}

/**
 * Live monitor strip for the background shell jobs of the active tab: at most
 * three job lines — the NEWEST ones, since a long session accumulates dozens
 * of finished jobs and the oldest are the least interesting — each with its
 * task, elapsed seconds and the last output line seen so far. The jobs that
 * do not fit are counted on a summary row above them, which also carries a
 * `clear completed` chip whenever finished jobs are still listed: one click
 * sweeps every done job's strip line and header tab (running ones stay).
 * A finished job otherwise stays on the strip (green, elapsed time frozen at
 * its exit) until the user closes its tab.
 */
function renderJobMonitor(
  jobs: NonNullable<ScreenState["jobs"]>,
  cols: number,
): JobMonitorRender {
  const shown = jobs.slice(-3);
  const earlier = jobs.length - shown.length;
  const completed = jobs.filter((job) => job.done).length;
  const lines: string[] = [];
  let clear: { xStart: number; xEnd: number } | null = null;

  // Summary row: how many older jobs scrolled off, plus the sweep button.
  if (earlier > 0 || completed > 0) {
    let line = "\x1b[90m  ";
    let x = 3; // the two leading spaces occupy columns 1-2
    if (earlier > 0) {
      const text = `\u2026 +${earlier} earlier job${earlier > 1 ? "s" : ""}  `;
      line += text;
      x += displayWidth(text);
    }
    if (completed > 0) {
      const text = `[ clear ${completed} completed ]`;
      line += `\x1b[0m\x1b[90m[\x1b[37m\x1b[1m clear ${completed} completed \x1b[22m\x1b[90m]`;
      clear = { xStart: x, xEnd: x + displayWidth(text) - 1 };
    }
    lines.push(fitVisible(`${line}${RESET}`, cols));
  }

  for (const job of shown) {
    const command = truncatePlain(shellCommandSummary(job.command), 30);
    const tail = job.tail || "(no output yet)";
    const head = job.done
      ? `\x1b[92m$ shell ${job.id}${RESET}\x1b[90m · ${command} · done ${job.elapsedS}s${RESET}`
      : job.queued
        ? // Stacked behind the parallel-task cap: no elapsed time yet.
          `\x1b[38;5;244m$ shell ${job.id}${RESET}\x1b[90m · ${command} · queued${RESET}`
        : `\x1b[33m$ shell ${job.id}${RESET}\x1b[90m · ${command} · ${job.elapsedS}s${RESET}`;
    const line = `${head}  ↳ \x1b[37m${tail}${RESET}`;
    lines.push(fitVisible(line, cols));
  }
  return { lines, clear };
}

interface StartScreenRow {
  line: string;
  choice?: number;
  /** Row of the open persona chooser; drives its own click region. */
  persona?: number;
}

/** Pack short labels into rows of `size`, joined by the panel separator. */
function chunkRows(items: string[], size: number, sep = "  ·  "): string[] {
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size).join(sep));
  return rows;
}

// A dense, lowercase block wordmark: three rows using full, half and quarter blocks.
// The final glyph is an 'e': the same open 'c' shell with the middle line drawn
// out, rather than a closed box that reads as an 'o' with a flat top.
const CUCODE_BLOCK_ART = [
  "▖▀▀▀  █   █ ▖▀▀▀  ▖▀▀▀▗     █  ▖▀▀▀",
  "█     █   █ █     █   █ █▀▀▀█  █▀▀▀",
  "▘▄▄▄  ▘▄▄▄▝ ▘▄▄▄  ▘▄▄▄▝ ▙▄▄▄▜  ▘▄▄▄",
];

// The start window is a choice, not a transcript: nothing in it is code, so it
// does not borrow the code-span yellow, the tool amber or the reasoning grey.
// One palette, and the only colours in the window are the wordmark, the name
// being offered, and the dim meta text that says what a name is.
const START_LOGO = ENTRY_COLOR.user; // the same cyan the user's own lines wear
const START_TITLE = "\x1b[1;97m";
const START_BODY = INPUT_FG;
const START_META = "\x1b[90m";
const START_NAME = "\x1b[35m";
const START_NAME_ON = "\x1b[1;35m";

function centerStartLine(line: string, cols: number, width: number): string {
  const left = Math.max(0, Math.floor((cols - width) / 2));
  const right = Math.max(0, cols - left - width);
  return `${" ".repeat(left)}${line}${" ".repeat(right)}`;
}

function renderStartScreen(state: ScreenState, cols: number, rows: number) {
  const selected = state.startScreenIndex ?? 0;
  const inputBox = renderInputBox(state.input, state.cursor, cols, rows, "❯ ");
  const panelWidth = Math.max(1, Math.min(cols - 2, 64));
  const panelLeft = Math.max(0, Math.floor((cols - panelWidth) / 2));
  const accent = "\x1b[96m▍\x1b[39m";
  const panelRow = (
    text: string,
    color = INPUT_FG,
    choice?: number,
    persona?: number,
  ): StartScreenRow => ({
    // Tool calls use an accent bar and a dark band. The start menu uses the
    // same band geometry, but the input box's gray background instead.
    line: centerStartLine(
      toolBoxLine(`${color}${text}\x1b[0m`, panelWidth, accent, INPUT_BG),
      cols,
      panelWidth,
    ),
    choice,
    persona,
  });
  const blank = panelRow("");
  // Row pieces: a dim ordinal, the name in the window's one accent colour, and
  // dim meta text saying what that name is. The selected row's name (and its
  // marker) go bright, which is the only emphasis the window needs.
  const dim = (text: string): string => `${START_META}${text}${RESET}`;
  const nameStyle = (text: string, on: boolean): string => `${on ? START_NAME_ON : START_NAME}${text}${RESET}`;
  const optionRow = (
    index: number,
    label: string,
    meta: string,
    selected: boolean,
    personaRow?: number,
  ): StartScreenRow =>
    panelRow(
      `${selected ? `${START_NAME_ON}▸${RESET}` : " "} ${selected ? START_NAME_ON : START_META}${index + 1}.${RESET} ` +
        `${nameStyle(label, selected)}${meta ? dim(` ${meta}`) : ""}`,
      "",
      personaRow === undefined ? index : undefined,
      personaRow,
    );
  const pick = state.personaPick ?? null;
  const wizard = state.personaWizard ?? null;
  let title: StartScreenRow;
  let descriptions: StartScreenRow[];
  let choiceRows: StartScreenRow[];
  let hints: StartScreenRow[];
  let compactPanel: StartScreenRow[];

  if (wizard) {
    // The new-persona wizard is a stage of this same window: the band stays
    // put and only the panel text moves; the wordmark is the program start's
    // alone. A chooser that jumps to its own screen is how picking a persona
    // came to feel like a detour.
    title = panelRow(wizard.name ? `new persona · ${wizard.name}` : "new persona", START_TITLE);
    const chosenArchetype = archetypeById(wizard.archetype);
    descriptions =
      wizard.step === "name"
        ? [
            panelRow("Type a name for the persona, then Enter."),
            panelRow("It becomes the folder under ~/.cucode/personas."),
          ]
        : wizard.step === "archetype"
          ? [
              panelRow(`Step 1 of 3 · choose an archetype (now: ${chosenArchetype.name}).`),
              panelRow("Type a number or a name, then Enter."),
              ...chunkRows(
                ARCHETYPES.map((entry, index) =>
                  `${dim(`${index + 1}`)} ${nameStyle(entry.name, entry.id === chosenArchetype.id)}`,
                ),
                4,
                dim("  ·  "),
              ).map((row) => panelRow(row, START_BODY)),
            ]
          : wizard.step === "soul"
            ? [
                panelRow(`Step 2 of 3 · the SOUL.md prompt for ${chosenArchetype.name}.`),
                panelRow("Edit it in the input box below, then Enter to continue."),
                panelRow("An empty prompt keeps the archetype's own baseline."),
              ]
            : [
                panelRow("Step 3 of 3 · where this persona keeps its memory."),
                panelRow(
                  `${dim("  1. ")}${nameStyle("local", wizard.memory !== "global")}` +
                    dim(" · a private database in this folder, named after the persona"),
                ),
                panelRow(
                  `${dim("  2. ")}${nameStyle("global", wizard.memory === "global")}` +
                    dim(" · the shared store, one brain across every folder"),
                ),
                panelRow("Type local or global, then Enter. Enter alone chooses local."),
              ];
    choiceRows = [];
    hints = [panelRow("Enter to continue · /cancel goes back", "\x1b[38;5;251m")];
    compactPanel = [title, ...descriptions.slice(0, 2), hints[0]];
  } else if (pick) {
    title = panelRow("choose a persona", START_TITLE);
    descriptions = [
      panelRow("Chat mode talks to one person."),
      panelRow("Pick who answers, or type a new name below and press Enter."),
    ];
    choiceRows = pick.items.map((item, index) =>
      optionRow(
        index,
        item.name,
        item.isNew ? "" : `· ${item.archetype}${item.current ? " · answering now" : ""}`,
        index === pick.index,
        index,
      ),
    );
    hints = [panelRow("↑↓ select · Enter confirm · Esc back to modes", "\x1b[38;5;251m")];
    compactPanel = [title, ...choiceRows.slice(0, 6), hints[0]];
  } else {
    const surfaces = startScreenSurfaces();
    title = panelRow("choose a mode", START_TITLE);
    descriptions = surfaces.map((surface) =>
      panelRow(`${surface.label} · ${surface.description}`),
    );
    choiceRows = surfaces.map((surface, index) =>
      optionRow(index, surface.label, "", selected === index),
    );
    hints = [
      panelRow(
        `↑↓ select · ${surfaces.length > 2 ? "1-9" : "1/2"} choose · Enter confirm`,
        "\x1b[38;5;251m",
      ),
      panelRow("Type a message and Enter to enter code mode", "\x1b[38;5;251m"),
    ];
    compactPanel = [title, ...choiceRows, hints[0]];
  }
  const fullPanel = [title, blank, ...descriptions, blank, ...choiceRows, blank, ...hints];
  // The wordmark belongs to the program start alone: it heads the mode chooser
  // this window first shows, and nothing after it. Persona picking and the
  // new-persona wizard — at launch or mid-session — draw the same panel
  // without the ascii.
  const artBlock: StartScreenRow[] =
    pick || wizard
      ? []
      : [
          ...CUCODE_BLOCK_ART.map((text) => {
            // fitVisible clips without adding an ellipsis, keeping the wordmark
            // block-only even when the console is narrow. The logo wears the
            // same colour as the user's own transcript lines: it is the house,
            // not a tool.
            const clipped = fitVisible(text, cols).trimEnd();
            return {
              line: centerStartLine(`${START_LOGO}${clipped}${RESET}`, cols, displayWidth(clipped)),
            };
          }),
          { line: "" },
        ];
  const fullBlock = [...artBlock, ...fullPanel];
  const compactBlock = [...artBlock, ...compactPanel];
  const slashPopupRender = state.slashPopup ? renderSlashPopup(state.slashPopup, cols, rows) : null;
  const popupLines = slashPopupRender?.lines ?? [];
  const inputStart = Math.max(0, rows - 1 - inputBox.lines.length - popupLines.length);
  let block: StartScreenRow[];
  if (fullBlock.length <= inputStart) block = fullBlock;
  else if (compactBlock.length <= inputStart) block = compactBlock;
  else if (compactPanel.length <= inputStart) block = compactPanel;
  else block = choiceRows.slice(0, inputStart);

  const top = Math.max(0, Math.floor((inputStart - block.length) / 2));
  const lines: string[] = Array.from({ length: top }, () => "");
  const clickRegions: ClickRegion[] = [];
  for (const row of block) {
    if (row.choice !== undefined) {
      clickRegions.push({
        start: lines.length + 1,
        end: lines.length + 1,
        entryIndex: -1,
        xStart: panelLeft + 1,
        xEnd: panelLeft + panelWidth,
        startScreenChoice: row.choice,
      });
    } else if (row.persona !== undefined) {
      clickRegions.push({
        start: lines.length + 1,
        end: lines.length + 1,
        entryIndex: -1,
        xStart: panelLeft + 1,
        xEnd: panelLeft + panelWidth,
        startScreenPersona: row.persona,
      });
    }
    lines.push(row.line);
  }
  while (lines.length < inputStart) lines.push("");
  if (slashPopupRender) {
    for (let i = 0; i < popupLines.length; i += 1) {
      const region = slashPopupRender.regions.find((candidate) => candidate.row === i);
      if (region) {
        clickRegions.push({
          start: lines.length + 1,
          end: lines.length + 1,
          entryIndex: -1,
          slashIndex: region.index,
        });
      }
      lines.push(popupLines[i]);
    }
  }
  const actualInputStart = lines.length;
  lines.push(...inputBox.lines);
  lines.push(renderStatus(state, cols));
  return {
    lines,
    cursorRow: actualInputStart + inputBox.cursorRow + 1,
    cursorCol: inputBox.cursorCol,
    clickRegions,
    scrollbar: null,
  };
}

export function renderScreen(state: ScreenState): {
  lines: string[];
  cursorRow: number;
  cursorCol: number;
  clickRegions: ClickRegion[];
  scrollbar: ScrollbarInfo | null;
} {
  const cols = Math.max(20, state.cols);
  const rows = Math.max(8, state.rows);
  // A menu or editor opened from the chooser is an overlay, not a reason to
  // hide it behind the chooser. This also keeps direct renderer tests and
  // embedders that install a menu on a fresh state working normally.
  if (state.startScreen && !state.menu && !state.memoryPopup && !state.promptEdit) {
    return renderStartScreen(state, cols, rows);
  }
  // A persona chooser opened mid-session (from /chat, /persona, or a click on
  // the status row's CHAT segment) draws through the start window itself, minus
  // the wordmark: changing who answers is the same decision as the one made at
  // launch, so it gets the same surface rather than a look-alike popup.
  if (state.personaPick && !state.menu && !state.memoryPopup && !state.promptEdit) {
    return renderStartScreen(state, cols, rows);
  }
  // The new-persona wizard is a stage of that same window at any hour: one
  // panel, no ascii. The wordmark belongs to the program start's first frame.
  if (state.personaWizard) return renderStartScreen(state, cols, rows);
  // The status segments feed the status row in every branch below plus the
  // click-region sizing: computed once per frame.
  const segs = statusSegments(state);
  const header = renderHeaderTabs(state.tabs ?? [], cols, state.tabScroll ?? 0, {
    blackSessionGaps: true,
  });
  const sessionHeader = state.sessionTabs
    ? renderHeaderTabs(state.sessionTabs, cols, state.sessionTabScroll ?? 0, {
        prefix: "",
        wordmark: false,
        newButton: false,
        blackSessionGaps: true,
      })
    : null;
  const headerRegions: ClickRegion[] = [];
  const addHeaderRegions = (regions: HeaderRegion[], row: number): void => {
    for (const r of regions) {
      headerRegions.push({
        start: row,
        end: row,
        entryIndex: -1,
        xStart: r.xStart,
        xEnd: r.xEnd,
        tabIndex: r.tab?.kind === "session" ? r.tab.index : undefined,
        jobId: r.tab?.jobId,
        workerId: r.tab?.workerId,
        ownerIndex: r.tab?.owner,
        tabClose: r.close,
        headerAction: r.action,
        sessionView: r.tab?.view,
      });
    }
  };
  addHeaderRegions(header.regions, 1);
  const lines: string[] = [header.line];
  if (sessionHeader) {
    addHeaderRegions(sessionHeader.regions, 2);
    lines.push(sessionHeader.line);
  }
  const headerCount = lines.length;
  const popupArea = Math.max(1, rows - 2 - headerCount);

  // The prompt editor is the topmost window: it opens from the config menu
  // and owns keys and mouse while it is up.
  if (state.promptEdit) {
    const ed = renderPromptEditor(state.promptEdit, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - ed.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of ed.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");
    lines.push(`\x1b[90m${truncatePlain(PROMPT_EDITOR_HELP, cols)}${RESET}`);
    lines.push(renderStatus(state, cols, segs));
    const cursorRow = Math.min(rows - 2, headerCount + top + ed.cursorRow + 1);
    return {
      lines,
      cursorRow,
      cursorCol: ed.cursorCol,
      clickRegions: headerRegions,
      scrollbar: null,
    };
  }

  // The memory manager layers over the config menu: while it is open the
  // menu state is kept but hidden, and the manager owns keys and clicks.
  if (state.memoryPopup) {
    const mm = renderMemoryManager(state.memoryPopup, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - mm.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of mm.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");

    const clickRegions: ClickRegion[] = [];
    for (const region of mm.regions) {
      const screenRow = headerCount + top + region.row + 1; // 1-based
      if (screenRow > rows - 2) break;
      clickRegions.push({
        start: screenRow,
        end: screenRow,
        entryIndex: -1,
        xStart: region.xStart,
        xEnd: region.xEnd,
        memoryIndex: region.index,
        memoryAction: region.action,
      });
    }

    lines.push(
      `\x1b[90m${truncatePlain("↑↓ select · Enter view · n new · e edit · d delete · p pin · Esc close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));
    const cursorRow = Math.min(rows - 2, headerCount + top + mm.cursorRow + 1);
    return { lines, cursorRow, cursorCol: mm.cursorCol, clickRegions: [...headerRegions, ...clickRegions], scrollbar: null };
  }

  if (state.menu?.open) {
    const menu = renderMenu(state.menu, cols, rows);
    // Vertically center the popup between the header and the help/status rows.
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - menu.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of menu.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");
    lines.push(
      `\x1b[90m${truncatePlain("↑ name bar · ←→ submenu · Tab / ↑↓ select · click a name selects, click the ● switch flips · Enter save · Esc close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));

    // Map popup-local hit regions to absolute screen rows for mouse support.
    const clickRegions: ClickRegion[] = [];
    for (const region of menu.regions) {
      const screenRow = headerCount + top + region.row + 1; // 1-based
      if (screenRow > rows - 2) break;
      clickRegions.push({
        start: screenRow,
        end: screenRow,
        xStart: region.xStart,
        xEnd: region.xEnd,
        entryIndex: -1,
        menuGroup: region.group,
        menuField: region.field,
        fieldSwitch: region.fieldSwitch,
      });
    }

    const cursorRow = Math.min(rows - 2, headerCount + top + menu.cursorRow + 1);
    return { lines, cursorRow, cursorCol: menu.cursorCol, clickRegions: [...headerRegions, ...clickRegions], scrollbar: null };
  }

  // Expanded image preview: centered over the chat area, like the menu popup.
  if (state.imagePopup) {
    const pop = renderImagePopup(state.imagePopup, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - pop.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of pop) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");
    lines.push(
      `\x1b[90m${truncatePlain("Esc or click anywhere to close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));
    return { lines, cursorRow: rows - 1, cursorCol: 1, clickRegions: headerRegions, scrollbar: null };
  }

  // Saved provider/model picker: centered over the chat like the other pickers.
  if (state.modelPopup) {
    const pop = renderModelPopup(state.modelPopup, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - pop.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of pop.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");

    const modelClickRegions: ClickRegion[] = [];
    for (const region of pop.regions) {
      const screenRow = headerCount + top + region.row + 1; // 1-based
      if (screenRow > rows - 2) break;
      modelClickRegions.push({
        start: screenRow,
        end: screenRow,
        entryIndex: -1,
        modelIndex: region.index,
      });
    }

    lines.push(
      `\x1b[90m${truncatePlain("↑↓ select · Enter use model · Esc close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));
    return { lines, cursorRow: rows - 1, cursorCol: 1, clickRegions: [...headerRegions, ...modelClickRegions], scrollbar: null };
  }

  // User-message jump picker: same centered treatment as the history picker.
  if (state.jumpPopup) {
    const pop = renderJumpPopup(state.jumpPopup, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - pop.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of pop.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");

    const jumpClickRegions: ClickRegion[] = [];
    for (const region of pop.regions) {
      const screenRow = headerCount + top + region.row + 1; // 1-based
      if (screenRow > rows - 2) break;
      jumpClickRegions.push({
        start: screenRow,
        end: screenRow,
        entryIndex: -1,
        jumpIndex: region.index,
      });
    }

    lines.push(
      `\x1b[90m${truncatePlain("↑↓ select · Enter jump · Esc close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));
    return { lines, cursorRow: rows - 1, cursorCol: 1, clickRegions: [...headerRegions, ...jumpClickRegions], scrollbar: null };
  }

  // Undo & fork history picker: same centered treatment as the resume picker.
  if (state.undoPopup) {
    const pop = renderUndoPopup(state.undoPopup, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - pop.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of pop.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");

    const undoClickRegions: ClickRegion[] = [];
    for (const region of pop.regions) {
      const screenRow = headerCount + top + region.row + 1; // 1-based
      if (screenRow > rows - 2) break;
      undoClickRegions.push({
        start: screenRow,
        end: screenRow,
        entryIndex: -1,
        undoIndex: region.index,
      });
    }

    lines.push(
      `[90m${truncatePlain("↑↓ select · Enter undo at row · f fork at row · Esc close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));
    return { lines, cursorRow: rows - 1, cursorCol: 1, clickRegions: [...headerRegions, ...undoClickRegions], scrollbar: null };
  }

  // Resume-session picker: centered over the chat area, like the menu popup.
  if (state.sessionPopup) {
    const pop = renderSessionPopup(state.sessionPopup, cols, rows);
    const area = popupArea;
    const top = Math.max(0, Math.floor((area - pop.lines.length) / 2));
    while (lines.length < headerCount + top) lines.push("");
    for (const line of pop.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");

    // Map popup-local hit regions to absolute screen rows for mouse support.
    const clickRegions: ClickRegion[] = [];
    for (const region of pop.regions) {
      const screenRow = headerCount + top + region.row + 1; // 1-based
      if (screenRow > rows - 2) break;
      clickRegions.push({
        start: screenRow,
        end: screenRow,
        entryIndex: -1,
        sessionIndex: region.index,
      });
    }

    lines.push(
      `\x1b[90m${truncatePlain("↑↓ select · Enter resume · Esc close", cols)}${RESET}`,
    );
    lines.push(renderStatus(state, cols, segs));
    return { lines, cursorRow: rows - 1, cursorCol: 1, clickRegions: [...headerRegions, ...clickRegions], scrollbar: null };
  }

  const slashPopup = state.slashPopup ? renderSlashPopup(state.slashPopup, cols, rows) : null;
  const suggestionPopup =
    !state.filePopup && !state.slashPopup && state.suggestions
      ? renderSuggestionPopup(state.suggestions, cols, rows)
      : null;
  const popupLines = slashPopup?.lines ?? (state.filePopup
    ? renderFilePopup(state.filePopup, cols, rows)
    : (suggestionPopup?.lines ?? []));
  const confirmAsk = state.confirm
    ? `? ${state.confirm}${state.confirmChoices ?? " [y/N] "} `
    : "";
  const inputBox = state.confirm
    ? renderInputBox(confirmAsk, confirmAsk.length, cols, rows, "")
    : renderInputBox(
        state.input,
        state.cursor,
        cols,
        rows,
        "❯ ",
        !state.confirm &&
          !state.shellPick &&
          !state.thinkPick &&
          !!(state.overwrite && state.cursorBlinkOn !== false),
      );

  // Queued messages sit just above the input box; shift-↑ moves them back
  // for editing (see handleKey). The transcript gives up those rows.
  const queueLines = state.queued?.trim() ? renderQueued(state.queued, cols) : [];
  // Background jobs of this tab get a live strip between the transcript and
  // the queue/input area; the spinner tick redraws it as output arrives.
  const jobStrip = state.jobs?.length
    ? renderJobMonitor(state.jobs, cols)
    : { lines: [] as string[], clear: null };
  const jobLines = jobStrip.lines;
  // Status-row pickers are rendered later as overlays, so opening either one
  // does not move the chat or input box.
  const thinkPickRender = state.thinkPick
    ? renderThinkPick(state.thinkPick.index, state.thinkPick.levels, cols, state.thinkPick.defaultLevel ?? null, {
        descriptions: state.thinkPick.descriptions ?? undefined,
        extended: state.thinkPick.extended ?? undefined,
        rows,
      })
    : null;
  const shellPickRender = state.thinkPick
    ? null
    : state.shellPick
      ? renderShellPick(state.shellPick.index, cols)
      : null;
  // The ask_user popup keeps its reserved slot directly above the input box;
  // transcript rows yield for the model's question and choices.
  const ask = state.askUser
    ? renderAskUser(state.askUser.question, state.askUser.options, state.askUser.index, cols)
    : null;
  const askLines = ask ? ask.lines : [];

  const area = Math.max(
    0,
    rows - 1 - headerCount - popupLines.length - inputBox.lines.length - queueLines.length - jobLines.length -
      askLines.length,
  );
  const transcriptDetails =
    state.transcript ?? fitTranscript(state.entries, cols, state.config, area, transcriptViewFor(state));
  const transcript = transcriptDetails.lines;
  const maxOffset = Math.max(0, transcript.length - area);
  const offset = Math.min(Math.max(0, state.scrollOffset), maxOffset);
  const start = Math.max(0, transcript.length - area - offset);
  const visibleCount = Math.min(area, Math.max(0, transcript.length - start));

  const showBar = transcriptDetails.showBar && visibleCount > 0;
  const thumbLen = showBar
    ? Math.max(1, Math.round((visibleCount / transcript.length) * visibleCount))
    : 0;
  const thumbTop = showBar
    ? Math.round((start / Math.max(1, transcript.length - visibleCount)) * (visibleCount - thumbLen))
    : 0;

  for (let i = 0; i < visibleCount; i += 1) {
    const line = transcript[start + i];
    if (!showBar) {
      lines.push(line);
      continue;
    }
    const inThumb = i >= thumbTop && i < thumbTop + thumbLen;
    const bar = inThumb ? "\x1b[97m█" : "\x1b[90m│";
    lines.push(`${fitVisible(line, cols - 1)}${bar}${RESET}`);
  }

  const scrollbar: ScrollbarInfo | null = showBar
    ? {
        col: cols,
        top: headerCount + 1,
        height: visibleCount,
        thumbTop,
        thumbLen,
        total: transcript.length,
        area: visibleCount,
        start,
      }
    : null;

  const clickRegions: ClickRegion[] = [...headerRegions];
  for (const region of transcriptDetails.regions) {
    const regionStart = Math.max(region.start, start);
    const regionEnd = Math.min(region.end, start + visibleCount - 1);
    if (regionStart <= regionEnd) {
      clickRegions.push({
        start: headerCount + 1 + (regionStart - start),
        end: headerCount + 1 + (regionEnd - start),
        entryIndex: region.entryIndex,
      });
    }
  }

  const beforeInput =
    rows - 1 - inputBox.lines.length - queueLines.length - jobLines.length - askLines.length;
  const popupStart = Math.max(lines.length, beforeInput - popupLines.length);
  while (lines.length < popupStart) lines.push("");
  if (slashPopup) {
    for (let i = 0; i < popupLines.length; i += 1) {
      if (lines.length >= beforeInput) break;
      const region = slashPopup.regions.find((candidate) => candidate.row === i);
      if (region) {
        clickRegions.push({
          start: lines.length + 1,
          end: lines.length + 1,
          entryIndex: -1,
          slashIndex: region.index,
        });
      }
      lines.push(popupLines[i]);
    }
  } else if (suggestionPopup) {
    for (let i = 0; i < popupLines.length; i += 1) {
      if (lines.length >= beforeInput) break;
      const span = suggestionPopup.spans.find(
        (candidate) => i >= candidate.start && i <= candidate.end,
      );
      if (span) {
        clickRegions.push({
          start: lines.length + 1,
          end: lines.length + 1,
          entryIndex: -1,
          suggestionIndex: span.item,
        });
      }
      lines.push(popupLines[i]);
    }
  } else {
    for (const line of popupLines) {
      if (lines.length < beforeInput) lines.push(line);
    }
  }
  while (lines.length < beforeInput) lines.push("");
  // The strip's summary row carries the "clear completed" chip: register it
  // as a click target on that row.
  const jobTop = lines.length + 1; // 1-based row of the strip's first line
  for (const line of jobLines) lines.push(line);
  if (jobStrip.clear) {
    clickRegions.push({
      start: jobTop,
      end: jobTop,
      xStart: jobStrip.clear.xStart,
      xEnd: jobStrip.clear.xEnd,
      entryIndex: -1,
      jobClear: true,
    });
  }
  for (const line of queueLines) lines.push(line);
  if (ask && state.askUser) {
    const askTop = lines.length; // 0-based row of the ask box's top border
    for (const line of askLines) lines.push(line);
    // The renderer reports each option's own rows (a wrapped option owns
    // several): a click anywhere in that block answers it immediately,
    // matching the digit shortcut.
    ask.optionRows.forEach((rows, i) => {
      clickRegions.push({
        start: askTop + rows.start,
        end: askTop + rows.end,
        xStart: ask.left + 1,
        xEnd: ask.left + ask.width,
        entryIndex: -1,
        askUserOption: i,
      });
    });
  }

  const inputStart = lines.length;
  for (const line of inputBox.lines) lines.push(line);
  lines.push(renderStatus(state, cols, segs));
  // The tok/s segment at the left of the status row is a toggle button,
  // and the shell segment opens the tool-shell picker.
  {
    const row = lines.length; // 1-based row of the status line just pushed
    clickRegions.push({
      start: row,
      end: row,
      xStart: 1,
      xEnd: displayWidth(segs.speed) + 1,
      entryIndex: -1,
      speedToggle: true,
    });
    const sep = displayWidth("  ·  ");
    // The row is built by joining the segments that are not empty, so the hit
    // regions have to walk that same list. Chat mode carries no thinking
    // readout, and reserving its separator anyway slid the shell and mode
    // buttons a few columns to the right of what the user actually sees.
    let cursor = 1;
    const spanOf = (text: string): { start: number; width: number } => {
      const start = cursor;
      cursor += displayWidth(text) + sep;
      return { start, width: displayWidth(text) };
    };
    spanOf(segs.speed); // the tok/s segment keeps its own region above
    const ctxSpan = spanOf(segs.ctx);
    const thinkSpan = segs.thinking !== "" ? spanOf(segs.thinking) : null;
    const shellSpan = spanOf(segs.shell);
    const modeSpan = spanOf(segs.mode);
    clickRegions.push({
      start: row,
      end: row,
      xStart: ctxSpan.start,
      xEnd: ctxSpan.start + ctxSpan.width - 1,
      entryIndex: -1,
      ctxStats: true,
    });
    if (thinkSpan) {
      clickRegions.push({
        start: row,
        end: row,
        xStart: thinkSpan.start,
        xEnd: thinkSpan.start + thinkSpan.width - 1,
        entryIndex: -1,
        thinkPick: true,
      });
    }
    clickRegions.push({
      start: row,
      end: row,
      xStart: shellSpan.start,
      xEnd: shellSpan.start + shellSpan.width,
      entryIndex: -1,
      shellPick: true,
    });
    // The mode indicator is a button. A surface that owns the segment says what
    // clicking it does: flip plan/build, or open the persona chooser.
    const surface = surfaceFor(state.cucodeMode ?? "code");
    clickRegions.push({
      start: row,
      end: row,
      xStart: modeSpan.start,
      xEnd: modeSpan.start + modeSpan.width,
      entryIndex: -1,
      ...(surface?.statusClick === "persona" ? { personaToggle: true } : { modeToggle: true }),
    });
  }

  // Session stats float: a borderless rectangle using the same background
  // the input box has, centered over the chat; the conversation stays
  // visible and live around it, and every covered row gets a statsBox hit
  // region so clicks inside stay inert (text: drag to select, right-click
  // to copy).
  if (state.statsRows && state.statsRows.length) {
    const box = statsBoxCells(state.statsRows, cols);
    const areaTop = headerCount + 1; // chat lives below both header bars
    const areaBottom = inputStart; // 1-based rows 2 .. inputStart
    const top = Math.max(
      areaTop,
      areaTop + Math.floor((areaBottom - areaTop + 1 - box.rows.length) / 2),
    );
    for (let i = 0; i < box.rows.length; i += 1) {
      const row = top + i; // 1-based
      if (row > areaBottom || row > rows - 2) break;
      lines[row - 1] = paintRange(
        lines[row - 1] ?? "",
        box.left + 1,
        box.width,
        box.rows[i],
      );
      clickRegions.push({
        start: row,
        end: row,
        xStart: box.left + 1,
        xEnd: box.left + box.width,
        entryIndex: -1,
        statsBox: true,
      });
    }
  }

  // Status-row pickers float over the transcript instead of taking row slots,
  // bottom-aligned immediately above the input box. Paint only the box's cells,
  // leaving the chat visible on both sides, and put their hit regions ahead of
  // the underlying transcript regions.
  const overlayPick = thinkPickRender ?? shellPickRender;
  if (overlayPick) {
    const box = overlayPick;
    const areaTop = headerCount + 1;
    const areaBottom = inputStart; // 1-based rows 2 .. inputStart
    const top = Math.max(areaTop, areaBottom - box.boxLines.length + 1);
    const overlayRegions: ClickRegion[] = [];
    for (let i = 0; i < box.boxLines.length; i += 1) {
      const row = top + i; // 1-based
      if (row > areaBottom || row > rows - 2) break;
      lines[row - 1] = paintRange(
        lines[row - 1] ?? "",
        box.left + 1,
        box.width,
        box.boxLines[i],
      );
      const option = box.optionRows.find(
        (candidate) => i >= candidate.start && i <= candidate.end,
      );
      const optionRegion = thinkPickRender
        ? option
          ? { thinkPickOption: option.option }
          : { thinkPick: true }
        : option
          ? { shellPickOption: option.option }
          : { shellPick: true };
      overlayRegions.push({
        start: row,
        end: row,
        xStart: box.left + 1,
        xEnd: box.left + box.width,
        entryIndex: -1,
        ...optionRegion,
      });
    }
    clickRegions.unshift(...overlayRegions);
  }

  return {
    lines,
    cursorRow: inputStart + inputBox.cursorRow + 1,
    cursorCol: inputBox.cursorCol,
    clickRegions,
    scrollbar,
  };
}
