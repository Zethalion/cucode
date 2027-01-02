// Mouse and selection: the click/drag/wheel dispatcher, in-app text
// selection with clipboard copy, transcript click actions, and the shell
// choice popup. Carved from main.ts in the main-split refactor, verbatim;
// the three setters are the seams for writes whose owners stay in main.ts
// (the tab strip clears selections; the scroll offset stays main-side).

import { activeTab, closeTab, logAction, setSessionTabScroll, setTabScroll, startNewSession, state, sessionTabScroll, sessionViewTabs, switchMode, switchTab, tabScroll, tabs } from "./sessions";
import { runPluginMenuAction, startScreenSurfaceId } from "./surfaces";
import { clearCompletedJobs, exitJobView, focusShellTab, focusWorkerTab, killShellJob, killWorkerJob } from "./turn";
import { handlePromptMouse } from "./composer";
import { Config, saveConfig } from "./config";
import { Key } from "./keys";
import { bumpMenuField, closeMemoryManager, closeMcpForm, closeMcpManage, closeMcpTools, cycleMenuField, deleteMcpServer, openMemoryManager, openMcpForm, openMcpManage, openMcpTools, openMenu, openPromptEditor, reconnectMcpServer, runMemoryAction, saveMcpForm, setMcpEnabled, syncMcpForm } from "./menu";
import { acceptJumpPopup, acceptPersonaPick, acceptSessionPopup, acceptSlashPopup, acceptSuggestion, acceptUndoPopup, chooseCucodeMode, moveJumpPopup, moveSlashPopup, openPersonaPick, moveSessionPopup, moveUndoPopup } from "./pickers";
import { bumpTranscript, clickRegions, cols, drawNow, maxScrollOffset, rows, screenLines, scrollUp, scrollbarInfo, setStatusNote } from "./render";
import { ScreenSelection, SelectionBox, collapsedBoxScrollMax, extractSelectedText, thinkPickWindow } from "./ui";
import { config, info, start } from "./main";
import { profileForModel } from "./modelProfiles";
import { thinkingAllowedValues, thinkingCapabilities } from "./telemetry";


// In-app text selection: LMB or RMB press arms a drag; dragging highlights the
// rectangle (inverse video). Releasing the left button only selects - the
// highlight stands until the next click. The right button (drag or plain
// click on a standing selection) copies it to the clipboard. A plain left
// click (no drag) runs the normal click action. This keeps select+copy
// working even while mouse capture is on.
export let selection: ScreenSelection | null = null;
export let selecting = false;
export let selectionDragged = false;
export let pendingClick: { x: number; y: number } | null = null;
/** Right-button drag start point; the selection only forms once a drag moves. */
export let rmbAnchor: { x: number; y: number } | null = null;
// The window rectangle owning an in-progress right-drag (the left
// button keeps its box on the selection object itself).
let statsBoxSel: SelectionBox | null = null;

/**
 * The floating stats window as a SelectionBox (union of its hit rows),
 * or null when no window is up. Selections born inside the window
 * receive this box and can never leave it.
 */
