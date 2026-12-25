import { readFileSync, watchFile } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { loadConfig, saveConfig, compactTriggerTokensFor } from "./config";
import {
  appendSessionEntry,
  clearSessionEntries,
  createSession,
  readAllSessions,
  readSessionEntries,
  saveSession,
  seedSessionEntries,
  type SessionRecord,
} from "./session";
import { streamChat, estimateContextTokens, parseContextOverflow, fitMessagesToWindow } from "./api";
import { enabledToolDefinitions, runTool } from "./tools";
import { AgentMode, ensureModeNoteMessages, modeIndicator, normalizeMode } from "./mode";
import { transcriptToHtml } from "./html";
import { undoHistory } from "./undo";
import type { Config } from "./config";
import type { ChatMessage, ToolCall } from "./api";
import type { Entry } from "./ui";

/**
 * cucode-web: the same agent, the same sessions, the same palette, over
 * HTTP. The transcript is rendered server-side with the shared TUI
 * renderer through the ANSI-to-CSS bridge, so a chat looks like the
 * terminal version line for line. Config changes made here land in the
 * very same ~/.cucode/config.json the TUI reads, and the TUI's file
 * watcher (and this server's own) propagates edits in both directions.
 */

const DEFAULT_PORT = 13370;

interface WebTurn {
  controller: AbortController;
  steps: number;
  /**
   * The summarizer failed during this turn. While set, the step loop stops
   * asking it again: without this, every step of an over-budget turn paid for
   * another doomed summary call and another cut.
   */
  compactFailed: boolean;
}

const sessions = new Map<string, SessionRecord>();
let activeId = "";
let config: Config = loadConfig();
let turn: WebTurn | null = null;
const clients = new Map<ReadableStreamDefaultController<string>, string>();

