// Context compaction: message-window surgery (keep-start selection,
// oldest-first drop until the budget fits, chatml rough sizing) and the
// summarizer call behind /compact. Carved from main.ts in phase 12a of
// the main-split refactor; the summarizer call, its transcript budget and
// the no-summary fallback were rewritten after a compaction deleted 478
// turns of a live session and the next `--resume last` came back empty.

import { ChatMessage, estimateContextTokens, streamChat } from "./api";
import { Config, compactTriggerTokensFor, config } from "./config";
import { debugCall } from "./debug";
import { formatConversationForSummary } from "./pickers";
import { drawNow } from "./render";
import { logAction, memoryReinjectAfterCompact, saveCompactSnapshot, saveCurrentSession, showCompactionSummary, state } from "./sessions";
import type { AppState } from "./main";
import { chatNote, info, start } from "./main";


export function selectKeepStart(messages: ChatMessage[], keepTokens: number): number {
  if (messages.length <= 1) return 1;

  // Pick the latest user turn whose tail is at least `keepTokens` long.
  // That keeps the recent working context while summarizing older turns.
  for (let i = messages.length - 1; i >= 1; i -= 1) {
    if (messages[i].role !== "user") continue;
    if (estimateContextTokens(messages.slice(i)) >= keepTokens) return i;
  }

  return 1;
}

export function dropOldestMessages(messages: ChatMessage[], budget: number): ChatMessage[] {
  if (messages.length <= 1) return messages;

  const system = messages[0];
  let start = 1;
  let total = estimateContextTokens(messages);

  while (total > budget && start < messages.length) {
    let nextUser = start + 1;
    while (nextUser < messages.length && messages[nextUser].role !== "user") nextUser += 1;
    if (nextUser >= messages.length) break;

    const block = messages.slice(start, nextUser);
    total -= estimateContextTokens(block);
    start = nextUser;
  }

  return [system, ...messages.slice(start)];
}

/**
 * What one compaction attempt produced. `failure` and `dropped` exist because
 * the old shape reported only the summary: a compaction that deleted hundreds
 * of turns after its summarizer call died looked exactly like a successful
 * one, both in chat and in the saved record.
 */
export interface CompactOutcome {
  messages: ChatMessage[];
  summary: string;
  /** The summarizer could not produce notes; this is why ("" when it did). */
  failure: string;
  /** Messages taken out of the window (0 when nothing was cut). */
  dropped: number;
}

/** Marker carried by the note that replaces turns cut without a summary. */
const LOSS_NOTE = "Context compaction note:";

/**
 * One message's worth of transcript, clipped: a single 300 KB tool dump must
 * not eat the whole summarizer budget on its own.
 */
const SUMMARIZER_MESSAGE_CAP_CHARS = 2000;

/**
 * Transcript the summarizer is sent, capped so the request that asks for
 * notes fits the very window the conversation is being compacted for. An
 * uncapped transcript is what killed every large-session compaction in the
 * field: a 946 KB summary request against a provider that had refused the
 * conversation itself, so compaction always landed in the no-summary
 * fallback. Newest turns are kept (they carry the current task); the ones
 * past the budget are named in an elision marker the model is told about.
 */
export function summarizerTranscript(
  older: ChatMessage[],
  budgetChars: number,
): { text: string; elided: number } {
  const clipped = (message: ChatMessage): string => {
    const line = formatConversationForSummary([message]);
    return line.length > SUMMARIZER_MESSAGE_CAP_CHARS
      ? `${line.slice(0, SUMMARIZER_MESSAGE_CAP_CHARS)}\n[… clipped]`
      : line;
  };

  const parts: string[] = [];
  let used = 0;
  let i = older.length - 1;
  for (; i >= 0; i -= 1) {
    const line = clipped(older[i]);
    if (used + line.length > budgetChars) break;
    parts.unshift(line);
    used += line.length;
  }

  const elided = i + 1;
  if (elided > 0) {
    parts.unshift(
      `[${elided} older turn${elided === 1 ? "" : "s"} elided: the transcript ` +
        "exceeded the summarizer budget, so the notes start where the history was cut] ",
    );
  }
  return { text: parts.join("\n\n"), elided };
}

