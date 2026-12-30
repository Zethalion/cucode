import { state } from "./sessions";
import { slashCommandsForSurface } from "./surfaces";
import { copyToClipboard, openThinkPick, selection } from "./input";
// (phase 7) moved to input.ts:
// The composer: keys and mouse over the input box and the system-prompt
// editor (selection model, word motion, slash completion, history recall).
// Carved from main.ts in the main-split refactor, verbatim; nothing here
// rebinds a binding that stays behind, so no seams.

import { slashCommandsForMode } from "./helptext";
import { listPersonas } from "./personas";
import { config } from "./config";
import { discoverSkills } from "./skills";
import { Key } from "./keys";
import { applyPromptEditor, editorLines, editorOffsetAt, promptSelection } from "./menu";
import { cols, drawInputOnly, drawNow, rows, setStatusNote } from "./render";
import { promptEditorLayout } from "./ui";
import { info } from "./main";


export function handlePromptKey(key: Key): void {
  const ed = state.promptEdit;
  if (!ed) return;
  if (key.kind === "esc") {
    state.promptEdit = null;
    info("Prompt editor closed; the menu keeps the old text.");
    drawNow();
    return;
  }
  if (key.kind === "enter" || key.kind === "ctrl-s") {
    applyPromptEditor();
    return;
  }
  if (key.kind === "ctrl-c") {
    const sel = promptSelection(ed);
    const text = sel ? ed.text.slice(sel.start, sel.end) : ed.text;
    void copyToClipboard(text);
    setStatusNote(`Copied ${text.length} characters`);
    return;
  }
  if (key.kind === "ctrl-a") {
    ed.anchor = 0;
    ed.caret = ed.text.length;
    drawNow();
    return;
  }
  const lines = editorLines(ed);
  const lineOf = (offset: number): number => {
    for (let i = 0; i < lines.length; i += 1) {
      if (offset >= lines[i].start && offset <= lines[i].end) return i;
    }
    return Math.max(0, lines.length - 1);
  };
  const sel = promptSelection(ed);
  const replaceSel = (): boolean => {
    if (!sel) return false;
    ed.text = ed.text.slice(0, sel.start) + ed.text.slice(sel.end);
    ed.caret = sel.start;
    ed.anchor = null;
    return true;
  };
  const collapse = (toStart: boolean): boolean => {
    if (!sel) return false;
    ed.caret = toStart ? sel.start : sel.end;
    ed.anchor = null;
    return true;
  };
  switch (key.kind) {
    case "char":
      replaceSel();
      ed.text = ed.text.slice(0, ed.caret) + key.ch + ed.text.slice(ed.caret);
      ed.caret += key.ch.length;
      break;
    case "paste": {
      replaceSel();
      const pasted = key.text.replace(/\r\n?/g, "\n");
      ed.text = ed.text.slice(0, ed.caret) + pasted + ed.text.slice(ed.caret);
      ed.caret += pasted.length;
      break;
    }
    case "backspace":
      if (!replaceSel() && ed.caret > 0) {
        ed.text = ed.text.slice(0, ed.caret - 1) + ed.text.slice(ed.caret);
        ed.caret -= 1;
      }
      break;
    case "delete":
      if (!replaceSel() && ed.caret < ed.text.length) {
        ed.text = ed.text.slice(0, ed.caret + 1) + ed.text.slice(ed.caret + 1);
      }
      break;
    case "left":
      if (!collapse(true)) ed.caret = Math.max(0, ed.caret - 1);
      break;
    case "right":
      if (!collapse(false)) ed.caret = Math.min(ed.text.length, ed.caret + 1);
      break;
    case "home":
      ed.caret = lines[lineOf(ed.caret)].start;
      ed.anchor = null;
      break;
    case "end":
      ed.caret = lines[lineOf(ed.caret)].end;
      ed.anchor = null;
      break;
    case "ctrl-home":
      ed.caret = 0;
      ed.anchor = null;
      break;
    case "ctrl-end":
      ed.caret = ed.text.length;
      ed.anchor = null;
      break;
    case "up":
    case "down": {
      const li = lineOf(ed.caret);
      const ni = Math.max(0, Math.min(lines.length - 1, li + (key.kind === "up" ? -1 : 1)));
      if (ni !== li) {
        const col = ed.caret - lines[li].start;
        ed.caret = Math.min(lines[ni].end, lines[ni].start + col);
        ed.anchor = null;
      }
      break;
    }
    case "pageup":
    case "pagedown": {
      const { textRows } = promptEditorLayout(cols(), rows());
      const li = lineOf(ed.caret);
      const ni = Math.max(
        0,
        Math.min(lines.length - 1, li + (key.kind === "pagedown" ? textRows : -textRows)),
      );
      ed.caret = Math.min(lines[ni].end, lines[ni].start);
      ed.anchor = null;
      break;
    }
    default:
      return;
  }
  drawNow();
}

