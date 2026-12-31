// Built-in context-compaction plugin.
//
// This plugin owns automatic and manual compaction: keep-start selection,
// summarizer transcript budget, handoff notes, no-summary fallback, the
// compaction gate/report, /compact and /compactcfg commands, and the
// compaction config menu rows. Core turn/command modules consult the
// registered PluginCompaction contribution; disabling this plugin removes
// compaction entirely.

import { ChatMessage, estimateContextTokens, estimateMessageTokens, streamChat } from "../api";
import { Config, compactTriggerTokensFor, config, saveConfig } from "../config";
import { debugCall } from "../debug";
// Type only: menu owns the plugin registry, so a value import here would be a
// module cycle (plugins.ts -> this file -> menu.ts -> plugins.ts). The runtime
// helper is pulled in lazily where it is needed.
import type { ToolDefinition } from "../menu";
import { invokePluginHook, surfaceFor } from "../surfaces";
import type { CompactOutcome, PluginCompaction } from "../surfaces";
import type { AppState } from "../main";
import type { PluginContext } from "../plugins";
import type { MenuField } from "../ui";

export const manifest = {
  id: "context-compaction",
  name: "Context Compaction",
  version: "1.0.0",
  description: "Summarizes older turns into handoff notes when the context approaches its window.",
  builtIn: true,
  defaultEnabled: true,
} as const;

/** Transcript line for one message, kept local so this plugin stays cycle-free. */
function transcriptLine(message: ChatMessage): string {
  if (message.role === "assistant") {
    const calls = message.tool_calls
      ? message.tool_calls.map((call) => `${call.function.name}(${call.function.arguments})`).join(", ")
      : "";
    return `assistant: ${message.content}${calls ? `\n  tool calls: ${calls}` : ""}`;
  }
  if (message.role === "tool") {
    return `tool ${message.name ?? ""}: ${message.content}`;
  }
  return `${message.role}: ${message.content}`;
}


