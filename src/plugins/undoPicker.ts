// Built-in undo picker plugin. pickers.ts and undo.ts retain the core
// conversation/session contracts; this module owns /undo and its overlay.

import { parsePositiveInt } from "../dispatch";
import { info } from "../main";
import { closeUndoPopup, openUndoPopup, performUndo } from "../pickers";
import { state } from "../sessions";
import { undoHistory } from "../undo";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "undo-picker",
  name: "Undo Picker",
  version: "1.0.0",
  description: "Undo command and conversation history picker.",
  builtIn: true,
  defaultEnabled: true,
} as const;

export function activate(ctx: PluginContext): void {
  ctx.onDispose(() => {
    if (state.undoPopup) closeUndoPopup();
  });
  ctx.registerCommand({
    name: "undo",
    description: "roll back prompt turns",
    surfaces: ["code"],
    handler: (rest) => {
      if (state.compacting) {
        info("Cannot undo mid-compaction; wait for it to finish.");
        return true;
      }
      if (state.streaming) {
        info("Cannot undo while the model is answering; press Esc first.");
        return true;
      }
      const wanted = rest.trim() === "" ? 1 : parsePositiveInt(rest.trim()) ?? 0;
      if (rest.trim() !== "" && wanted < 1) {
        info("Usage: /undo [n], n a positive integer (default 1).");
        return true;
      }
      const history = undoHistory(state.entries, state.messages);
      if (history.length === 0) {
        info("Nothing to undo: this conversation has no prompt turns.");
        return true;
      }
      if (rest.trim() === "") {
        openUndoPopup();
        return true;
      }
      if (wanted > history.length) {
        info(`Cannot undo ${wanted} turns: this conversation has ${history.length}.`);
        return true;
      }
      performUndo(history[history.length - wanted], wanted);
      return true;
    },
  });
  ctx.registerOverlay({
    id: "undo-picker",
    open: () => openUndoPopup(),
    close: () => closeUndoPopup(),
  });
}