/** True while a prompt-editor drag is extending the selection. */
export let promptSelDragged = false;

export function handlePromptMouse(key: {
  button: number;
  x: number;
  y: number;
  press: boolean;
  motion: boolean;
}): void {
  const ed = state.promptEdit;
  if (!ed) return;
  if (key.button === 64 || key.button === 65) {
    const lines = editorLines(ed);
    const { textRows } = promptEditorLayout(cols(), rows());
    const maxScroll = Math.max(0, lines.length - textRows);
    ed.scroll = Math.max(0, Math.min(maxScroll, ed.scroll + (key.button === 64 ? -3 : 3)));
    drawNow();
    return;
  }
  if (key.button === 2) {
    if (key.press) {
      const sel = promptSelection(ed);
      const text = sel ? ed.text.slice(sel.start, sel.end) : ed.text;
      if (text.trim()) {
        void copyToClipboard(text);
        setStatusNote(`Copied ${text.length} characters`);
      }
    }
    return;
  }
  if (key.button !== 0) return;
  const offset = editorOffsetAt(ed, key.x, key.y);
  if (offset === null) return;
  if (key.press) {
    if (key.motion) {
      promptSelDragged = true;
      ed.caret = offset;
    } else {
      promptSelDragged = false;
      ed.anchor = offset;
      ed.caret = offset;
    }
    drawNow();
  } else if (!key.motion) {
    // Release: a plain click leaves just the caret; a drag keeps the bar.
    if (!promptSelDragged) ed.anchor = null;
    promptSelDragged = false;
    drawNow();
  }
}
export function previousWordStart(text: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
}

export function nextWordEnd(text: string, cursor: number): number {
  let i = cursor;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  while (i < text.length && !/\s/.test(text[i])) i += 1;
  return i;
}

/**
 * Cursor moves and deletions step by grapheme clusters (src/text.ts), so
 * emoji, ZWJ families, and accented characters are treated as one character
 * even though they span several UTF-16 code units.
 */

/**
 * Tab-completion for slash commands and `/skill:` names. Matches are sorted
 * alphabetically and consecutive Tab presses walk that list, wrapping at the
 * end back to the first entry (round trip). The cycle is remembered on the
 * tab's state; it is abandoned as soon as the input is edited, which we detect
 * because the input no longer equals the completion we last inserted.
 */