export function selectKeepStart(messages: ChatMessage[], keepTokens: number): number {
  if (messages.length <= 1) return 1;

  let lastUser = -1;
  let userCount = 0;
  for (let i = 1; i < messages.length; i += 1) {
    if (messages[i].role === "user") {
      lastUser = i;
      userCount += 1;
    }
  }

  // A single-user agentic loop has no later user boundary to cut at. Keep the
  // recent tail from an assistant boundary (a whole tool-call step) instead,
  // so the older steps can be summarized and the session stops overflowing.
  // This also holds after a compaction: the summary note at index 1 pushes
  // the sole user turn to index 2, and treating that turn as the cut point
  // would keep the whole agentic tail and re-summarize only the note.
  if (userCount <= 1) {
    for (let i = messages.length - 1; i >= 2; i -= 1) {
      if (messages[i].role !== "assistant") continue;
      if (estimateContextTokens(messages.slice(i)) >= keepTokens) return i;
    }
    return 1;
  }

  // Pick the latest user turn whose tail is at least `keepTokens` long.
  // That keeps the recent working context while summarizing older turns.
  if (lastUser > 1 && estimateContextTokens(messages.slice(lastUser)) >= keepTokens) return lastUser;

  // The latest user turn is shorter than the keep window: walk back to the
  // nearest valid boundary (user or assistant) whose suffix reaches it.
  for (let i = messages.length - 1; i >= 1; i -= 1) {
    const role = messages[i].role;
    if (role !== "user" && role !== "assistant") continue;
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

/** Marker carried by the note that replaces turns cut without a summary. */
const LOSS_NOTE = "Context compaction note:";

/**
 * One message's worth of transcript, clipped: a single 300 KB tool dump must
 * not eat the whole summarizer budget on its own.
 */
const SUMMARIZER_MESSAGE_CAP_CHARS = 2000;

/**
 * The summarizer has no wall-clock timeout of its own: a local engine that
 * reasons verbosely may spend a long time on a compaction call before it
 * emits notes, and cutting it short would trade a useful summary for the
 * no-summary fallback. Manual compaction remains abortable through the
 * external signal (`ESC`), and a provider refusal still lands in fallback.
 */

/**
 * The summarizer needs notes, not a long reasoning channel. Thinking is
 * disabled for the summary call, and a character cap bounds engines that
 * ignore the toggle so a runaway thinking blob cannot stall compaction.
 */
const SUMMARY_REASONING_CHARS = 4_000;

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
  // One message's transcript line, built directly: formatConversationForSummary
  // wraps a single message in a one-element array and joins it, which is a
  // needless allocation per message on a long history.
  const clipped = (message: ChatMessage): string => {
    const line = transcriptLine(message);
    return line.length > SUMMARIZER_MESSAGE_CAP_CHARS
      ? `${line.slice(0, SUMMARIZER_MESSAGE_CAP_CHARS)}\n[… clipped]`
      : line;
  };

  // Collect newest-first, then reverse once: `unshift` into a growing array is
  // O(n) per element, so the old loop was quadratic on the very histories this
  // function exists to bound.
  const parts: string[] = [];
  let used = 0;
  let i = older.length - 1;
  for (; i >= 0; i -= 1) {
    const line = clipped(older[i]);
    if (used + line.length > budgetChars) break;
    parts.push(line);
    used += line.length;
  }
  parts.reverse();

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
  // it names stay counted as missing. A successful summary note at index 1 is
  // handoff notes, not a loss marker: keep it in the head so a failed
  // summarizer does not throw away notes an earlier compaction earned.
  const carried = carriedLossCount(messages);
  const prior = messages[1];
  const priorIsLossNote = String(prior?.content ?? "").startsWith(LOSS_NOTE);
  const priorIsSummary = prior?.role === "system" && !priorIsLossNote;
  const carriesNote = carried > 0 || priorIsLossNote;

  let tail = messages.slice(start);
  const tailHasUser = tail.some((message) => message.role === "user");
  let keptUser: ChatMessage | null = null;
  if (!tailHasUser) {
    // A single-user agentic loop has no user boundary in the kept tail; keep
    // the latest user message so the task itself is not lost with the cut.
    for (let i = start - 1; i >= 1; i -= 1) {
      if (messages[i].role === "user") {
        keptUser = messages[i];
        break;
      }
    }
  }
  const lostCount =
    start - 1 - (priorIsSummary ? 1 : 0) - (carriesNote ? 1 : 0) - (keptUser ? 1 : 0) + carried;

  const head = priorIsSummary ? [messages[0], prior] : [messages[0]];
  const note = (): ChatMessage => ({
    role: "system",
    content:
      `${LOSS_NOTE} ${lostCount} earlier turn(s) were cut from this ` +
      `conversation without notes (summarizer unavailable: ${reason}). The ` +
      "session's transcript log still holds them; the model no longer sees " +
      "them. Do not assume the surviving turns are the start of the work.",
  });

  // Token totals are kept incrementally: the head and note are fixed, so only
  // the tail's sum moves as blocks are dropped. Re-estimating the whole
  // window each iteration was O(n^2) across the loop.
  const noteMessage = note();
  const fixedTokens =
    estimateContextTokens(head) +
    estimateMessageTokens(noteMessage) +
    (keptUser ? estimateMessageTokens(keptUser) : 0);
  let tailTokens = estimateContextTokens(tail);
  let window = [...head, noteMessage, ...(keptUser ? [keptUser] : []), ...tail];
  // Still over budget: drop the oldest blocks of the kept tail, one boundary
  // at a time, never the newest turn itself. User boundaries are used when
  // the tail holds user turns; a single-user agentic tail drops whole
  // assistant/tool-call steps instead.
  while (fixedTokens + tailTokens > budget && tail.length > 1) {
    let dropCount = 0;
    if (tailHasUser) {
      let nextUser = 1;
      while (nextUser < tail.length && tail[nextUser].role !== "user") nextUser += 1;
      if (nextUser >= tail.length) break;
      dropCount = nextUser;
    } else {
      let nextAssistant = 1;
      while (nextAssistant < tail.length && tail[nextAssistant].role !== "assistant") nextAssistant += 1;
      if (nextAssistant >= tail.length) break;
      dropCount = nextAssistant;
    }
    for (let k = 0; k < dropCount; k += 1) tailTokens -= estimateMessageTokens(tail[k]);
    tail = tail.slice(dropCount);
    window = [...head, noteMessage, ...(keptUser ? [keptUser] : []), ...tail];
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
  compactionPrompts?: { system: string; user: string },
  signal?: AbortSignal,
  live?: { tools: readonly ToolDefinition[] },
): Promise<CompactOutcome> {
  const untouched: CompactOutcome = { messages, summary: "", failure: "", dropped: 0 };
  if (messages.length <= 1) return untouched;

  const keepTokens = Math.max(1, config.compactKeepTokens);
  const start = selectKeepStart(messages, keepTokens);

  if (start <= 1) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return untouched;
  }

  const tail = messages.slice(start);
  const tailHasUser = tail.some((message) => message.role === "user");
  let keptUser: ChatMessage | null = null;
  let older = messages.slice(1, start);
  if (!tailHasUser) {
    // A single-user agentic loop has no user message in the kept tail; keep
    // the latest user message so the model still sees the task, and summarize
    // only the older assistant/tool-call steps.
    for (let i = start - 1; i >= 1; i -= 1) {
      if (messages[i].role === "user") {
        keptUser = messages[i];
        older = messages.slice(1, i).concat(messages.slice(i + 1, start));
        break;
      }
    }
  }
  if (older.length === 0) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return untouched;
  }

  const originalSystem = messages[0];

  // The notes request rides the live conversation instead of opening one of
  // its own. A local engine parks a KV checkpoint per conversation in a
  // bounded RAM pool sized for the ONE conversation the agent thread keeps
  // re-parking, and the old shape - own system text, the older turns flattened
  // into a single transcript message, no tools - tokenized as a different
  // conversation: it took a slot of its own and evicted the main thread's
  // parked checkpoint. The next live turn then re-read its whole prompt
  // (measured on a 380k-token session: 1,025 s of prefill per miss, 89 minutes
  // of a 5-hour session spent re-reading 2.2M tokens). The auto-titler already
  // proved the other shape - same frozen head, same tools, the side request
  // appended as one user turn, so the engine continues the conversation it
  // parked and reads only the new tail. `messages.slice(0, start)` is
  // byte-identical to the live prompt up to the cut, so the parked checkpoints
  // cover it, and the summarizer sees the real turns instead of a clipped
  // transcript.
  const ride = live?.tools ? messages.slice(0, start) : null;
  const rideTools = live?.tools ?? [];
  const transcript = ride ? null : summarizerTranscript(older, summarizerBudgetChars(config));

  let summary = "";
  let failure = "";

  debugCall(config, "compaction", "summary_request", {
      olderMessages: older.length,
      keepTokens,
      ridePrefixMessages: ride ? ride.length : 0,
      transcriptLength: transcript?.text.length ?? 0,
      elidedTurns: transcript?.elided ?? 0,
    });
    const compactionSystemPrompt = compactionPrompts?.system ?? (chatMode
      ? `You are compacting a persona chat conversation${personaName ? ` with ${personaName}` : ""} into continuity notes for the same persona. These notes replace the transcript: anything you omit is lost to the persona that continues.`
      : "You are compacting a coding-assistant conversation into the handoff notes for the next session of the same work. These notes replace the transcript: anything you omit is lost to the agent that continues.");
    // Where the history to compact actually is. Riding means the turns above
    // ARE the history - real messages, unclipped - so there is no transcript
    // to paste; the standalone shape still flattens one, for callers that
    // cannot hand over the live tool set.
    const historyTail = transcript
      ? "\n\nThe transcript below may be clipped per message and may open with an elision marker: summarize what is there, and say plainly that older history was cut. No filler prose, no hedging." +
        `\n\nConversation to compact:\n\n${transcript.text}`
      : "\n\nThe history to compact is the conversation above - everything except its most recent turns, which stay in full. There is no transcript below: read the turns themselves. Answer in prose notes; do not call a tool.";
    const defaultUserPrompt = chatMode
      ? `${config.compactInstructions}\n\n` +
        "Write the continuity notes for the persona chat. Keep details that change what the persona says or remembers next: persona identity and tone, relationship context, user facts/preferences, open topics, unresolved questions, and continuity notes. Do not turn it into coding handoff notes. Cover, in this order, skipping sections that are empty:\n" +
        "1. Persona - identity, tone, boundaries.\n" +
        "2. Relationship - how the persona and user talk, nicknames, context.\n" +
        "3. User facts - preferences, decisions, personal details stated.\n" +
        "4. Open topics - what is unresolved or in flight.\n" +
        "5. Continuity - what the persona should remember next.\n"
      : `${config.compactInstructions}\n\n` +
        "Write the handoff notes. Density beats brevity: every detail that could change the next action stays, and file paths, identifiers, commands, commit hashes, version numbers, and error messages are kept verbatim. Cover, in this order, skipping sections that are empty:\n" +
        "1. Task - what was asked, and how the ask evolved.\n" +
        "2. Decisions - what was chosen and why, including what was rejected.\n" +
        "3. Changes - files touched and what changed in each; commits made, with hashes.\n" +
        "4. State - what works or fails right now; test and build results; exact error text.\n" +
        "5. Pending - what was in flight when this cut, and the next concrete step.\n" +
        "6. Traps - environment facts, flaky behavior, and dead ends worth not repeating.\n" +
        "Turns may quote the assistant's working notes in [reasoning] blocks: mine them for decisions, state, and traps instead of dropping them.";
    // A surface that brings its own `user` wording used to lose the history
    // outright: its text replaced the whole prompt, including the transcript
    // sentence and the transcript, so a persona compaction asked for notes
    // about nothing. The history now always lands at the end of the ask.
    const compactionUserPrompt = `${compactionPrompts?.user ?? defaultUserPrompt}${historyTail}`;
    // The summarizer is asked for notes, not thinking: skip the thinking
    // channel and bound the reasoning stream so a verbose local engine cannot
    // spend minutes on this call before emitting anything. Both dials are
    // per-call (see StreamOptions) instead of a copied config: a copy restarts
    // the replay-degrade ladder at level 0 and re-renders the head with
    // different sampling, which is a different conversation to the engine -
    // the same cache miss, moved.
    const notesRequest: ChatMessage[] = ride
      ? [...ride, { role: "user", content: `${compactionSystemPrompt}\n\n${compactionUserPrompt}` }]
      : [
          { role: "system", content: compactionSystemPrompt },
          { role: "user", content: compactionUserPrompt },
        ];
    const summaryController = new AbortController();
    const onExternalAbort = (): void => summaryController.abort();
    if (signal) {
      if (signal.aborted) summaryController.abort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    let interrupted = false;
    try {
      const result = await streamChat({
        // The live config object itself: the replay-degrade ladder and the
        // pinned reasoning-field name are remembered per config object, and
        // the notes request has to send the wire shape the parked conversation
        // was built with.
        config,
        messages: notesRequest,
        tools: ride ? rideTools : [],
        chatMode,
        thinkingLevel: "none",
        maxReasoningChars: SUMMARY_REASONING_CHARS,
        signal: summaryController.signal,
      });

      interrupted = signal?.aborted === true;
      if (interrupted) {
        failure = "compaction interrupted";
        summary = "";
      } else {
        summary = (result.content || result.reasoning).trim();
      }
      debugCall(config, "compaction", "summary", {
        olderMessages: older.length,
        summaryLength: summary.length,
        interrupted,
      });
    } catch (error) {
      interrupted = signal?.aborted === true;
      failure = interrupted
        ? "compaction interrupted"
        : ((error as Error)?.message || String(error));
      debugCall(config, "compaction", "summary_error", {
        olderMessages: older.length,
        message: failure,
        interrupted,
      });
    } finally {
      if (signal) signal.removeEventListener("abort", onExternalAbort);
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
      ...(keptUser ? [keptUser] : []),
      ...tail,
    ],
    summary,
    failure: "",
    dropped: older.length,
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

export async function compactNow(st: AppState): Promise<void> {
  const { info, chatNote } = await import("../main");
  const sessions = await import("../sessions");
  const { drawNow } = await import("../render");
  const { allToolDefinitions } = await import("../menu");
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
  sessions.logAction("compact_manual_start", { before });
  debugCall(config, "compaction", "manual_start", { before });
  info("Compacting conversation...");

  try {
    // The copy `/compact restore` rolls back to, taken before anything is cut.
    sessions.saveCompactSnapshot(st);
    const surface = surfaceFor(st.cucodeMode);
    // Manual compaction is abortable too: Esc during a stuck summarizer call
    // cancels the request and lands in the no-summary fallback cut.
    const controller = new AbortController();
    st.abort = controller;
    const outcome = await compactMessages(
      st.messages,
      config,
      surface?.chatMode ?? false,
      st.persona ?? undefined,
      surface?.compaction?.(st, config),
      controller.signal,
      // The live tool set, so the notes request is the same conversation to the
      // engine instead of a new one (see compactMessages).
      { tools: allToolDefinitions(st.mode, st.cucodeMode) },
    );
    st.messages = outcome.messages;
    st.enginePrompt = undefined;
    st.compactFailedAt = outcome.failure ? Date.now() : 0;
    sessions.memoryReinjectAfterCompact(st);
    sessions.showCompactionSummary(st, outcome.summary);
    st.tokensUsed = estimateContextTokens(st.messages);
    sessions.logAction("compact_manual_end", {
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
    invokePluginHook("compaction", { state: st, outcome });
    chatNote(
      compactionReport(before, st.tokensUsed, outcome, "Compaction complete"),
      st,
    );
  } catch (error) {
    sessions.logAction("compact_manual_error", {
      message: (error as Error).message,
    });
    debugCall(config, "compaction", "manual_error", {
      message: (error as Error).message,
    });
    chatNote(`Compaction failed: ${(error as Error).message}`, st);
  } finally {
    st.compacting = false;
    st.abort = null;
    sessions.saveCurrentSession(st);
    drawNow();
  }
}

function parsePositiveInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function notify(text: string): void {
  void import("../main").then(({ info }) => info(text));
}

async function restoreCompactConversation(st: AppState): Promise<void> {
  const { info, chatNote } = await import("../main");
  if (st.streaming || st.compacting) {
    info("Cannot restore the conversation mid-turn; press Esc first.");
    return;
  }
  const { restoreCompactSnapshot, saveCurrentSession } = await import("../sessions");
  if (restoreCompactSnapshot(st)) {
    chatNote("Conversation restored from the pre-compaction snapshot.", st);
    const { drawNow } = await import("../render");
    drawNow();
    // chatNote added a transcript entry after restoreCompactSnapshot's save;
    // persist it too so the restore report survives a reload/record read.
    saveCurrentSession(st);
  } else {
    info(
      "No pre-compaction snapshot for this session: no compaction has " +
        "cut it yet.",
    );
  }
}

function handleCompactCommand(rest: string, st: AppState): boolean {
  if (rest.trim() === "restore") {
    void restoreCompactConversation(st);
    return true;
  }
  void compactNow(st);
  return true;
}

function handleCompactCfgCommand(rest: string): boolean {
  const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
  const arg = rest.slice(sub.length).trim();

  if (!sub || sub === "show") {
    const pin = config.compactTriggerTokens > 0;
    const triggerLine = pin
      ? `compaction trigger:  ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens ` +
        `(absolute pin; the ${config.compactTriggerPercent}% window rule is shadowed)`
      : `compaction trigger:  ${config.compactTriggerPercent}% of the window ` +
        `(fires at ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens)`;
    notify(
      [
        triggerLine,
        `keep tokens:        ${config.compactKeepTokens}`,
        `summary box:        ${config.compactShowSummary ? "on" : "off"}`,
        `instructions:      ${config.compactInstructions}`,
      ].join("\n"),
    );
    return true;
  }

  if (sub === "trigger") {
    if (!arg) {
      const pinNote =
        config.compactTriggerTokens > 0
          ? ` (shadowed by an absolute pin of ${config.compactTriggerTokens.toLocaleString("en-US")} tokens)`
          : "";
      notify(`Current compaction trigger: ${config.compactTriggerPercent}%${pinNote}`);
    } else {
      const n = parsePositiveInt(arg);
      if (n === null || n > 100) {
        notify("Compaction trigger must be an integer from 1 to 100.");
      } else {
        config.compactTriggerPercent = n;
        saveConfig(config);
        notify(`Compaction trigger set to ${n}%.`);
      }
    }
    return true;
  }

  if (sub === "keep") {
    if (!arg) {
      notify(`Current keep tokens: ${config.compactKeepTokens}`);
    } else {
      const n = parsePositiveInt(arg);
      if (n === null) {
        notify("Keep tokens must be a positive integer.");
      } else {
        config.compactKeepTokens = n;
        saveConfig(config);
        notify(`Keep tokens set to ${n}.`);
      }
    }
    return true;
  }

  if (sub === "instr" || sub === "instructions") {
    if (!arg) {
      notify(`Current compaction instructions: ${config.compactInstructions}`);
    } else {
      config.compactInstructions = arg;
      saveConfig(config);
      notify("Compaction instructions updated.");
    }
    return true;
  }

  if (sub === "summary") {
    if (!arg) {
      notify(`Compaction summary display: ${config.compactShowSummary ? "on" : "off"}`);
    } else if (arg !== "on" && arg !== "off") {
      notify("Usage: /compactcfg summary on|off");
    } else {
      config.compactShowSummary = arg === "on";
      saveConfig(config);
      notify(`Compaction summary display ${arg}.`);
    }
    return true;
  }

  notify(
    "Usage: /compactcfg [show | trigger <percent> | keep <tokens> | instr <text> | summary on|off]",
  );
  return true;
}

const compactionContribution: PluginCompaction = {
  triggerTokens: compactionTriggerTokens,
  contextTokensGuard,
  compactMessages,
  report: compactionReport,
};

const compactionFields: MenuField[] = [
  {
    key: "compactTriggerPercent",
    label: "Compact trigger",
    value: String(config.compactTriggerPercent),
    numeric: { min: 1, max: 100 },
    hint:
      "When compaction summarizes older turns away: it fires at exactly this " +
      "percent of the context window, at any window size (1-100). Only a reply " +
      "reserve too tight for the percent moves the edge.",
  },
  {
    key: "compactKeepTokens",
    label: "Compact keep",
    value: String(config.compactKeepTokens),
    numeric: { min: 256, max: 1_000_000, step: 256 },
    hint: "How many tokens of the newest conversation are kept verbatim when a compaction runs. Everything older becomes the summary.",
  },
  {
    key: "compactInstructions",
    label: "Compact instr",
    value: config.compactInstructions,
    hint: "Guidance for the summarizer: what the compacted recap must preserve (task direction, decisions, paths, commands, facts). Space or a click opens a full edit window with the whole text selected, ready to copy/paste; Enter there applies it back to this row, Enter in the menu saves.",
  },
  {
    key: "compactShowSummary",
    label: "Show summary",
    value: config.compactShowSummary ? "on" : "off",
    cycle: ["on", "off"],
    hint: "on: after a compaction the generated summary itself lands in the chat as a collapsible box, so you can audit what the model now remembers. The model receives the summary either way; off shows only the token-count notice.",
  },
];

export function activate(ctx: PluginContext): void {
  ctx.registerConfigSchemas([
    { key: "compactTriggerPercent", kind: "number", default: 80, min: 1, max: 100, integer: true, env: "CUCODE_COMPACT_TRIGGER_PERCENT" },
    { key: "compactKeepTokens", kind: "number", default: 8_192, min: 0, integer: true, env: "CUCODE_COMPACT_KEEP_TOKENS" },
    { key: "compactInstructions", kind: "string", default: "Keep the current task direction, decisions, file paths, commands, and important facts. Drop redundant chatter and repeated tool output.", env: "CUCODE_COMPACT_INSTRUCTIONS" },
    { key: "compactShowSummary", kind: "boolean", default: true, env: "CUCODE_COMPACT_SHOW_SUMMARY" },
  ]);
  ctx.registerCompaction(compactionContribution);
  ctx.registerCommand({
    name: "compact",
    description: "compact the conversation now; /compact restore puts back the last cut",
    surfaces: ["code"],
    handler: handleCompactCommand,
  });
  ctx.registerCommand({
    name: "compactcfg",
    description:
      "show or set compaction settings: show | trigger <percent> | keep <tokens> | instr <text> | summary on|off",
    surfaces: ["code"],
    handler: handleCompactCfgCommand,
  });
  for (const field of compactionFields) {
    ctx.registerConfigField({ group: "Compaction", field });
  }
}
