// Input dispatch: the key router (mode-aware: menu, popups, confirm,
// prompt editor, transcript scroll, queue) plus submit and the parsing
// helpers behind it. Carved from main.ts in phase 11 of the main-split
// refactor, verbatim; setCursorBlink is the single seam
// (the overwrite toggle flips a blink phase that stays in main).

import { handlePersonaWizardSubmit, handleSlash, startPersonaWizard } from "./commands";
import { ARCHETYPES } from "./plugins/personaProfiles";
import { completeSlashCommand, handlePromptKey, navigateHistory, nextWordEnd, previousWordStart } from "./composer";
import { config } from "./config";
import { debugCall } from "./debug";
import { handleMouse, handleShellPickKey, handleThinkPickKey, readFromClipboard, selection, setPendingClick, setRmbAnchor, setSelecting, setSelection, shellPick, thinkPick } from "./input";
import { Key } from "./keys";
import { handleMemoryKey, handleMenuKey, openMenu } from "./menu";
import { acceptFilePopup, acceptJumpPopup, acceptPersonaPick, acceptSessionPopup, acceptSlashPopup, acceptSuggestion, acceptUndoPopup, cancelPersonaPick, chooseCucodeMode, closeJumpPopup, closeSessionPopup, closeSlashPopup, closeUndoPopup, forkUndoPopup, moveFilePopup, moveJumpPopup, movePersonaPick, moveSessionPopup, moveSlashPopup, moveUndoPopup, refreshInputPopups } from "./pickers";
import { redactSecrets } from "./redact";
import { clearStatusNote, drawInputOnly, drawNow, escHintShown, rows, scrollUp, setEscHintShown, setStatusNote } from "./render";
import { logAction, state } from "./sessions";
import { handlePluginOverlayKey, startScreenSurfaceId, startScreenSurfaces } from "./surfaces";
import { nextCluster, prevCluster, snapToCluster, stripControls } from "./text";
import { adjustPopupView, exitJobView, openImageExternally, resumeModel, sendPopupViewToModel, submitPrompt } from "./turn";
import { Entry, renderInputBox } from "./ui";
import { info, quit, setCursorBlink } from "./main";