export function completeSlashCommand(): void {
  if (!state.input.startsWith("/")) return;

  const typed = state.input.slice(1);

  // `/thinking` autotab opens the level browser instead of cycling the command
  // name: with 40-odd modes on a mods serve, the list with its explanations is
  // the completion. The picker is chosen from there (arrows/digits/Enter), so
  // the cycle never has to walk a wall of names.
  if (/^thinking\s*$/i.test(typed)) {
    openThinkPick();
    return;
  }

  const skillMatch = /^skill:/i.exec(typed);
  const nickMatch = /^nick:/i.exec(typed);
  const cycle = state.slashCycle;

  // /nick:<name> completes persona names. A new name is intentionally not a
  // completion failure: submitting it starts the persona-creation wizard.
  if (nickMatch) {
    const resuming =
      cycle !== null &&
      cycle.matches.length > 0 &&
      cycle.matches[cycle.index].toLowerCase().startsWith("nick:") &&
      state.input === `/${cycle.matches[cycle.index]}`;
    const wanted = typed.slice("nick:".length).trim().toLowerCase();
    const matches = resuming
      ? cycle.matches
      : listPersonas()
          .filter((profile) => profile.name.toLowerCase().startsWith(wanted))
          .map((profile) => `nick:${profile.name}`)
          .sort((a, b) => a.localeCompare(b, "en"));
    if (!matches.length) {
      state.slashCycle = null;
      info(`No matching persona. Submit /nick:${typed.slice(5).trim()} to create one.`);
      return;
    }
    const index = resuming ? (cycle.index + 1) % matches.length : 0;
    state.slashCycle = { matches, index };
    state.input = `/${matches[index]}`;
    state.cursor = state.input.length;
    drawInputOnly();
    return;
  }

  // A skill completion stores the whole command (`skill:<name>`) in the
  // cycle. That lets the existing round-trip logic work even when a skill
  // name contains spaces, without changing the shape of AppState.slashCycle.
  if (!skillMatch) {
    if (typed.includes(" ")) return;
    const resuming =
      cycle !== null &&
      cycle.matches.length > 0 &&
      state.input === `/${cycle.matches[cycle.index]}`;
    const matches = resuming
      ? cycle.matches
      : slashCommandsForSurface(state.cucodeMode).filter((name) => name.startsWith(typed)).sort();
    if (!matches.length) {
      state.slashCycle = null;
      info("No matching slash command.");
      return;
    }
    const index = resuming ? (cycle.index + 1) % matches.length : 0;
    state.slashCycle = { matches, index };
    state.input = `/${matches[index]}`;
    state.cursor = state.input.length;
    drawInputOnly();
    return;
  }

  const resuming =
    cycle !== null &&
    cycle.matches.length > 0 &&
    cycle.matches[cycle.index].toLowerCase().startsWith("skill:") &&
    state.input === `/${cycle.matches[cycle.index]}`;
  const wanted = typed.slice("skill:".length).trim().toLowerCase();
  const matches = resuming
    ? cycle.matches
    : discoverSkills(config, process.cwd())
        .filter((skill) => skill.name.toLowerCase().startsWith(wanted))
        .map((skill) => `skill:${skill.name}`)
        .sort((a, b) => a.localeCompare(b, "en"));
  if (!matches.length) {
    state.slashCycle = null;
    info("No matching skill.");
    return;
  }

  const index = resuming ? (cycle.index + 1) % matches.length : 0;
  state.slashCycle = { matches, index };
  state.input = `/${matches[index]}`;
  state.cursor = state.input.length;
  drawInputOnly();
}

export function navigateHistory(direction: -1 | 1): void {
  if (state.history.length === 0) return;
  state.slashCycle = null; // browsing replaces the box: the cycle is over

  // What is in the box belongs to the person, so it is never thrown away. The
  // first step up from the bottom sets the draft aside, and the step back down
  // to the bottom puts it back. Without this, an accidental ↑ deletes a draft
  // in progress and leaves an old prompt sitting in the box - which Enter then
  // processes a second time, in full.
  if (state.historyIndex === state.history.length && direction === -1) {
    state.draft = state.input;
    if (state.draft.trim()) info("Browsing history — your draft is kept; ↓ brings it back.");
  }

  const next = state.historyIndex + direction;
  if (next < 0 || next > state.history.length) return;

  state.historyIndex = next;
  state.input = next === state.history.length ? (state.draft ?? "") : state.history[next];
  state.cursor = state.input.length;

  drawInputOnly();
}
