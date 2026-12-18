// Context compaction: message-window surgery (keep-start selection,
// oldest-first drop until the budget fits, chatml rough sizing) and the
// summarizer call behind /compact. Carved from main.ts in phase 12a of
// the main-split refactor, verbatim; no seams (state properties only).

import { ChatMessage, estimateContextTokens, streamChat } from "./api";
import { Config, compactTriggerTokensFor, config } from "./config";
import { debugCall } from "./debug";
import { formatConversationForSummary } from "./pickers";
import { drawNow } from "./render";
import { logAction, memoryReinjectAfterCompact, saveCurrentSession, showCompactionSummary, state } from "./sessions";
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

export async function compactMessages(
  messages: ChatMessage[],
  config: Config,
): Promise<{ messages: ChatMessage[]; summary: string }> {
  if (messages.length <= 1) return { messages, summary: "" };

  const keepTokens = Math.max(1, config.compactKeepTokens);
  const start = selectKeepStart(messages, keepTokens);

  if (start <= 1) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return { messages, summary: "" };
  }

  const older = messages.slice(1, start);
  if (older.length === 0) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return { messages, summary: "" };
  }

  let summary = "";

  try {
    const transcript = formatConversationForSummary(older);
    debugCall(config, "compaction", "summary_request", {
      olderMessages: older.length,
      keepTokens,
      transcriptLength: transcript.length,
    });
    const result = await streamChat({
      config,
      messages: [
        {
          role: "system",
          content:
            "You are compacting a coding-assistant conversation into the " +
            "handoff notes for the next session of the same work. These " +
            "notes replace the transcript: anything you omit is lost to " +
            "the agent that continues.",
        },
        {
          role: "user",
          content:
            `${config.compactInstructions}\n\n` +
            "Write the handoff notes. Density beats brevity: every detail " +
            "that could change the next action stays, and file paths, " +
            "identifiers, commands, commit hashes, version numbers, and " +
            "error messages are kept verbatim. Cover, in this order, " +
            "skipping sections that are empty:\n" +
            "1. Task - what was asked, and how the ask evolved.\n" +
            "2. Decisions - what was chosen and why, including what was " +
            "rejected.\n" +
            "3. Changes - files touched and what changed in each; commits " +
            "made, with hashes.\n" +
            "4. State - what works or fails right now; test and build " +
            "results; exact error text.\n" +
            "5. Pending - what was in flight when this cut, and the next " +
            "concrete step.\n" +
            "6. Traps - environment facts, flaky behavior, and dead ends " +
            "worth not repeating.\n" +
            "Turns may quote the assistant's working notes in [reasoning] " +
            "blocks: mine them for decisions, state, and traps instead of " +
            "dropping them. No filler prose, no hedging.\n\n" +
            `Conversation to compact:\n\n${transcript}`,
        },
      ],
      tools: [],
    });

    summary = (result.content || result.reasoning).trim();
    debugCall(config, "compaction", "summary", {
      olderMessages: older.length,
      summaryLength: summary.length,
    });
  } catch {
    summary = "";
  }

  if (!summary) {
    const triggerTokens = Math.max(1, compactionTriggerTokens(config));
    debugCall(config, "compaction", "fallback", { olderMessages: older.length });
    return { messages: dropOldestMessages(messages, triggerTokens), summary: "" };
  }

  const originalSystem = messages[0];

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
    const compacted = await compactMessages(st.messages, config);
    st.messages = compacted.messages;
    st.enginePrompt = undefined;
    memoryReinjectAfterCompact(st);
    showCompactionSummary(st, compacted.summary);
    st.tokensUsed = estimateContextTokens(st.messages);
    logAction("compact_manual_end", {
      before,
      after: st.tokensUsed,
    });
    debugCall(config, "compaction", "manual_end", {
      before,
      after: st.tokensUsed,
    });
    chatNote(
      `Compaction complete: ${before.toLocaleString("en-US")} -> ` +
        `${st.tokensUsed.toLocaleString("en-US")} tokens.`,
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