const port = (): number => {
  const arg = process.argv[2];
  const env = process.env.CUCODE_WEB_PORT;
  const n = Number(arg ?? env ?? DEFAULT_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PORT;
};

function send(
  controller: ReadableStreamDefaultController<string>,
  event: string,
  data: unknown,
): void {
  controller.enqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event: string, data: unknown): void {
  for (const controller of clients.keys()) send(controller, event, data);
}

function active(): SessionRecord {
  const found = sessions.get(activeId);
  if (found) return found;
  const fresh = startSessionInternal();
  return fresh;
}

function startSessionInternal(): SessionRecord {
  const meta = createSession(`web ${new Date().toISOString()}`);
  const record: SessionRecord = {
    ...meta,
    model: config.model,
    providerUrl: config.providerUrl,
    tokensUsed: 0,
    messages: config.systemPrompt
      ? [{ role: "system", content: config.systemPrompt }]
      : [],
    entries: [],
    history: [],
    queue: [],
    mode: "build",
  };
  sessions.set(record.id, record);
  activeId = record.id;
  return record;
}

function loadSessionInto(id: string): SessionRecord | null {
  const cached = sessions.get(id);
  if (cached) {
    activeId = id;
    return cached;
  }
  const found = readAllSessions().find((s) => s.id === id);
  if (!found) return null;
  sessions.set(id, found);
  activeId = id;
  return found;
}

function persist(st: SessionRecord): void {
  st.updatedAt = new Date().toISOString();
  st.model = config.model;
  st.providerUrl = config.providerUrl;
  st.tokensUsed = contextTokensNow(st);
  saveSession(st);
}

/**
 * Exact prompt-token report per session, paired with the message count of
 * the request that was measured. The character estimate under-counts dense
 * code and misses tool-schema/chat-template overhead, so the compaction
 * gate and the ctx readout trust the engine number and only estimate the
 * messages appended after it.
 */
const enginePrompt = new Map<string, { tokens: number; messages: number }>();

function contextTokensNow(st: SessionRecord): number {
  const est = estimateContextTokens(st.messages);
  const seen = enginePrompt.get(st.id);
  if (!seen || st.messages.length < seen.messages) return est;
  return Math.max(est, seen.tokens + estimateContextTokens(st.messages.slice(seen.messages)));
}

function addEntry(st: SessionRecord, entry: Entry): void {
  entry.t = entry.t ?? Date.now();
  st.entries.push(entry);
  appendSessionEntry(st.id, entry);
  broadcastTranscript();
}

function transcriptHtml(): string {
  return transcriptToHtml(active().entries, config);
}

function broadcastTranscript(): void {
  broadcast("transcript", { id: activeId, html: transcriptHtml() });
  sendMeta();
}

function sendMeta(): void {
  const st = active();
  const max = config.maxContext;
  broadcast("meta", {
    busy: turn !== null,
    session: { id: st.id, name: st.name },
    model: config.model,
    ctx: { used: contextTokensNow(st), max },
    sessions: readAllSessions()
      .map((s) => ({
        id: s.id,
        name: s.name,
        updatedAt: s.updatedAt,
        turns: s.messages.filter((m) => m.role === "user").length,
      })),
  });
}

const COMPACT_INSTRUCTION =
  "Summarize the conversation above into at most 900 words of terse notes. " +
  "Preserve: the task and its direction, every decision taken, file paths touched, " +
  "commands and their outcomes, unresolved questions and the immediate next step. " +
  "Reply with the summary text only, no preamble.";

/**
 * The transcript the summarizer is sent, capped: the request that asks for
 * notes has to fit the very window the conversation is being compacted for,
 * or every large-session compaction ends in the failure path below. Oldest
 * turns go first, and the model is told where the history was cut.
 */
function summarizableHistory(
  history: ChatMessage[],
  budgetChars: number,
): { messages: ChatMessage[]; elided: number } {
  let from = 0;
  let chars = history.reduce((n, m) => n + String(m.content ?? "").length, 0);
  while (chars > budgetChars && from < history.length - 1) {
    chars -= String(history[from].content ?? "").length;
    from += 1;
  }
  const kept = history.slice(from);
  if (!from) return { messages: kept, elided: 0 };
  return {
    messages: [
      {
        role: "system",
        content:
          `[${from} older turns elided: the transcript exceeded the summarizer ` +
          "budget, so the notes start where the history was cut]",
      } as ChatMessage,
      ...kept,
    ],
    elided: from,
  };
}

/** One-line, length-clipped form of a provider error: an HTTP body would
 *  otherwise bury the chat entry this text lands in. */
function briefWebReason(reason: string): string {
  const oneLine = reason.replace(/\s+/g, " ").trim();
  return oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine;
}

async function compactContext(st: SessionRecord): Promise<void> {
  const before = contextTokensNow(st);
  const head = st.messages[0]?.role === "system" ? [st.messages[0]] : [];
  const history = st.messages.slice(head.length);
  const trigger = Math.max(1, compactTriggerTokensFor(config));

  // The summarization request carries the history, so it can hit the
  // provider's context ceiling too. On any failure fall back to dropping
  // older turns raw: the session must recover rather than stay bricked - but
  // the drop gets announced inside the conversation, because a cut the model
  // cannot see is how a session resumes mid-thought with no clue its past is
  // gone, and then writes that empty state back as the saved session.
  let summary = "";
  let failure = "";
  try {
    const transcript = summarizableHistory(
      history,
      Math.max(4_000, Math.min(trigger * 4, 200_000)),
    );
    const res = await streamChat({
      config,
      messages: [...transcript.messages, { role: "user", content: COMPACT_INSTRUCTION }],
      tools: [],
      signal: turn?.controller.signal,
    });
    summary = (res.content || res.reasoning).trim();
  } catch (error) {
    summary = "";
    failure = (error as Error)?.message || String(error);
  }

  // Keep the tail from a user-message boundary so no assistant tool_calls
  // are orphaned from their tool results at the seam.
  let keepFrom = Math.max(0, history.length - 6);
  while (keepFrom > 0 && history[keepFrom].role !== "user") keepFrom -= 1;

  const marker: ChatMessage[] = summary
    ? ([{ role: "system", content: `[compacting older context]\n${summary}` }] as ChatMessage[])
    : keepFrom > 0
      ? ([{
          role: "system",
          content:
            `[compaction: ${keepFrom} earlier turns were cut from this ` +
            `conversation without notes (summarizer unavailable: ` +
            `${briefWebReason(failure)}). The transcript still holds them; ` +
            "the model no longer sees them. Do not assume the surviving turns " +
            "are the start of the work.",
        }] as ChatMessage[])
      : [];

  st.messages = [...head, ...marker, ...history.slice(keepFrom)];
  enginePrompt.delete(st.id);
  st.tokensUsed = contextTokensNow(st);
  if (turn && failure) turn.compactFailed = true;
  addEntry(st, {
    kind: "info",
    text:
      `Context compaction: ${before.toLocaleString("en-US")} request tokens -> ` +
      `~${st.tokensUsed.toLocaleString("en-US")} estimated tokens kept.` +
      (failure ? ` Summary request failed: ${briefWebReason(failure)}.` : ""),
  });
}

async function executeTurn(prompt: string): Promise<void> {
  const st = active();
  addEntry(st, { kind: "user", text: prompt });
  st.messages.push({ role: "user", content: prompt });
  st.history.push(prompt);
  persist(st);

  const controller = new AbortController();
  turn = { controller, steps: 0, compactFailed: false };
  // Same guardrails the TUI loop enforces: the provider here is prone to
  // echoing phantom tool calls after a finished answer, and without these
  // a single reply can burn the whole step budget re-running itself.
  const repeatCounts = new Map<string, number>();
  let toolCallCount = 0;
  let stopReason = "";
  const limit =
    config.maxSteps === -1 || config.maxSteps === 0 ? Infinity : config.maxSteps;
  sendMeta();
  try {
    while (turn.steps < limit) {
      turn.steps += 1;
      if (contextTokensNow(st) > compactTriggerTokensFor(config) && !turn.compactFailed) {
        await compactContext(st);
      }
      const requestLength = st.messages.length;
      const requestEstimate = estimateContextTokens(st.messages);
      // A context-overflow rejection is recoverable: drop the oldest whole
      // turns to fit the window the provider reported, and re-issue.
      let res: Awaited<ReturnType<typeof streamChat>>;
      for (let fit = 0; ; fit += 1) {
        try {
          res = await streamChat({
            config,
            messages: st.messages,
            tools: st.cucodeMode === "chat" ? [] : enabledToolDefinitions(config, normalizeMode(st.mode)),
            signal: controller.signal,
            onReasoning: (chunk) => {
              if (config.showReasoning) broadcast("delta", { kind: "reasoning", text: chunk });
            },
            onContent: (chunk) => broadcast("delta", { kind: "content", text: chunk }),
          });
          break;
        } catch (error) {
          const overflow = parseContextOverflow((error as Error).message);
          if (!overflow || fit >= 2 || controller.signal.aborted) throw error;
          st.messages = fitMessagesToWindow(st.messages, overflow, requestEstimate, config.maxContext);
          enginePrompt.delete(st.id);
          addEntry(st, {
            kind: "info",
            text: "Context overflow: dropped the oldest turns to fit the provider window; retrying the request.",
          });
        }
      }
      if (res.loopAborted) {
        addEntry(st, {
          kind: "info",
          text:
            (res.attempt ?? 1) > 1
              ? "Generation guard fired again after one retry; keeping the partial answer."
              : "Generation guard fired (" + res.loopAborted + "); generation stopped."
        });
      }
      if (res.usage?.prompt_tokens) {
        enginePrompt.set(st.id, { tokens: res.usage.prompt_tokens, messages: requestLength });
      }
      if (config.showReasoning && res.reasoning.trim()) {
        addEntry(st, { kind: "reasoning", text: res.reasoning });
      }
      if (res.content.trim()) addEntry(st, { kind: "assistant", text: res.content });
      const callList: ToolCall[] = res.toolCalls;
      st.messages.push({
        role: "assistant",
        content: res.content,
        tool_calls: callList.length ? callList : undefined,
      } as ChatMessage);
      if (!callList.length) break;
      for (const call of callList) {
        if (stopReason) break;
        if (config.maxToolCalls > 0 && toolCallCount >= config.maxToolCalls) {
          stopReason = "Stopped after " + config.maxToolCalls + " tool calls.";
          addEntry(st, { kind: "info", text: stopReason });
          break;
        }
        const signature = call.function.name + String.fromCharCode(0) + (call.function.arguments || "{}");
        const repeats = repeatCounts.get(signature) ?? 0;
        if (repeats >= config.maxRepeatedCalls) {
          const notice =
            "Repeated tool call " + call.function.name + " already ran " + repeats +
            " times. Do not repeat it; continue the task with a different approach or final answer.";
          addEntry(st, { kind: "info", text: notice });
          st.messages.push({
            role: "tool",
            content: notice,
            tool_call_id: call.id,
            name: call.function.name,
          } as ChatMessage);
          continue;
        }
        repeatCounts.set(signature, repeats + 1);
        toolCallCount += 1;
        broadcast("delta", {
          kind: "tool",
          text: `${call.function.name} ${call.function.arguments}`,
        });
        let output: string;
        try {
          output = await runTool(
            call.function.name,
            call.function.arguments,
            config,
            process.cwd(),
            undefined,
            // No approver in this surface: a write outside the workspace is
            // refused with the reason, and the user flips /outside allow in the
            // TUI (or the settings file) when they want it to go ahead.
            { grants: [] },
            normalizeMode(st.mode),
            undefined,
            st.cucodeMode === "chat" ? "chat" : "code",
          );
        } catch (error) {
          output = `tool error: ${(error as Error).message}`;
        }
        addEntry(st, { kind: "tool", text: `$ ${call.function.name}\n${output}` });
        st.messages.push({
          role: "tool",
          content: output,
          tool_call_id: call.id,
          name: call.function.name,
        } as ChatMessage);
      if (stopReason) break;
      }
    }
  } catch (error) {
    const aborted =
      (error as Error).name === "AbortError" ||
      error instanceof DOMException && error.name === "AbortError";
    addEntry(st, {
      kind: "info",
      text: aborted
        ? "Turn aborted."
        : `Turn failed: ${(error as Error).message}`,
    });
  } finally {
    // Whatever happened (answer, abort, provider error), the lock goes
    // away with the turn; nothing may keep the UI busy after this point.
    turn = null;
    sendMeta();
    persist(st);
    broadcastTranscript();
  }
}

function performUndo(n: number): string {
  const st = active();
  const history = undoHistory(st.entries, st.messages);
  if (history.length === 0) return "Nothing to undo: no prompt turns.";
  if (n > history.length) return `Only ${history.length} turn(s) to undo.`;
  const target = history[history.length - n];
  const dropped = st.entries.length - target.entryIndex;
  st.entries = st.entries.slice(0, target.entryIndex);
  st.messages = st.messages.slice(0, target.messageIndex);
  seedSessionEntries(st.id, readSessionEntries(st.id).slice(0, -dropped));
  persist(st);
  broadcast("undone", { text: target.prompt });
  broadcastTranscript();
  return `Undid ${n} turn${n === 1 ? "" : "s"}.`;
}

async function handleCommand(raw: string): Promise<void> {
  const st = active();
  const text = raw.trim();
  const space = text.search(/\s/);
  const name = (space < 0 ? text : text.slice(0, space)).slice(1).toLowerCase();
  const rest = space < 0 ? "" : text.slice(space + 1).trim();
  let output = "";
  if (name === "clear") {
    const fresh = active();
    st.messages = config.systemPrompt
      ? [{ role: "system", content: config.systemPrompt }]
      : [];
    fresh.entries = [];
    clearSessionEntries(fresh.id);
    persist(fresh);
    output = "Conversation cleared.";
  } else if (name === "undo") {
    output = performUndo(rest ? Number(rest) || 1 : 1);
  } else if (name === "new") {
    startSessionInternal();
    persist(active());
    output = "New session started.";
  } else if (name === "sessions") {
    output =
      readAllSessions()
        .map((s) => `${s.id.slice(0, 8)}  ${s.updatedAt}  ${s.name}`)
        .join("\n") || "No saved sessions.";
  } else if (name === "resume") {
    const found = loadSessionInto(rest);
    output = found ? `Resumed ${found.name}.` : `No session matches ${rest}.`;
  } else if (name === "compact") {
    addEntry(st, { kind: "info", text: "Manual compaction..." });
    await compactContext(st);
  } else if (name === "help") {
    output =
      "web commands: /clear /undo [n] /new /sessions /resume <id> /compact /abort /help";
  } else {
    output = `Unknown command: ${raw}`;
  }
  if (output) addEntry(st, { kind: "info", text: output });
  broadcastTranscript();
}

function startConfigWatch(): void {
  // Two-way sync: the TUI writes the same config.json; re-read it when it
  // changes on disk so the web surface follows, and let the TUI's own
  // watcher catch writes made here.
  watchFile(
    join(process.env.CUCODE_HOME || homedir(), ".cucode", "config.json"),
    { interval: 1500 },
    () => {
      try {
        config = loadConfig();
        sendMeta();
      } catch {
        // A half-written save: the next tick sees the settled file.
      }
    },
  );
}

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

const SECRETISH = /^(apiKey)$/;

function publicConfig(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    out[key] =
      SECRETISH.test(key) && typeof value === "string" && value
        ? "\u2022 (stored, unchanged if left as-is)"
        : value;
  }
  return out;
}