function statsWindowBox(): SelectionBox | null {
  if (!state.statsPopup) return null;
  let box: SelectionBox | null = null;
  for (const region of clickRegions) {
    if (!region.statsBox || region.xStart === undefined || region.xEnd === undefined) {
      continue;
    }
    box = box
      ? {
          top: Math.min(box.top, region.start),
          bottom: Math.max(box.bottom, region.end),
          left: Math.min(box.left, region.xStart),
          right: Math.max(box.right, region.xEnd),
        }
      : {
          top: region.start,
          bottom: region.end,
          left: region.xStart,
          right: region.xEnd,
        };
  }
  return box;
}
// Which tok/s figure the status bar shows: the session average (every token
// generated over the total generation time) or the recent-window live speed.
// Clicking the tok/s segment flips it.
export let speedMode: "avg" | "live" = "avg";
// Open tool-shell picker (index 0 = Git Bash, 1 = PowerShell), opened by
// clicking the status row's shell segment. Global: config.shell is global.
export let shellPick: { index: number } | null = null;
// Open thinking-level picker, opened by clicking the status row's think
// segment. The levels are snapshotted at open time from the provider's
// detected capabilities (or the default list before detection).
// `descriptions` and `extended` come from the active model profile's card:
// the picker's browser pane explains the highlighted level with them.
export let thinkPick: {
  index: number;
  levels: string[];
  defaultLevel: string | null;
  descriptions: Record<string, string>;
  extended: string[];
} | null = null;
export function handleMouse(key: {
  kind: "mouse";
  button: number;
  x: number;
  y: number;
  press: boolean;
  motion: boolean;
}): void {
  // The prompt editor is the topmost window: it owns every mouse event
  // except plain clicks on the header row (tab switching stays reachable).
  if (
    state.promptEdit &&
    !(key.button === 0 && !key.motion &&
      (key.y === 1 || (key.y === 2 && config.extendedSessionView)))
  ) {
    handlePromptMouse(key);
    return;
  }

  // Drag motion with a held button extends the live selection.
  if (key.motion) {
    if (selecting && key.button === 0 && selection) {
      selection.head = { x: key.x, y: key.y };
      selectionDragged = true;
      drawNow();
    } else if (selecting && key.button === 2 && rmbAnchor) {
      selection = {
        anchor: rmbAnchor,
        head: { x: key.x, y: key.y },
        box: statsBoxSel ?? undefined,
      };
      selectionDragged = true;
      drawNow();
    }
    return;
  }

  if (!key.press) {
    // Release: a left drag leaves the selection standing (right-click
    // copies it); a plain left click runs the deferred action; a right
    // click copies the standing selection.
    if (selecting && (key.button === 0 || key.button === 2)) {
      const dragged = selectionDragged;
      selecting = false;
      selectionDragged = false;
      if (key.button === 0) {
        if (!dragged) {
          selection = null;
          const click = pendingClick;
          pendingClick = null;
          if (click) handleTranscriptClick(click.x, click.y);
        }
        // A left drag only selects: the highlight stands until the next
        // click, and the right button is what copies.
      } else {
        rmbAnchor = null;
        statsBoxSel = null;
        if (selection) copySelection();
      }
      drawNow();
    }
    return;
  }

  // Header tab strip (row 1): a session tab's body switches to it, a subtask
  // tab's body opens that job's output pane, the × closes a session tab or
  // kills a subtask.
  // Handled on press so header clicks never arm a text selection.
  if ((key.y === 1 || key.y === 2) && key.button === 0) {
    const region = clickRegions.find(
      (candidate) =>
        candidate.start === key.y &&
        candidate.end === key.y &&
        candidate.xStart !== undefined &&
        key.x >= candidate.xStart &&
        (candidate.xEnd === undefined || key.x <= candidate.xEnd),
    );
    if (region) {
      if (region.headerAction === "config") {
        // The wordmark toggles the config menu; closing this way discards
        // unsaved edits, same as Esc. With the memory manager on top, the
        // wordmark closes the manager first.
        if (state.memoryPopup) {
          closeMemoryManager();
        } else if (state.menu) {
          state.menu = null;
          info("Config menu closed. Changes discarded.");
          drawNow();
        } else {
          openMenu();
        }
      } else if (region.headerAction === "new") {
        startNewSession();
      } else if (region.headerAction === "left" || region.headerAction === "right") {
        const step = region.headerAction === "left" ? -1 : 1;
        if (key.y === 2) {
          setSessionTabScroll(
            Math.min(Math.max(0, sessionTabScroll + step), Math.max(0, sessionViewTabs().length - 1)),
          );
        } else {
          setTabScroll(Math.min(Math.max(0, tabScroll + step), Math.max(0, tabs.length - 1)));
        }
        drawNow();
      } else if (region.sessionView === "chat") {
        state.statsPopup = false;
        state.sessionView = "chat";
        state.scrollOffset = 0;
        if (state.jobView !== null) exitJobView();
        else drawNow();
      } else if (region.sessionView) {
        state.jobView = null;
        state.jobViewKind = "shell";
        state.statsPopup = false;
        state.sessionView = region.sessionView;
        // Transcript offset zero means the bottom; max shows the view header
        // and its first rows, with scrolling available below them.
        state.scrollOffset = Number.MAX_SAFE_INTEGER;
        drawNow();
      } else if (region.tabClose) {
        if (region.workerId !== undefined) killWorkerJob(region.workerId);
        else if (region.jobId !== undefined) killShellJob(region.jobId);
        else if (region.tabIndex !== undefined) closeTab(region.tabIndex);
      } else if (region.tabIndex !== undefined) {
        // Clicking the active session tab returns from a shell pane or the
        // stats window (switchTab would early-return for that tab).
        if (
          region.tabIndex === activeTab &&
          (state.jobView !== null || state.statsPopup || state.sessionView !== "chat")
        ) {
          state.statsPopup = false;
          state.sessionView = "chat";
          state.scrollOffset = 0;
          if (state.jobView !== null) exitJobView();
          else drawNow();
        } else switchTab(region.tabIndex);
      } else if (region.workerId !== undefined) {
        focusWorkerTab(region.workerId);
      } else if (region.jobId !== undefined) {
        focusShellTab(region.jobId);
      } else if (region.ownerIndex !== undefined) {
        switchTab(region.ownerIndex);
      }
    }
    return;
  }

  // The memory manager owns the mouse while open: clicks pick records and
  // buttons, the wheel moves the list selection.
  if (state.memoryPopup) {
    const mm = state.memoryPopup;
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      if (mm.records.length) {
        const step = key.button === 64 ? -1 : 1;
        mm.index = (mm.index + step + mm.records.length) % mm.records.length;
        mm.notice = "";
        drawNow();
      }
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        key.y >= candidate.start &&
        key.y <= candidate.end &&
        (candidate.xStart === undefined ||
          (key.x >= candidate.xStart &&
            (candidate.xEnd === undefined || key.x <= candidate.xEnd))),
    );
    if (!region) return;
    if (region.memoryAction) {
      runMemoryAction(region.memoryAction);
      return;
    }
    if (region.memoryIndex !== undefined && mm.mode === "list") {
      // First click selects, a second click on the same row opens it.
      if (region.memoryIndex === mm.index) mm.mode = "view";
      else mm.index = region.memoryIndex;
      mm.notice = "";
      drawNow();
    }
    return;
  }

  // While the config popup is open the mouse drives it: clicks select tabs
  // and fields, the wheel moves the selection within the current submenu.
  if (state.menu) {
    const menu = state.menu;
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      const fields = menu.groups[menu.groupIndex]?.fields ?? [];
      const field = fields[menu.index];
      // On a numeric row the wheel scrolls the value itself up or down;
      // anywhere else it moves the selection.
      if (field?.numeric && !field.readonly) {
        bumpMenuField(field, key.button === 64 ? 1 : -1);
        menu.notice = "";
        drawNow();
        return;
      }
      if (fields.length) {
        const step = key.button === 64 ? -1 : 1;
        menu.index = menu.index < 0
          ? key.button === 64 ? fields.length - 1 : 0
          : (menu.index + step + fields.length) % fields.length;
        menu.notice = "";
        drawNow();
      }
      return;
    }
    if (key.button !== 0) return;

    const region = clickRegions.find(
      (candidate) =>
        key.y >= candidate.start &&
        key.y <= candidate.end &&
        (candidate.xStart === undefined ||
          (key.x >= candidate.xStart &&
            (candidate.xEnd === undefined || key.x <= candidate.xEnd))),
    );
    if (!region || region.menuGroup === undefined) return;

    if (region.menuField !== undefined && region.menuField >= 0) {
      menu.groupIndex = region.menuGroup;
      menu.index = region.menuField;
      const clicked = menu.groups[region.menuGroup]?.fields[region.menuField];
      // A click anywhere on the row only selects it. Only a click on the
      // switch pill itself flips the value — and an MCP server switch is an
      // action, so it is written and applied at once rather than waiting
      // for Enter.
      if (clicked && region.fieldSwitch && clicked.cycle) {
        if (clicked.key === "mcpState") {
          const name = clicked.payload ?? clicked.label;
          menu.notice = setMcpEnabled(name, clicked.value.trim().toLowerCase() !== "on");
        } else if (clicked.key === "mcpForm") {
          // A form switch (transport, enabled) flips in place; switching the
          // transport reshapes the rows around the values typed so far.
          cycleMenuField(clicked);
          if (clicked.label === "transport") syncMcpForm();
          menu.notice = "";
        } else {
          cycleMenuField(clicked);
          menu.notice = "Switch flipped — Enter saves.";
        }
      } else if (clicked?.action === "memory") openMemoryManager();
      else if (clicked?.action === "mcpAdd") openMcpForm(null);
      else if (clicked?.action === "mcpEditOne") openMcpForm(clicked.payload ?? state.mcpManageFor ?? "");
      else if (clicked?.action === "mcpReconnectOne") menu.notice = reconnectMcpServer(clicked.payload ?? state.mcpManageFor ?? "");
      else if (clicked?.action === "mcpToolsOne") openMcpTools(clicked.payload ?? state.mcpManageFor ?? "");
      else if (clicked?.action === "mcpDeleteOne") menu.notice = deleteMcpServer(clicked.payload ?? state.mcpManageFor ?? "");
      else if (clicked?.action === "mcpFormSave") menu.notice = saveMcpForm();
      else if (clicked?.action === "mcpFormBack") {
        closeMcpForm();
        menu.notice = "";
      }
      else if (clicked?.action === "mcpBack") {
        closeMcpTools();
        menu.notice = "";
      }
      else if (clicked?.action === "mcpManageBack") {
        closeMcpManage();
        menu.notice = "";
      }
      // Clicking a server's name in the MCP list opens its manage submenu;
      // clicking any other name (or a name inside the tools / manage / form
      // views) just selects the row.
      else if (
        clicked?.key === "mcpState" &&
        !clicked.readonly &&
        !clicked.action &&
        !state.mcpToolsFor &&
        !state.mcpManageFor &&
        !state.mcpForm
      ) {
        openMcpManage(clicked.payload ?? clicked.label);
      }
      else if (clicked?.action && runPluginMenuAction(clicked.action, clicked, { state, config, cwd: process.cwd() })) {
        menu.notice = "";
      }
      else if (clicked?.key === "systemPrompt" || clicked?.key === "compactInstructions") {
        openPromptEditor(clicked.key);
      }
      else menu.notice = "";
    } else {
      if (menu.groupIndex === region.menuGroup) return;
      menu.groupIndex = region.menuGroup;
      menu.index = 0;
      menu.notice = "";
    }
    drawNow();
    return;
  }

  // The slash typeahead shares the input popup slot: the wheel moves its
  // highlight and a click runs the command under the pointer.
  if (state.slashPopup) {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveSlashPopup(key.button === 64 ? -1 : 1);
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        candidate.slashIndex !== undefined &&
        key.y >= candidate.start &&
        key.y <= candidate.end,
    );
    if (region && region.slashIndex !== undefined) {
      state.slashPopup.index = region.slashIndex;
      acceptSlashPopup(true);
    }
    return;
  }

  // The jump picker uses the same wheel and click-row behavior as the other
  // centered pickers: a click jumps to that user message immediately.
  if (state.jumpPopup) {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveJumpPopup(key.button === 64 ? -1 : 1);
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        candidate.jumpIndex !== undefined &&
        key.y >= candidate.start &&
        key.y <= candidate.end,
    );
    if (region && region.jumpIndex !== undefined) {
      state.jumpPopup.index = region.jumpIndex;
      acceptJumpPopup();
    }
    return;
  }

  // While the resume picker is open the mouse drives it: clicks resume the
  // row under the cursor, the wheel moves the selection.
  if (state.undoPopup) {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveUndoPopup(key.button === 64 ? -1 : 1);
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        candidate.undoIndex !== undefined &&
        key.y >= candidate.start &&
        key.y <= candidate.end,
    );
    if (region && region.undoIndex !== undefined) {
      state.undoPopup.index = region.undoIndex;
      acceptUndoPopup();
    }
    return;
  }

  if (state.sessionPopup) {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveSessionPopup(key.button === 64 ? -1 : 1);
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        candidate.sessionIndex !== undefined &&
        key.y >= candidate.start &&
        key.y <= candidate.end,
    );
    if (region && region.sessionIndex !== undefined) {
      state.sessionPopup.index = region.sessionIndex;
      acceptSessionPopup();
    }
    return;
  }

  // Standard xterm wheel events use button 64 (up) and 65 (down). Some
  // terminals report 66 for wheel down as well; button 3 is a release and
  // must not be treated as a wheel-down press.
  if (key.button === 64 || key.button === 65 || key.button === 66) {
    if (thinkPick) {
      const n = thinkPick.levels.length;
      if (n) thinkPick.index = (thinkPick.index + (key.button === 64 ? n - 1 : 1)) % n;
      drawNow();
      return;
    }
    if (shellPick) {
      shellPick.index = (shellPick.index + 1) % 2;
      drawNow();
      return;
    }
    const step = Math.min(20, Math.max(1, Math.floor(config.wheelScrollLines) || 3));
    // A wheel notch inside a collapsed tool box scrolls its capped subwindow
    // only while the box is still streaming/generating; a finished collapsed
    // box leaves the notch to the transcript.
    if (state.jobView === null && state.sessionView === "chat") {
      const boxRegion = clickRegions.find(
        (candidate) =>
          candidate.entryIndex >= 0 &&
          key.y >= candidate.start &&
          key.y <= candidate.end,
      );
      const entry = boxRegion ? state.entries[boxRegion.entryIndex] : undefined;
      if (entry?.streaming === true && entry.fileRead && entry.collapsed !== false && !entry.imagePath) {
        const max = collapsedBoxScrollMax(entry, cols(), config);
        if (max > 0) {
          const current = Math.min(max, Math.max(0, entry.boxScroll ?? 0));
          const delta = key.button === 64 ? -step : step;
          const next = Math.min(max, Math.max(0, current + delta));
          // Landing on the newest row resumes auto-follow as more chunks arrive.
          entry.boxScroll = next >= max ? Number.MAX_SAFE_INTEGER : next;
          bumpTranscript();
          drawNow();
          return;
        }
      }
    }
    selection = null;
    if (key.button === 64) {
      scrollUp(step);
    } else {
      state.scrollOffset = Math.max(0, state.scrollOffset - step);
      drawNow();
    }
    return;
  }

  // Right press arms a right-drag selection; a plain right click (release
  // without motion) re-copies the standing selection.
  if (key.button === 2) {
    const win = statsWindowBox();
    statsBoxSel =
      win !== null &&
      key.y >= win.top &&
      key.y <= win.bottom &&
      key.x >= win.left &&
      key.x <= win.right
        ? win
        : null;
    selecting = true;
    selectionDragged = false;
    rmbAnchor = { x: key.x, y: key.y };
    return;
  }
  if (key.button !== 0) return;

  // Left click on the transcript scrollbar column jumps the view.
  const sb = scrollbarInfo;
  if (sb && key.x === sb.col && key.y >= sb.top && key.y < sb.top + sb.height) {
    const row = key.y - sb.top;
    const maxStart = Math.max(0, sb.total - sb.area);
    const newStart = Math.min(maxStart, Math.max(0, sb.start + (row - sb.thumbTop)));
    state.scrollOffset = Math.min(maxScrollOffset(), Math.max(0, sb.total - sb.area - newStart));
    selection = null;
    drawNow();
    return;
  }

  // A press on a suggestion row acts immediately; any other transcript press
  // arms a selection and defers the click action to the release.
  const region = clickRegions.find(
    (candidate) => key.y >= candidate.start && key.y <= candidate.end,
  );
  if (region && region.suggestionIndex !== undefined && state.suggestions) {
    state.suggestions.index = region.suggestionIndex;
    acceptSuggestion(region.suggestionIndex);
    return;
  }

  selecting = true;
  selectionDragged = false;
  const win = statsWindowBox();
  const insideWindow =
    win !== null &&
    key.y >= win.top &&
    key.y <= win.bottom &&
    key.x >= win.left &&
    key.x <= win.right;
  selection = {
    anchor: { x: key.x, y: key.y },
    head: { x: key.x, y: key.y },
    box: insideWindow ? win : undefined,
  };
  pendingClick = { x: key.x, y: key.y };
}