export function handleKey(key: Key): void {
  // Raw Ctrl-V is a request to read the clipboard. Bracketed paste arrives
  // directly as a `paste` key and follows the same insertion path below.
  if (key.kind === "ctrl-v") {
    void readFromClipboard().then((text) => {
      if (text !== null) handleKey({ kind: "paste", text });
    }).catch(() => {});
    return;
  }

  // Plugin overlays get first refusal on keyboard input. With no registered
  // overlay handlers this falls through to the existing core router.
  if (handlePluginOverlayKey(key, { state, config, cwd: process.cwd() })) return;

  // Mouse traffic (wheel, clicks, drag motion) must NOT disarm a pending ESC
  // interrupt: brushing the touchpad between the two ESC presses silently
  // reset the arm, so the second ESC only re-armed instead of aborting. Only
  // real keyboard input counts as "no longer consecutive".
  if (key.kind !== "esc" && key.kind !== "mouse") {
    state.escPending = false;
    if (escHintShown) {
      setEscHintShown(false);
      clearStatusNote();
    }
  }

  if (key.kind === "mouse") {
    handleMouse(key);
    return;
  }

  // The fresh-launch chooser and persona wizard own only the keys that make
  // sense for them. Everything else falls through to the normal composer.
  if (state.personaWizard) {
    if (key.kind === "esc") {
      const name = state.personaWizard.name;
      state.personaWizard = null;
      state.input = "";
      state.cursor = 0;
      info(`Persona creation cancelled for "${name}".`);
      drawNow();
      return;
    }
    if ((key.kind === "up" || key.kind === "down") && state.personaWizard.step === "archetype") {
      const wizard = state.personaWizard;
      const current = ARCHETYPES.findIndex((entry) => entry.id === wizard.archetype);
      const next = (current + (key.kind === "down" ? 1 : -1) + ARCHETYPES.length) % ARCHETYPES.length;
      wizard.archetype = ARCHETYPES[next].id;
      state.input = ARCHETYPES[next].name;
      state.cursor = state.input.length;
      drawNow();
      return;
    }
    if (key.kind === "enter") {
      submit();
      return;
    }
  }

  // The persona chooser is a stage of the start window. While it is open the
  // rows hold ↑↓ and the digits, Esc hands the keys back to the mode chooser,
  // and typing keeps working: a typed name IS the answer to "who answers?".
  if (state.personaPick) {
    if (key.kind === "up" || key.kind === "down") {
      movePersonaPick(key.kind === "down" ? 1 : -1);
      return;
    }
    if (key.kind === "esc") {
      cancelPersonaPick();
      return;
    }
    if (key.kind === "char" && !state.input && /^[1-9]$/.test(key.ch)) {
      acceptPersonaPick(Number(key.ch) - 1);
      return;
    }
    if (key.kind === "enter") {
      submit();
      return;
    }
  }

  // The config menu (and windows stacked on it) own the keyboard while up;
  // the start screen sits behind them, so its arrow/digit handling must not
  // swallow keys the menu is waiting for.
  if (state.startScreen && !state.menu) {
    const surfaces = startScreenSurfaces();
    if (key.kind === "up" || key.kind === "down") {
      const step = key.kind === "down" ? 1 : -1;
      state.startScreenIndex = Math.max(0, Math.min(surfaces.length - 1, state.startScreenIndex + step));
      drawNow();
      return;
    }
    if (key.kind === "char" && !state.input && /^[1-9]$/.test(key.ch)) {
      const index = Number(key.ch) - 1;
      if (index < surfaces.length) {
        chooseCucodeMode(startScreenSurfaceId(index));
        return;
      }
    }
    if (key.kind === "enter") {
      submit();
      return;
    }
  }

  // Any keyboard activity drops the standing selection.
  if (selection) {
    setSelection(null);
    setSelecting(false);
    setPendingClick(null);
    setRmbAnchor(null);
  }

  // The ask_user popup never takes the keyboard away from a message being
  // typed. With an empty composer the rows hold the keys (↑↓ move, a digit
  // picks, Enter sends the highlighted row); the moment there is text, the
  // composer holds them and Enter sends that text as the person's own answer.
  // Esc closes the box and stops the turn - the floor went back to the person,
  // so nothing continues on its own.
  if (state.askUser) {
    const ask = state.askUser;
    const finish = (answer: string | null): void => {
      state.askUser = null;
      ask.resolve(answer);
      drawNow();
    };
    const typed = state.input.trim().length > 0;
    if (!typed && (key.kind === "up" || key.kind === "down")) {
      const n = ask.options.length;
      ask.index = (ask.index + (key.kind === "up" ? n - 1 : 1)) % n;
      drawNow();
      return;
    }
    if (!typed && key.kind === "char" && /^[1-9]$/.test(key.ch)) {
      const at = Number(key.ch) - 1;
      if (at < ask.options.length) finish(ask.options[at]);
      return;
    }
    if (key.kind === "enter") {
      if (typed) {
        // The typed message IS the answer: it goes to the model as the tool
        // result, and is not queued a second time as a new prompt.
        const text = state.input.trim();
        state.input = "";
        state.cursor = 0;
        state.slashCycle = null;
        finish(text);
      } else {
        finish(ask.options[Math.min(ask.index, ask.options.length - 1)]);
      }
      return;
    }
    if (key.kind === "esc") {
      // Not "choose for me": mark the dismissal so the turn loop ends after
      // this tool round instead of letting the model pick a course.
      state.askUserDismissed = true;
      state.resumePending = true;
      finish(null);
      return;
    }
    // Any other key (typing, editing, history) falls through: the composer
    // keeps working underneath the open box.
  }

  if (state.confirm) {
    const pending = state.confirm;

    if (key.kind === "char") {
      const ch = key.ch.toLowerCase();
      if (ch === "y") {
        state.confirm = null;
        pending.resolve(true);
        drawNow();
        return;
      }
      if (ch === "a" && pending.onAlways) {
        // "always" on a workspace-boundary ask: record the grant, then allow
        // this call. The grant lives on the tab, so it is gone when it closes.
        state.confirm = null;
        pending.onAlways();
        pending.resolve(true);
        drawNow();
        return;
      }
      if (ch === "n") {
        state.confirm = null;
        pending.resolve(false);
        drawNow();
        return;
      }
    }

    if (key.kind === "esc") {
      state.confirm = null;
      pending.resolve(false);
      drawNow();
      return;
    }

    if (key.kind === "enter") {
      // Enter is yes on prompts that asked for it (n/Y), no on the rest.
      state.confirm = null;
      pending.resolve(pending.enterYes === true);
      drawNow();
      return;
    }

    if (key.kind === "ctrl-c") {
      state.confirm = null;
      pending.resolve(false);
      if (state.streaming) state.abort?.abort();
      else quit(0);
      return;
    }

    if (key.kind === "ctrl-d") {
      state.confirm = null;
      pending.resolve(false);
      quit(0);
    }
    return;
  }

  // A shell output pane is an overlay on the conversation: Esc closes it and
  // shows the session again, before the streaming-interrupt logic sees it.
  if (key.kind === "esc" && state.jobView !== null) {
    exitJobView();
    return;
  }

  // The prompt editor is the topmost window: it owns the keyboard while up.
  if (state.promptEdit) {
    handlePromptKey(key);
    return;
  }

  // Every open window owns Esc while it is up — even mid-generation, when
  // inference keeps running behind it: Esc closes (or steps out of) the
  // window instead of counting toward the two-stage stop. Only once focus is
  // back on the running conversation does Esc arm the interrupt. The order
  // below mirrors the on-screen stacking: memory manager over the config
  // menu, then the shell picker, model/jump/resume pickers, @-file and
  // next-steps popups, and the image viewer.
  if (state.memoryPopup) {
    handleMemoryKey(key);
    return;
  }

  if (state.menu) {
    handleMenuKey(key);
    return;
  }

  // The thinking-level picker owns the keyboard while open (arrows/digits
  // select, Enter applies, Esc closes).
  if (thinkPick) {
    handleThinkPickKey(key);
    return;
  }

  // The tool-shell picker owns the keyboard while open (arrows/1/2 select,
  // Enter applies, Esc closes).
  if (shellPick) {
    handleShellPickKey(key);
    return;
  }

  // The jump picker owns navigation while open. Typing still reaches the
  // composer, so another slash command can be entered without closing it first.
  if (state.jumpPopup) {
    if (key.kind === "esc") {
      closeJumpPopup();
      return;
    }
    if (key.kind === "enter") {
      if (!state.input.trim()) {
        acceptJumpPopup();
        return;
      }
      state.jumpPopup = null;
      submit();
      return;
    }
    if (key.kind === "up") {
      moveJumpPopup(-1);
      return;
    }
    if (key.kind === "down") {
      moveJumpPopup(1);
      return;
    }
    if (key.kind === "pageup") {
      moveJumpPopup(-5);
      return;
    }
    if (key.kind === "pagedown") {
      moveJumpPopup(5);
      return;
    }
    if (key.kind === "home") {
      state.jumpPopup.index = 0;
      drawNow();
      return;
    }
    if (key.kind === "end") {
      state.jumpPopup.index = state.jumpPopup.items.length - 1;
      drawNow();
      return;
    }
  }

  // The resume picker is modal for navigation: arrows drive the selection,
  // Enter resumes, Esc closes. Typing is NOT swallowed — it lands in the
  // input line, so the picker simply stays up until you navigate, confirm,
  // or dismiss it (typing "/quit" + Enter quits instead of resuming).
  if (state.undoPopup) {
    if (key.kind === "esc") {
      closeUndoPopup();
      return;
    }
    if (key.kind === "enter") {
      // Typed something? Enter still runs it; the picker just steps aside.
      if (!state.input.trim()) {
        acceptUndoPopup();
        return;
      }
      state.undoPopup = null;
      submit();
      return;
    }
    if (key.kind === "char" && (key.ch === "f" || key.ch === "F")) {
      forkUndoPopup();
      return;
    }
    if (key.kind === "up") {
      moveUndoPopup(-1);
      return;
    }
    if (key.kind === "down") {
      moveUndoPopup(1);
      return;
    }
    if (key.kind === "pageup") {
      moveUndoPopup(-5);
      return;
    }
    if (key.kind === "pagedown") {
      moveUndoPopup(5);
      return;
    }
    if (key.kind === "home") {
      state.undoPopup.index = 0;
      drawNow();
      return;
    }
    if (key.kind === "end") {
      state.undoPopup.index = state.undoPopup.items.length - 1;
      drawNow();
      return;
    }
    // Other printable keys fall through to the input line; the picker
    // stays up so a typed command can still be run.
    drawNow();
    return;
  }

  if (state.sessionPopup) {
    if (key.kind === "esc") {
      closeSessionPopup();
      return;
    }
    if (key.kind === "enter") {
      // With an empty input line Enter confirms the highlighted row; once the
      // user has typed something (e.g. "/quit"), Enter runs that instead and
      // dismisses the picker.
      if (!state.input.trim()) {
        acceptSessionPopup();
        return;
      }
      state.sessionPopup = null;
      submit();
      return;
    }
    if (key.kind === "up") {
      moveSessionPopup(-1);
      return;
    }
    if (key.kind === "down") {
      moveSessionPopup(1);
      return;
    }
    if (key.kind === "pageup") {
      moveSessionPopup(-5);
      return;
    }
    if (key.kind === "pagedown") {
      moveSessionPopup(5);
      return;
    }
    if (key.kind === "home") {
      state.sessionPopup.index = 0;
      drawNow();
      return;
    }
    if (key.kind === "end") {
      state.sessionPopup.index = state.sessionPopup.items.length - 1;
      drawNow();
      return;
    }
    // Fall through: printable keys and cursor/editing keys act on the input
    // line while the picker stays up.
  }

  if (state.slashPopup) {
    if (key.kind === "esc") {
      closeSlashPopup();
      return;
    }
    if (key.kind === "enter") {
      acceptSlashPopup(true);
      return;
    }
    if (key.kind === "tab") {
      // Keep the special completion providers (notably /thinking's level
      // browser and /nick:'s persona list) on their original Tab path.
      if (/^thinking\s*$/i.test(state.input.slice(1)) || state.slashPopup.matches.length === 0) {
        completeSlashCommand();
      } else {
        acceptSlashPopup(false);
      }
      return;
    }
    if (key.kind === "up" || key.kind === "down") {
      moveSlashPopup(key.kind === "up" ? -1 : 1);
      return;
    }
  }

  if (state.filePopup) {
    if (key.kind === "esc") {
      state.filePopup = null;
      drawNow();
      return;
    }

    if (key.kind === "enter") {
      acceptFilePopup(true);
      return;
    }

    if (key.kind === "tab") {
      acceptFilePopup(false);
      return;
    }

    if (key.kind === "up" || key.kind === "down") {
      moveFilePopup(key.kind === "up" ? -1 : 1);
      return;
    }
  }

  if (state.suggestions && !state.filePopup) {
    if (key.kind === "esc") {
      state.suggestions = null;
      drawNow();
      return;
    }

    if (key.kind === "enter" && !state.input.trim()) {
      acceptSuggestion(state.suggestions.index);
      return;
    }

    // With an empty input line the arrows drive the popup; once the user is
    // typing they keep their history-navigation meaning.
    if ((key.kind === "up" || key.kind === "down") && !state.input) {
      const n = state.suggestions.items.length;
      const step = key.kind === "up" ? -1 : 1;
      state.suggestions.index = (state.suggestions.index + step + n) % n;
      drawNow();
      return;
    }
  }

  // Image popup: modal navigation keys (zoom, pan, open externally); typing
  // anything else falls through to the input line, same philosophy as the
  // session picker. Zoom re-decodes a 1/zoom source crop at the same pixel
  // budget, so detail actually appears — the terminal cannot add it.
  if (state.imagePopup) {
    const p = state.imagePopup;
    if (key.kind === "esc") {
      state.imagePopup = null;
      drawNow();
      return;
    }
    if (key.kind === "char" && key.ch === "s") {
      sendPopupViewToModel();
      return;
    }
    if (key.kind === "char" && key.ch === "o") {
      openImageExternally(p.path);
      return;
    }
    if (key.kind === "char" && (key.ch === "+" || key.ch === "=" || key.ch === "-" || key.ch === "_" || key.ch === "0")) {
      adjustPopupView(key.ch === "0" ? 1 : key.ch === "-" || key.ch === "_" ? p.zoom / 1.5 : p.zoom * 1.5);
      return;
    }
    if (p.crop && (key.kind === "up" || key.kind === "down" || key.kind === "left" || key.kind === "right")) {
      const fx = key.kind === "left" ? -0.25 : key.kind === "right" ? 0.25 : 0;
      const fy = key.kind === "up" ? -0.25 : key.kind === "down" ? 0.25 : 0;
      adjustPopupView(p.zoom, p.cx + p.crop.w * fx, p.cy + p.crop.h * fy);
      return;
    }
  }

  // Full-size core and plugin views are tabs, not popups: Esc returns to Chat.
  if (key.kind === "esc" && state.sessionView !== "chat") {
    state.sessionView = "chat";
    state.statsPopup = false;
    state.scrollOffset = 0;
    drawNow();
    return;
  }

  // The stats window stays passive: it holds only the Esc key, so typing,
  // submitting and scrolling keep working while it is up; its text rides
  // on the transcript's own select-and-copy machinery.
  if (state.statsPopup && key.kind === "esc") {
    state.statsPopup = false;
    drawNow();
    return;
  }

  // Only now — with every open window dismissed and none of them holding the
  // keyboard — does ESC belong to the conversation: during streaming it arms
  // the two-stage stop. The confirm prompt stays first because it is a modal
  // that pauses the turn.
  if (key.kind === "esc" && state.streaming) {
    if (state.escPending) {
      state.escPending = false;
      setEscHintShown(false);
      state.abort?.abort();
      state.resumePending = true;
      info("Interrupting generation.");
    } else {
      state.escPending = true;
      setEscHintShown(true);
      setStatusNote("Press ESC again to interrupt.", 0);
    }
    return;
  }

  if (key.kind === "esc") {
    if (state.compacting) {
      info("Compaction in progress. ESC opens the config menu when idle.");
      return;
    }
    openMenu();
    return;
  }

  if (key.kind === "shift-enter") {
    state.input = state.input.slice(0, state.cursor) + "\n" + state.input.slice(state.cursor);
    state.cursor += 1;
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "enter") {
    submit();
    return;
  }

  if (key.kind === "ctrl-c") {
    if (state.streaming) {
      state.abort?.abort();
      state.resumePending = true;
    } else {
      quit(0);
    }
    return;
  }

  if (key.kind === "ctrl-d") {
    quit(0);
    return;
  }

  if (key.kind === "ctrl-r") {
    recoverQueuedMessage();
    return;
  }

  if (key.kind === "backspace") {
    if (state.cursor > 0) {
      const from = prevCluster(state.input, state.cursor);
      state.input = state.input.slice(0, from) + state.input.slice(state.cursor);
      state.cursor = from;
    }
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "insert") {
    // Insert/overwrite toggle, classic-editor style: the cursor changes
    // shape (drawn by renderInputBox + the terminal cursor style in drawNow)
    // and typing replaces instead of shifting text right.
    state.overwrite = !state.overwrite;
    setCursorBlink(true);
    info(state.overwrite ? "Overwrite: typing replaces the character under the cursor." : "Insert: typing inserts before the cursor.");
    drawNow();
    return;
  }

  if (key.kind === "delete") {
    if (state.cursor < state.input.length) {
      const to = nextCluster(state.input, state.cursor);
      state.input = state.input.slice(0, state.cursor) + state.input.slice(to);
    }
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "paste") {
    // Insert the block literally; a trailing newline from the clipboard is
    // dropped so the user still decides when to submit.
    const pasted = stripControls(key.text.replace(/\r\n?/g, "\n")).replace(/\n+$/, "");
    if (!pasted) return;
    state.input = state.input.slice(0, state.cursor) + pasted + state.input.slice(state.cursor);
    state.cursor += pasted.length;
    refreshInputPopups(pasted.includes("@"));
    drawInputOnly();
    return;
  }

  if (key.kind === "char") {
    if (state.overwrite && state.cursor < state.input.length) {
      // Overwrite: drop the cluster under the cursor, then write over it.
      const to = nextCluster(state.input, state.cursor);
      state.input = state.input.slice(0, state.cursor) + key.ch + state.input.slice(to);
    } else {
      state.input = state.input.slice(0, state.cursor) + key.ch + state.input.slice(state.cursor);
    }
    state.cursor += key.ch.length;
    refreshInputPopups(key.ch === "@");
    drawInputOnly();
    return;
  }

  if (key.kind === "left") {
    state.cursor = prevCluster(state.input, state.cursor);
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "right") {
    state.cursor = nextCluster(state.input, state.cursor);
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-left") {
    state.cursor = snapToCluster(state.input, previousWordStart(state.input, state.cursor));
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-right") {
    state.cursor = snapToCluster(state.input, nextWordEnd(state.input, state.cursor));
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "shift-up") {
    // With a message waiting, shift-↑ pulls it back into the input box for
    // editing; otherwise it behaves like plain up (history).
    if (state.queue.length > 0) {
      recoverQueuedMessage();
    } else {
      navigateHistory(-1);
    }
    return;
  }

  if (key.kind === "up") {
    navigateHistory(-1);
    return;
  }

  if (key.kind === "down") {
    navigateHistory(1);
    return;
  }

  if (key.kind === "tab") {
    completeSlashCommand();
    return;
  }

  if (key.kind === "pageup") {
    scrollUp(rows() - 3);
    return;
  }

  if (key.kind === "pagedown") {
    state.scrollOffset = Math.max(0, state.scrollOffset - (rows() - 3));
    drawNow();
    return;
  }

  // Home/End drive the input caret; Ctrl+Home/End scroll the chat to its
  // ends (the session's beginning / newest message).
  if (key.kind === "home") {
    state.cursor = 0;
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "end") {
    state.cursor = state.input.length;
    refreshInputPopups(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-home") {
    scrollUp(Number.MAX_SAFE_INTEGER);
    return;
  }

  if (key.kind === "ctrl-end") {
    state.scrollOffset = 0;
    drawNow();
    return;
  }

  // Left/right/up/down/ctrl-left/ctrl-right are handled above.
}

function runSlashCommand(line: string): void {
  // Commands use the same per-session history as prompts, so ↑/↓ can recall
  // them without a separate command-history store.
  state.history.push(line);
  state.historyIndex = state.history.length;
  handleSlash(line);
}

export function submit(): void {
  state.slashPopup = null;
  if (state.personaWizard) {
    const answer = state.input;
    state.input = "";
    state.cursor = 0;
    state.slashCycle = null;
    state.draft = null;
    handlePersonaWizardSubmit(answer);
    return;
  }
  if (state.personaPick) {
    const typed = state.input.trim();
    state.input = "";
    state.cursor = 0;
    state.slashCycle = null;
    state.draft = null;
    if (typed.startsWith("/")) {
      // A command typed over the chooser is still a command: /quit quits,
      // it does not pick a persona on the way out.
      const pick = state.personaPick;
      state.personaPick = null;
      state.startScreen = pick.fromStart;
      runSlashCommand(typed);
      return;
    }
    if (typed) {
      // The chooser asked who should answer and the person answered with a
      // name: an existing one is selected, a new one opens the wizard.
      state.personaPick = null;
      startPersonaWizard(typed);
      return;
    }
    acceptPersonaPick();
    return;
  }
  if (state.startScreen) {
    const startLine = state.input;
    if (!startLine.trim()) {
      state.input = "";
      state.cursor = 0;
      chooseCucodeMode(startScreenSurfaceId(state.startScreenIndex));
      return;
    }
    if (/^\/(code|chat)(?:\s|$)/i.test(startLine)) {
      state.input = "";
      state.cursor = 0;
      state.slashCycle = null;
      runSlashCommand(startLine);
      return;
    }
    // A plain first message enters the code surface. Other slash commands
    // keep the surface restored behind the chooser (or the fresh code surface),
    // so commands such as /quit do not rewrite a restored chat session.
    if (!startLine.startsWith("/")) {
      // A plain first message is a coding prompt: the code instance, with this
      // folder's saved code tabs restored, takes over before it reaches the model.
      chooseCucodeMode("code");
    } else {
      state.startScreen = false;
      state.startScreenResume = false;
    }
  }
  const line = state.input;
  state.slashCycle = null; // the submitted line leaves the input: end the cycle
  // Whatever leaves the box is no longer a draft. The stash only protects text
  // that has never been sent, so it is dropped here rather than lingering to
  // reappear above a prompt that was already processed.
  state.draft = null;
  if (!line.trim()) {
    // Enter in an empty composer resumes a turn that stopped without finishing
    // (interrupted stream, ask_user dismissed with Esc, guardrail stop). The
    // context already carries the partial answer or the tool result, so the
    // model continues from there instead of doing nothing.
    if (state.resumePending && !state.streaming && !state.compacting) {
      resumeModel();
      return;
    }
    if (state.resumePending && state.streaming) {
      // The stopped turn is still unwinding (Esc just dismissed ask_user or
      // interrupted the stream): remember the Enter and resume once it settles.
      state.resumeAfterTurn = true;
      return;
    }
    drawNow();
    return;
  }

  state.resumePending = false;
  state.resumeAfterTurn = false;
  if (line.startsWith("/")) {
    state.input = "";
    state.cursor = 0;
    runSlashCommand(line);
    return;
  }

  if (state.streaming || state.compacting) {
    const prompt = line.trim();
    // All additions combine into ONE queued message: the model receives a
    // single follow-up prompt when the current turn finishes. Background
    // shell results never enter this queue (they wait in pendingShell).
    const merged = state.queue.length > 0;
    if (merged) {
      state.queue[state.queue.length - 1] += `\n${prompt}`;
    } else {
      state.queue.push(prompt);
    }
    state.history.push(prompt);
    state.historyIndex = state.history.length;
    state.input = "";
    state.cursor = 0;
    logAction("queue_queued", {
      prompt: redactSecrets(prompt, config),
      pending: state.queue.length,
    });
    debugCall(config, "queue", "queued", {
      prompt: redactSecrets(prompt, config),
      pending: state.queue.length,
    });
    info(merged ? "Added to queue." : `Queued (${state.queue.length} pending).`);
    return;
  }

  const prompt = line.trim();
  state.history.push(prompt);
  state.historyIndex = state.history.length;

  state.input = "";
  state.cursor = 0;
  state.scrollOffset = 0;
  submitPrompt(prompt);
}

export function recoverQueuedMessage(): void {
  const message = state.queue.pop();
  if (message === undefined) {
    info("Queue is empty.");
    return;
  }
  // Keep anything already typed: the recovered message is appended below it.
  state.input = state.input.trim() ? `${state.input}\n${message}` : message;
  state.cursor = state.input.length;
  refreshInputPopups(false);
  logAction("queue_recovered", {
    message: redactSecrets(message, config),
    pending: state.queue.length,
  });
  debugCall(config, "queue", "recovered", {
    message: redactSecrets(message, config),
    pending: state.queue.length,
  });
  info(`Recovered queued message (${state.queue.length} pending).`);
}

export function parsePositiveInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Clock for picker rows: turns that predate stamps show a blank column. */
export function entryClockStamp(entry: Entry | undefined): string {
  return entry && typeof entry.t === "number" ? new Date(entry.t).toTimeString().slice(0, 8) : "";
}


export function parseNonNegativeInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}


interface FileReference {
  raw: string;
  path: string;
}

export function parseFileReferences(text: string): FileReference[] {
  const refs: FileReference[] = [];
  const pattern = /(^|\s)@(?:"([^"]+)"|'([^']+)'|([^\s]+))/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const path = (match[2] ?? match[3] ?? match[4] ?? "").replace(/[;,]+$/, "");
    if (!path) continue;
    refs.push({ raw: match[0].trim(), path });
  }

  return refs;
}

/**
 * Background shell results are delivered as tool output, not as user turns.
 * The notice format is minted by onShellBackgrounded, so the prefix is a
 * reliable structural marker (unlike anything a user might type).
 */
export function isShellNotice(text: string): boolean {
  return /^\[shell \d+ finished: /.test(text);
}