/** Character budget for the transcript: the trigger in tokens, at ~4 chars
 *  per token, floored for tiny windows and capped so a wide-window engine is
 *  not asked to re-read a whole session from scratch. */
function summarizerBudgetChars(cfg: Config): number {
  const trigger = Math.max(1, compactionTriggerTokens(cfg));
  return Math.max(4_000, Math.min(trigger * 4, 200_000));
}

/** How many turns the loss note already in the window says were cut (0 when
 *  there is no note), so a second compaction can keep saying what is missing. */
function carriedLossCount(messages: ChatMessage[]): number {
  const text = String(messages[1]?.content ?? "");
  if (!text.startsWith(LOSS_NOTE)) return 0;
  const n = Number(/(\d+) earlier turn/.exec(text)?.[1] ?? "");
  return Number.isFinite(n) ? n : 0;
}

/**
 * The cut made when no summary came back. Keep the recent working window the
 * summary path would have kept, and only cut deeper when even that window is
 * over budget. The budget is the trigger OR the configured keep window,
 * whichever is larger: shaving a conversation to a trigger smaller than the
 * keep request deletes the working context and re-arms the guard at the next
 * step anyway (that is what turned one failed summarizer call into 44
 * compaction passes in a single session).
 *
 * Crucially, what goes, goes with a note: the model is told which of its own
 * history is missing instead of finding the conversation silently beginning
 * mid-thought. And when the window already fits the budget, nothing goes at
 * all: a summarizer failure alone is not a reason to delete turns.
 */
function fallbackWindow(
  messages: ChatMessage[],
  cfg: Config,
  start: number,
  reason: string,
): { messages: ChatMessage[]; dropped: number } {
  const trigger = Math.max(1, compactionTriggerTokens(cfg));
  const budget = Math.max(trigger, Math.max(1, cfg.compactKeepTokens));

  // No room needed, no cut: the whole point of the fallback is to make space,
  // and deleting turns whose content nobody summarized is a loss, not a saving.
  // (A provider that really refuses the request is handled by the calibrated
  // overflow path in runTurn, which knows the engine's own numbers.)
  if (estimateContextTokens(messages) <= budget) {
    return { messages, dropped: 0 };
  }

  // A loss note from an earlier compaction sits at index 1 (every compaction
  // puts its marker there). It is replaced rather than stacked, and the turns
  // it names stay counted as missing.
  const carried = carriedLossCount(messages);
  const carriesNote = carried > 0 || String(messages[1]?.content ?? "").startsWith(LOSS_NOTE);
  const lostCount = start - 1 - (carriesNote ? 1 : 0) + carried;

  const head = [messages[0]];
  let tail = messages.slice(start);
  const note = (): ChatMessage => ({
    role: "system",
    content:
      `${LOSS_NOTE} ${lostCount} earlier turn(s) were cut from this ` +
      `conversation without notes (summarizer unavailable: ${reason}). The ` +
      "session's transcript log still holds them; the model no longer sees " +
      "them. Do not assume the surviving turns are the start of the work.",
  });

  let window = [...head, note(), ...tail];
  // Still over budget: drop the oldest turns of the kept tail, one user
  // boundary at a time, never the newest turn itself.
  while (estimateContextTokens(window) > budget && tail.length > 1) {
    let nextUser = 1;
    while (nextUser < tail.length && tail[nextUser].role !== "user") nextUser += 1;
    if (nextUser >= tail.length) break;
    tail = tail.slice(nextUser);
    window = [...head, note(), ...tail];
  }

  return { messages: window, dropped: messages.length - window.length };
}

/** One-line, length-clipped form of a provider/transport error: the HTTP body
 *  of a refusal runs to kilobytes and would bury the chat note it lands in. */
function briefReason(reason: string): string {
  const oneLine = reason.replace(/\s+/g, " ").trim();
  return oneLine.length > 240 ? `${oneLine.slice(0, 240)}…` : oneLine;
}