/** Apply the picker's current/clicked choice and close it. */
export function applyShellChoice(index: number): void {
  shellPick = null;
  const shell = index === 0 ? "bash" : "pwsh";
  if (config.shell !== shell) {
    config.shell = shell;
    saveConfig(config);
    info(`Tool shell set to ${shell}.`);
  }
  drawNow();
}

export function handleShellPickKey(key: Key): void {
  if (!shellPick) return;
  if (key.kind === "esc") {
    shellPick = null;
    drawNow();
    return;
  }
  if (key.kind === "up" || key.kind === "down") {
    shellPick.index = (shellPick.index + 1) % 2;
    drawNow();
    return;
  }
  if (key.kind === "enter") {
    applyShellChoice(shellPick.index);
    return;
  }
  if (key.kind === "char") {
    if (key.ch === "1") return applyShellChoice(0);
    if (key.ch === "2") return applyShellChoice(1);
    if (key.ch === "b" || key.ch === "B") return applyShellChoice(0);
    if (key.ch === "p" || key.ch === "P") return applyShellChoice(1);
  }
  drawNow();
}

/** Open the thinking-level picker on the current config.thinkingLevel. */
export function openThinkPick(): void {
  const levels = thinkingAllowedValues(thinkingCapabilities);
  const current = config.thinkingLevel.trim().toLowerCase();
  const at = levels.indexOf(current);
  // The active model profile's card carries what each level does; a picker
  // over a serve with no card (or no card entries) just lists bare names.
  const card = profileForModel(config.model);
  const descriptions = card?.thinkingLevels ?? {};
  const extended = card?.extendedThinkingLevels ?? [];
  thinkPick = {
    index: at >= 0 ? at : 0,
    levels,
    defaultLevel: thinkingCapabilities?.defaultLevel ?? null,
    descriptions,
    extended,
  };
  shellPick = null;
  drawNow();
}