async function applyConfigPatch(body: Record<string, unknown>): Promise<Response> {
  const fresh = loadConfig();
  for (const [key, value] of Object.entries(body)) {
    if (!(key in fresh)) continue;
    if (SECRETISH.test(key)) {
      if (typeof value === "string" && value && !value.startsWith("\u2022")) {
        (fresh as unknown as Record<string, unknown>)[key] = value;
      }
      continue;
    }
    const previous = (fresh as unknown as Record<string, unknown>)[key];
    if (typeof previous === typeof value) {
      (fresh as unknown as Record<string, unknown>)[key] = value;
    }
  }
  saveConfig(fresh);
  config = loadConfig();
  sendMeta();
  return json(publicConfig());
}

function eventStream(): Response {
  let cleanup = (): void => {};
  const stream = new ReadableStream<string>({
    start(controller) {
      clients.set(controller, "");
      send(controller, "hello", { port: port() });
      send(controller, "transcript", { id: activeId, html: transcriptHtml() });
      cleanup = (): void => {
        clients.delete(controller);
      };
      const metaWait = (): void => sendMeta();
      metaWait();
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (req.method === "GET") {
    if (path === "/") return new Response(pageHtml(), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    if (path === "/events") return eventStream();
    if (path === "/api/config") return json(publicConfig());
    if (path === "/api/transcript") {
      return json({ id: activeId, html: transcriptHtml() });
    }
    if (path === "/api/sessions") {
      return json(
        readAllSessions().map((s) => ({
          id: s.id,
          name: s.name,
          updatedAt: s.updatedAt,
          model: s.model,
        })),
      );
    }
    return json({ error: "not found" }, 404);
  }
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (path === "/api/abort") {
    turn?.controller.abort();
    return json({ ok: true });
  }
  if (path === "/api/config") {
    return applyConfigPatch(await req.json() as Record<string, unknown>);
  }
  if (path === "/api/session/new") {
    startSessionInternal();
    persist(active());
    broadcastTranscript();
    return json({ id: activeId });
  }
  if (path === "/api/session/resume") {
    const body = await req.json() as { id?: string };
    const found = body.id ? loadSessionInto(body.id) : null;
    broadcastTranscript();
    return found ? json({ id: found.id }) : json({ error: "no session" }, 404);
  }
  if (path === "/api/prompt") {
    if (turn) return json({ error: "a turn is already running" }, 409);
    const body = await req.json() as { text?: string };
    const text = (body.text ?? "").trim();
    if (!text) return json({ error: "empty" }, 400);
    if (text.startsWith("/")) {
      void handleCommand(text);
      return json({ ok: true, command: true });
    }
    void executeTurn(text).catch((error: Error) => {
      addEntry(active(), { kind: "error", text: `web loop: ${error.message}` });
      turn = null;
      broadcastTranscript();
    });
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}


/** The web shell is a static sibling asset, served once and cached. */
let pageCache: string | null = null;
function pageHtml(): string {
  if (pageCache === null) {
    pageCache = readFileSync(join(import.meta.dir, "webpage.html"), "utf8");
  }
  return pageCache;
}

/** Hand the URL to the OS default browser (no dependency on any shell). */
export function openBrowser(url: string): void {
  const cmd =
    process.platform === "win32"
      ? ["cmd", "/c", "start", "", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
  } catch {
    console.log(`open ${url} in your browser`);
  }
}

export interface WebOptions {
  port?: number;
  open?: boolean;
}

export function startWebServer(options: WebOptions = {}): ReturnType<typeof Bun.serve> {
  if (!activeId) startSessionInternal();
  startConfigWatch();
  const server = Bun.serve({ port: options.port ?? port(), fetch: route });
  const url = `http://localhost:${server.port}`;
  console.log(`cucode web: ${url}`);
  if (options.open !== false) openBrowser(url);
  return server;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const portArg = args.find((a) => /^\d+$/.test(a));
  startWebServer({
    port: portArg ? Number(portArg) : undefined,
    open: !args.includes("--no-open"),
  });
}