/**
 * One honest line (plus a second one when the summarizer failed) about what a
 * compaction did. `before` is the turn guard's reading of the outgoing
 * request, `after` is our own character estimate of what is left: they are
 * different measurements, so they are labeled instead of printed as a single
 * "257,818 -> 1,832 tokens" pair that read like a collapse. The failure gets
 * its own row: the transcript renders per row, and a failure appended to the
 * end of a long line is how "the summary died" stopped being visible at all.
 */
export function compactionReport(
  before: number,
  after: number,
  outcome: CompactOutcome,
  label = "Context compaction",
): string {
  const parts = [
    `${before.toLocaleString("en-US")} request tokens -> ` +
      `~${after.toLocaleString("en-US")} estimated tokens kept`,
  ];
  if (outcome.dropped > 0) {
    parts.push(
      `${outcome.dropped.toLocaleString("en-US")} messages replaced by ` +
        (outcome.summary ? "handoff notes" : "a note saying they are gone"),
    );
  }
  const head = `${label}: ${parts.join("; ")}.`;
  if (!outcome.failure) return head;
  return `${head}\n${label}: summary failed, ${outcome.dropped > 0 ? "the cut has no notes" : "nothing was cut"} (${briefReason(outcome.failure)}).`;
}

export async function compactMessages(
  messages: ChatMessage[],
  config: Config,
  chatMode = false,
  personaName?: string,
): Promise<CompactOutcome> {
  const untouched: CompactOutcome = { messages, summary: "", failure: "", dropped: 0 };
  if (messages.length <= 1) return untouched;

  const keepTokens = Math.max(1, config.compactKeepTokens);
  const start = selectKeepStart(messages, keepTokens);

  if (start <= 1) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return untouched;
  }

  const older = messages.slice(1, start);
  if (older.length === 0) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return untouched;
  }

  const originalSystem = messages[0];
  const transcript = summarizerTranscript(older, summarizerBudgetChars(config));

  let summary = "";
  let failure = "";

  try {
    debugCall(config, "compaction", "summary_request", {
      olderMessages: older.length,
      keepTokens,
      transcriptLength: transcript.text.length,
      elidedTurns: transcript.elided,
    });
    const compactionSystemPrompt = chatMode
      ? `You are compacting a persona chat conversation${personaName ? ` with ${personaName}` : ""} into continuity notes for the same persona. These notes replace the transcript: anything you omit is lost to the persona that continues.`
      : "You are compacting a coding-assistant conversation into the handoff notes for the next session of the same work. These notes replace the transcript: anything you omit is lost to the agent that continues.";
    const compactionUserPrompt = chatMode
      ? `${config.compactInstructions}\n\n` +
        "Write the continuity notes for the persona chat. Keep details that change what the persona says or remembers next: persona identity and tone, relationship context, user facts/preferences, open topics, unresolved questions, and continuity notes. Do not turn it into coding handoff notes. Cover, in this order, skipping sections that are empty:\n" +
        "1. Persona - identity, tone, boundaries.\n" +
        "2. Relationship - how the persona and user talk, nicknames, context.\n" +
        "3. User facts - preferences, decisions, personal details stated.\n" +
        "4. Open topics - what is unresolved or in flight.\n" +
        "5. Continuity - what the persona should remember next.\n" +
        "The transcript below may be clipped per message and may open with an elision marker: summarize what is there, and say plainly that older history was cut. No filler prose, no hedging.\n\n" +
        `Conversation to compact:\n\n${transcript.text}`
      : `${config.compactInstructions}\n\n` +
        "Write the handoff notes. Density beats brevity: every detail that could change the next action stays, and file paths, identifiers, commands, commit hashes, version numbers, and error messages are kept verbatim. Cover, in this order, skipping sections that are empty:\n" +
        "1. Task - what was asked, and how the ask evolved.\n" +
        "2. Decisions - what was chosen and why, including what was rejected.\n" +
        "3. Changes - files touched and what changed in each; commits made, with hashes.\n" +
        "4. State - what works or fails right now; test and build results; exact error text.\n" +
        "5. Pending - what was in flight when this cut, and the next concrete step.\n" +
        "6. Traps - environment facts, flaky behavior, and dead ends worth not repeating.\n" +
        "Turns may quote the assistant's working notes in [reasoning] blocks: mine them for decisions, state, and traps instead of dropping them. The transcript below may be clipped per message and may open with an elision marker: summarize what is there, and say plainly that older history was cut. No filler prose, no hedging.\n\n" +
        `Conversation to compact:\n\n${transcript.text}`;
    const result = await streamChat({
      config,
      messages: [
        { role: "system", content: compactionSystemPrompt },
        { role: "user", content: compactionUserPrompt },
      ],
      tools: [],
      chatMode,
    });

    summary = (result.content || result.reasoning).trim();
    debugCall(config, "compaction", "summary", {
      olderMessages: older.length,
      summaryLength: summary.length,
    });
  } catch (error) {
    failure = (error as Error)?.message || String(error);
    debugCall(config, "compaction", "summary_error", {
      olderMessages: older.length,
      message: failure,
    });
  }

  if (!summary) {
    if (!failure) failure = "the summarizer returned no notes";
    const cut = fallbackWindow(messages, config, start, failure);
    debugCall(config, "compaction", "fallback", {
      olderMessages: older.length,
      dropped: cut.dropped,
    });
    return {
      messages: cut.messages,
      summary: "",
      failure,
      dropped: messages.length - cut.messages.length,
    };
  }

  return {
    messages: [
      originalSystem,
      {
        role: "system",
        content: `Earlier conversation summary:\n${summary}`,
      },
      ...messages.slice(start),
    ],
    summary,
    failure: "",
    dropped: start - 1,
  };
}