/** Apply the picker's current/clicked thinking level and close it. */
export function applyThinkChoice(index: number): void {
  const pick = thinkPick;
  if (!pick) return;
  const level = pick.levels[index] ?? pick.levels[0];
  thinkPick = null;
  if (level && config.thinkingLevel.trim().toLowerCase() !== level) {
    config.thinkingLevel = level;
    saveConfig(config);
    info(`Thinking level set to ${level}. Applies to the next request.`);
  }
  drawNow();
}

export function handleThinkPickKey(key: Key): void {
  if (!thinkPick) return;
  const levels = thinkPick.levels;
  if (key.kind === "esc") {
    thinkPick = null;
    drawNow();
    return;
  }
  if (key.kind === "up" || key.kind === "down") {
    const n = levels.length;
    if (n) {
      thinkPick.index =
        (thinkPick.index + (key.kind === "down" ? 1 : n - 1)) % n;
    }
    drawNow();
    return;
  }
  if (key.kind === "enter") {
    applyThinkChoice(thinkPick.index);
    return;
  }
  if (key.kind === "char") {
    // Digits pick the row on screen, not the level's absolute index: a mods
    // serve's list scrolls, and "3" means the third visible row.
    const digit = Number(key.ch);
    const { first } = thinkPickWindow(thinkPick.index, levels.length);
    if (/^[1-9]$/.test(key.ch) && first + digit <= levels.length) {
      applyThinkChoice(first + digit - 1);
      return;
    }
  }
  drawNow();
}

