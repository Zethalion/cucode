import type { Entry } from "./ui";

/** One user-authored transcript entry that /jump can navigate to. */
export interface JumpTarget {
  /** Zero-based index in the session entry log (or the supplied entries array). */
  entryIndex: number;
  /** Raw prompt text, before the picker flattens it for display. */
  prompt: string;
  /** Entry timestamp, when the entry has one. */
  time?: number;
}

/**
 * Collect visible user-message entries in chronological order. Tool, assistant,
 * and internal hidden entries are not jump targets; entry indexes remain
 * aligned with the source array so the renderer can locate the chosen row.
 */
export function jumpHistory(entries: Entry[]): JumpTarget[] {
  const targets: JumpTarget[] = [];
  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex];
    if (entry.kind !== "user" || entry.hidden || !entry.text.trim()) continue;
    const target: JumpTarget = { entryIndex, prompt: entry.text };
    if (typeof entry.t === "number") target.time = entry.t;
    targets.push(target);
  }
  return targets;
}