export function compactionTriggerTokens(cfg: Config): number {
  return compactTriggerTokensFor(cfg);
}

/**
 * The context size the compaction gate is checked against. The character
 * estimate alone systematically under-counts (dense code, tool schemas,
 * template markers): a session can sit "under trigger" on the estimate and
 * still be refused by the provider with context_length_exceeded. Once the
 * provider has reported the exact prompt size, trust it and add only the
 * estimate of the messages appended since that measurement.
 */
export function contextTokensGuard(st: AppState): number {
  const est = estimateContextTokens(st.messages);
  const seen = st.enginePrompt;
  if (!seen || st.messages.length < seen.messages) return est;
  return Math.max(est, seen.tokens + estimateContextTokens(st.messages.slice(seen.messages)));
}

export async function compactNow(): Promise<void> {
  const st = state;
  if (st.compacting) {
    info("Compaction is already in progress.");
    return;
  }
  if (st.streaming) {
    info("Wait for the current reply to finish before compacting.");
    return;
  }

  const before = estimateContextTokens(st.messages);
  st.compacting = true;
  logAction("compact_manual_start", { before });
  debugCall(config, "compaction", "manual_start", { before });
  info("Compacting conversation...");

  try {
    // The copy `/compact restore` rolls back to, taken before anything is cut.
    saveCompactSnapshot(st);
    const outcome = await compactMessages(
      st.messages,
      config,
      st.cucodeMode === "chat",
      st.persona ?? undefined,
    );
    st.messages = outcome.messages;
    st.enginePrompt = undefined;
    st.compactFailedAt = outcome.failure ? Date.now() : 0;
    memoryReinjectAfterCompact(st);
    showCompactionSummary(st, outcome.summary);
    st.tokensUsed = estimateContextTokens(st.messages);
    logAction("compact_manual_end", {
      before,
      after: st.tokensUsed,
      dropped: outcome.dropped,
      failure: outcome.failure || undefined,
    });
    debugCall(config, "compaction", "manual_end", {
      before,
      after: st.tokensUsed,
      dropped: outcome.dropped,
    });
    chatNote(
      compactionReport(before, st.tokensUsed, outcome, "Compaction complete"),
      st,
    );
  } catch (error) {
    logAction("compact_manual_error", {
      message: (error as Error).message,
    });
    debugCall(config, "compaction", "manual_error", {
      message: (error as Error).message,
    });
    chatNote(`Compaction failed: ${(error as Error).message}`, st);
  } finally {
    st.compacting = false;
    saveCurrentSession(st);
    drawNow();
  }
}
