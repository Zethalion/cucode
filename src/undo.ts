import type { ChatMessage } from "./api";
import type { Entry } from "./ui";

/** One prompt turn, located in both the transcript and the wire history. */
export interface UndoTarget {
  /** Index into the transcript entries: everything from here on is dropped. */
  entryIndex: number;
  /** Index into the wire messages: everything from here on is dropped. */
  messageIndex: number;
  /** The prompt exactly as the user typed it, for the restored input box. */
  prompt: string;
}

/**
 * Every prompt turn, in chronological order, paired by text: submitPrompt logs
 * the raw prompt as a `user` entry and runTurn sends that same text as the user
 * message with attachment blocks appended after a blank line, which is why a
 * prefix match counts. Injected notes (memory saves) share the user role but
 * are logged as `tool` entries, and image detail-view entries have no wire
 * message: neither is a turn. Each entry pairs at most once, scanning forward.
 */
export function undoHistory(entries: Entry[], messages: ChatMessage[]): UndoTarget[] {
  const turns: UndoTarget[] = [];
  let next = 0;
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const message = messages[messageIndex];
    if (message.role !== "user" || typeof message.content !== "string") continue;
    for (let e = next; e < entries.length; e += 1) {
      const entry = entries[e];
      if (entry.kind !== "user" || !entry.text) continue;
      if (message.content === entry.text || message.content.startsWith(`${entry.text}\n\n`)) {
        turns.push({ entryIndex: e, messageIndex, prompt: entry.text });
        next = e + 1;
        break;
      }
    }
  }
  return turns;
}