/** The click action for a press that never turned into a selection drag. */
export function handleTranscriptClick(x: number, y: number): void {
  // While an image preview is expanded, any click closes it.
  if (state.imagePopup) {
    state.imagePopup = null;
    drawNow();
    return;
  }

  const region = clickRegions.find(
    (candidate) =>
      y >= candidate.start &&
      y <= candidate.end &&
      (candidate.xStart === undefined ||
        (x >= candidate.xStart &&
          (candidate.xEnd === undefined || x <= candidate.xEnd))),
  );
  // The stats popup swallows every click: inside the box they stay
  // inert (so its text can be selected and copied), outside it close it.
  if (state.statsPopup) {
    if (!region?.statsBox) {
      state.statsPopup = false;
      drawNow();
    }
    return;
  }

  if (!region) {
    // A click outside an open picker dismisses it; a click in the shell
    // output pane closes the pane and shows the conversation again.
    if (state.jobView !== null) {
      exitJobView();
      return;
    }
    if (shellPick) {
      shellPick = null;
      drawNow();
    }
    if (thinkPick) {
      thinkPick = null;
      drawNow();
    }
    return;
  }

  if (state.personaPick && region.startScreenPersona !== undefined) {
    acceptPersonaPick(region.startScreenPersona);
    return;
  }

  if (state.startScreen && region.startScreenChoice !== undefined) {
    chooseCucodeMode(startScreenSurfaceId(region.startScreenChoice));
    return;
  }

  // The job strip's chip sweeps every finished subtask of this tab at once.
  if (region.jobClear) {
    clearCompletedJobs();
    return;
  }

  // The shell segment on the status row opens (or dismisses) the picker.
  if (region.shellPick) {
    shellPick = shellPick ? null : { index: config.shell === "bash" ? 0 : 1 };
    thinkPick = null;
    drawNow();
    return;
  }
  if (region.shellPickOption !== undefined) {
    applyShellChoice(region.shellPickOption);
    return;
  }
  // The think segment on the status row opens (or dismisses) the thinking
  // level picker; its option rows select a level directly.
  if (region.thinkPick) {
    if (thinkPick) {
      thinkPick = null;
      drawNow();
    } else {
      openThinkPick();
    }
    return;
  }
  if (region.thinkPickOption !== undefined) {
    applyThinkChoice(region.thinkPickOption);
    return;
  }
  if (region.askUserOption !== undefined && state.askUser) {
    // Clicking an ask_user option answers it outright - the same contract as
    // the digit shortcut, and the model is told in the tool result.
    const ask = state.askUser;
    state.askUser = null;
    ask.resolve(ask.options[region.askUserOption!] ?? null);
    drawNow();
    return;
  }
  if (shellPick) {
    // Any other click while the picker is open just dismisses it.
    shellPick = null;
    drawNow();
    return;
  }
  if (thinkPick) {
    // Any other click while the thinking-level picker is open dismisses it.
    thinkPick = null;
    drawNow();
    return;
  }

  // The ctx readout is a button: clicking opens the stats popup.
  if (region.ctxStats) {
    if (state.sessionView !== "chat") state.scrollOffset = 0;
    state.sessionView = "chat";
    state.statsPopup = true;
    drawNow();
    return;
  }

  // The tok/s readout is a button: click to flip between the session
  // average and the recent-window live speed.
  if (region.speedToggle) {
    speedMode = speedMode === "avg" ? "live" : "avg";
    info(speedMode === "live" ? "Speed readout: live (last 2s window)." : "Speed readout: average (whole session).");
    drawNow();
    return;
  }

  // The mode indicator is a button: clicking flips plan/build.
  if (region.modeToggle) {
    switchMode(state, state.mode === "plan" ? "build" : "plan");
    return;
  }

  // In chat there is no plan/build to flip, so the same button asks who is
  // answering: the chooser opens in the start window's own panel style.
  if (region.personaToggle) {
    openPersonaPick(false);
    return;
  }

  if (region.suggestionIndex !== undefined && state.suggestions) {
    state.suggestions.index = region.suggestionIndex;
    acceptSuggestion(region.suggestionIndex);
    return;
  }

  // The pane's own rows stand in for the conversation: a click on one closes
  // the pane rather than toggling session entries that are not on screen.
  if (state.jobView !== null && region.entryIndex >= 0) {
    exitJobView();
    return;
  }

  const entry = state.entries[region.entryIndex];

  // Clicking an image thumbnail expands it over the chat.
  if (entry?.imagePath) {
    state.imagePopup = { path: entry.imagePath, crop: null, zoom: 1, cx: 0, cy: 0 };
    drawNow();
    return;
  }

  if (!entry?.fileRead) return;

  entry.collapsed = !(entry.collapsed ?? true);
  // Collapsing a streaming box resumes following its newest rows; collapsing a
  // finished box starts at the top of its static preview.
  if (entry.collapsed) {
    entry.boxScroll = entry.streaming === true ? Number.MAX_SAFE_INTEGER : 0;
  }
  bumpTranscript();
  logAction("tool_output_toggle", {
    entryIndex: region.entryIndex,
    collapsed: entry.collapsed,
  });
  drawNow();
}

export function copySelection(): void {
  const sel = selection;
  if (!sel) return;
  const text = extractSelectedText(screenLines, sel, cols());
  if (!text.trim()) {
    selection = null;
    return;
  }
  void copyToClipboard(text);
  logAction("selection_copied", { chars: text.length });
  setStatusNote(`Copied ${text.length} characters`);
  drawNow();
}

/** Read the system clipboard without writing anything to the TUI stdout. */
export async function readFromClipboard(): Promise<string | null> {
  const commands: string[][] = process.platform === "win32"
    ? [
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
        ["pwsh", "-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"],
      ]
    : process.platform === "darwin"
      ? [["pbpaste"]]
      : [
          ["xclip", "-selection", "clipboard", "-o"],
          ["xsel", "--clipboard", "--output"],
          ["wl-paste", "--no-newline"],
        ];
  for (const command of commands) {
    try {
      const proc = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      const [text, code] = await Promise.all([
        new Response(proc.stdout).text(),
        proc.exited,
      ]);
      if (code === 0) return text.replace(/\0/g, "");
    } catch {
      // Try the next platform clipboard reader.
    }
  }
  return null;
}

export async function copyToClipboard(text: string): Promise<void> {
  if (process.platform === "win32") {
    try {
      const proc = Bun.spawn(["clip.exe"], {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
      });
      // clip.exe wants UTF-16LE (BOM) for Unicode and CRLF line endings.
      proc.stdin.write(
        Buffer.from(`\uFEFF${text.replace(/\r?\n/g, "\r\n")}`, "utf16le"),
      );
      proc.stdin.end();
      await proc.exited;
      return;
    } catch {
      // fall through to OSC 52
    }
  }
  const b64 = Buffer.from(text, "utf8").toString("base64");
  process.stdout.write(`\x1b]52;c;${b64}\x07`);
}

// Seams for stay-behind code: the selection flags live here; clears from
// the tab strip and key dispatcher still make call these setters.
export function setSelection(next: ScreenSelection | null): void { selection = next; }
export function setPendingClick(next: { x: number; y: number } | null): void { pendingClick = next; }
export function setSelecting(next: boolean): void { selecting = next; }
export function setRmbAnchor(next: { x: number; y: number } | null): void { rmbAnchor = next; }
export function setSelectionDragged(next: boolean): void { selectionDragged = next; }
