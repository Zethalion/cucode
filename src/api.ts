import { DSMLStreamFilter, extractDSMLToolCalls, stripDSML, stripToolCallBlocks, type DSMLDialect, type DSMLParseResult, type DSMLResult } from "./dsml";
import { MistralStreamFilter, extractMistralToolCalls, type MistralToolCall } from "./mistral";
import { dsmlDialectFor, dsmlWireEnabled, reasoningFieldFor, toolParserFor } from "./modelProfiles";
import { debugCall } from "./debug";
import type { Config } from "./config";

/**
 * Build the provider thinking kwargs from the configured level:
 * - auto: omit them, letting the provider template default apply
 * - none: disable thinking via enable_thinking (verified on the local server)
 * - named level: enable thinking and forward reasoning_effort
 * - numeric 1-100: enable thinking and forward the numeric budget
 */
function thinkingTemplateKwargs(level: string): Record<string, unknown> | undefined {
  const levelName = (level || "").trim().toLowerCase();
  if (!levelName || levelName === "auto") return undefined;
  if (levelName === "none") return { enable_thinking: false };
  if (/^\d+$/.test(levelName)) {
    const budget = Number(levelName);
    if (budget >= 1 && budget <= 100) {
      return { enable_thinking: true, reasoning_effort: budget };
    }
    return undefined;
  }
  return { enable_thinking: true, reasoning_effort: levelName };
}

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  /** Prefix-cache share of the prompt, 0..1 (DeepSeek-style report). */
  prompt_cache_hit_ratio?: number;
  /** Prompt tokens served from cache (DeepSeek-style absolute count). */
  prompt_cache_tokens?: number;
  /** OpenAI-style detail block; some servers report the count only here. */
  prompt_tokens_details?: { cached_tokens?: number };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** UI-only creation time for system messages; omitted from provider payloads. */
  timestamp?: number;
  /**
   * The assistant turn's reasoning channel, kept verbatim as the engine
   * generated it. A local engine parks a KV checkpoint at the end of its own
   * reply and reuses it only when the replayed turn tokenizes the same way. A
   * thinking engine generated its reasoning as part of that reply, so dropping
   * it — or re-tagging and trimming it as prose inside `content` — makes the
   * checkpoint unmatchable and forces the engine to re-read the whole previous
   * reply on the next request. Replayed as `reasoning_content` while
   * config.reasoningInContext is on.
   */
  reasoning_content?: string;
  /**
   * Vision input: image data URLs (image/jpeg etc.). When present, the
   * request sends this message's content as an OpenAI content-part array
   * (text + image_url parts) so a multimodal model's vision tower can see
   * the picture. Text-only consumers keep using `content` unchanged.
   */
  images?: string[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

/** Rough prompt-token cost of one attached image (vision patch tokens). */
export const IMAGE_TOKEN_COST = 1024;

function isValidJsonObject(text: string): boolean {
  if (!text || !text.trim()) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const CHANNEL_MARKER_TOKEN = /\[\s*\/?\s*(?:reasoning|analysis)\b[^\]]*\]|<\s*\/?\s*(?:s|think)\b(?:\s*[^>]*>)?/gi;
const CHANNEL_MARKER_WORD = /(?:^|\s)(?:reasoning|analysis)\]?/gi;

function stripChannelMarkersFromText(text: string): string {
  return text.replace(CHANNEL_MARKER_TOKEN, "").replace(CHANNEL_MARKER_WORD, " ").trim();
}

/**
 * A generation that ends mid-arguments leaves a native tool call whose
 * `arguments` is truncated, invalid JSON (observed with local engines that
 * stop inside a string). The local executor already reports such a call as
 * a tool error, but replaying it to the provider verbatim poisons the whole
 * session: strict providers parse each tool call's `arguments` when
 * rendering the chat template and reject the request with HTTP 400
 * "Unterminated string", and the broken call stays in the history, so every
 * later turn fails too. On the wire, wrap an invalid draft in a valid JSON
 * object that preserves it, so the model still sees what it generated.
 */
export function sanitizeWireToolCalls(calls: ToolCall[]): ToolCall[] {
  const out: ToolCall[] = [];
  for (const call of calls) {
    const name = stripChannelMarkersFromText(stripDSML(call.function.name, "1214").text).trim();
    if (!name) continue;
    const raw = call.function.arguments;
    const args = isValidJsonObject(raw) ? raw : JSON.stringify({ incomplete_arguments: raw });
    out.push({ ...call, function: { name, arguments: args } });
  }
  return out;
}

/** Create a system message with UI-only timing metadata. */
export function systemMessage(content: string, timestamp: number = Date.now()): ChatMessage {
  return { role: "system", content, timestamp };
}

/** Wire form of a message: images become image_url content parts. */
export function toWireMessage(message: ChatMessage): unknown {
  const { images, timestamp: _timestamp, ...rest } = message;
  if (rest.tool_calls?.length) rest.tool_calls = sanitizeWireToolCalls(rest.tool_calls);
  if (!images?.length) return rest;
  return {
    ...rest,
    content: [
      { type: "text", text: message.content },
      ...images.map((url) => ({ type: "image_url", image_url: { url } })),
    ],
  };
}

/**
 * Payload rejection hardening: providers reject replayed histories for
 * shape reasons that vary per engine (truncated tool-call arguments that
 * break the chat template's JSON parse, strict schemas refusing extra
 * fields like reasoning_content, tool-definition validation, image content
 * parts). Retrying the identical body fails identically, so on such a
 * rejection streamChat walks an escalating replay-degrade ladder, each
 * step dropping the cheapest capability the endpoint may object to:
 *   level 1: omit the replayed thinking channel (reasoning_content) - it
 *            costs the engine's KV-checkpoint match, never a feature
 *   level 2: omit sampling and template kwargs (temperature, top_p, top_k,
 *            min_p, repeat_penalty, chat_template_kwargs)
 *   level 3: also omit tools / tool_choice
 *   level 4: also replay the transcript as plain {role, content} text
 *            (tool calls and results folded into text notes, images
 *            omitted) - the shape no template can trip over.
 * The thinking channel leads the ladder because it is the one message
 * field a strict schema is most likely to refuse (it postdates the OpenAI
 * message spec) and the only drop that costs speed rather than
 * capability: tools and sampling survive a provider that knows nothing
 * about reasoning.
 * The sticky map keeps a config on the level that finally worked, so a
 * chat that needs degraded replay pays the ladder once per run instead
 * of re-walking it on every turn.
 */
const MAX_REPLAY_DEGRADE = 4;
const stickyReplayDegrade = new WeakMap<Config, number>();
/** What each ladder level gives up, indexed by level (for transport notices). */
const DEGRADE_DROPS = [
  "",
  "the replayed thinking channel",
  "sampling and template kwargs",
  "tools",
];

/**
 * Thinking-channel wire dialect: providers spell the field differently in
 * both directions - llama.cpp and Strata serve and accept
 * `reasoning_content`, OpenRouter-style relays `reasoning`, a few others
 * `thinking`. Internally the channel is always ChatMessage.reasoning_content;
 * the wire name is a per-config dialect fact, pinned by the model profile
 * when it states one, otherwise learned from what the provider itself
 * served (stickyReasoningField), so replay answers each provider in its own
 * tongue instead of assuming one serve's vocabulary forever.
 */
const REASONING_FIELDS = ["reasoning_content", "reasoning", "thinking"] as const;
const stickyReasoningField = new WeakMap<Config, string>();

/** A fetch failure carrying the provider's structured rejection details. */
interface HttpRequestError extends Error {
  status?: number;
  body?: string;
}

/**
 * True when a 400/422 says the provider could not *process the payload* -
 * JSON/arguments parsing, chat-template execution, strict schema - rather
 * than a one-off condition (size limit, content policy). Only payload-form
 * problems are worth degrading the replay for.
 */
export function isPayloadRejection(error: unknown): boolean {
  const e = error as HttpRequestError;
  if (e?.status !== 400 && e?.status !== 422) return false;
  const text = `${e.body ?? ""} ${e.message ?? ""}`;
  return /unterminated|invalid json|json|parse|template|jinja|schema|validat|not permitted|expects|field required|unrecognized|unknown (?:field|input|key)|extra inputs?|unexpected|tool_calls/i.test(
    text,
  );
}

function wireText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as Array<Record<string, unknown>>)
      .map((part) =>
        part?.type === "text"
          ? String(part.text ?? "")
          : part?.type === "image_url"
            ? "[image omitted]"
            : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** Ladder level 4: rewrite wire messages as plain {role, content} pairs.
 * Tool-call structure becomes text notes, leaving nothing the endpoint's
 * template can choke on while parsing the replay. */
export function toPlainReplayWire(wires: unknown[]): unknown[] {
  return wires.map((wire) => {
    const m = wire as { role?: string; content?: unknown; tool_calls?: ToolCall[] };
    const text = wireText(m.content);
    if (m.role === "tool") return { role: "user", content: `[tool result] ${text}` };
    if (m.tool_calls?.length) {
      const notes = m.tool_calls
        .map((call) => `[called ${call.function.name}: ${call.function.arguments}]`)
        .join("\n");
      return { role: m.role ?? "assistant", content: [text, notes].filter(Boolean).join("\n") };
    }
    return { role: m.role ?? "user", content: text };
  });
}

/**
 * Provider parse errors point at an offset ("char 512"). Quote the exact
 * spot in the request body that broke: by the time the user sees the error
 * the failing request is gone, and this is the receipt for "what did the
 * provider actually choke on?".
 */
function requestExcerpt(body: string, errorText: string): string {
  const m = /char (\d+)/.exec(errorText) ?? /position (\d+)/.exec(errorText);
  if (!m) return "";
  const off = Number(m[1]);
  if (!Number.isFinite(off) || off < 0 || off > body.length) return "";
  const from = Math.max(0, off - 90);
  const to = Math.min(body.length, off + 90);
  const head = from > 0 ? "…" : "";
  const tail = to < body.length ? "…" : "";
  return ` | near offset ${off}: ${head}${body.slice(from, off)} ⟪HERE⟫${body.slice(off, to)}${tail}`;
}

/**
 * llama.cpp-style per-request timings, reported by the provider in the
 * final SSE chunk ("timings": {...}). These are the engine's own numbers,
 * so they beat our character-based token estimates whenever present.
 */
export interface ProviderTimings {
  promptMs?: number;
  promptPerSecond?: number;
  predictedMs?: number;
  predictedPerSecond?: number;
}

export interface StreamResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  timings?: ProviderTimings;
  /**
   * performance.now() of the first generated delta of the stream (content,
   * reasoning or tool-call arguments). Tool-call-only replies never fire
   * onContent, so this is what lets the caller measure their generation
   * window; undefined for non-streaming responses.
   */
  firstDeltaAt?: number;
  dsmlTags: number;
  /**
   * Set when a generation guard stopped the stream: the text fell into a
   * verbatim repetition loop, or thinking ran past `maxReasoningChars`.
   */
  loopAborted?: "repetition" | "reasoning_cap";
  /**
   * Set when the user interrupted the stream (Esc) after generation had
   * started. The partial content, reasoning and any fully generated tool
   * calls are kept: on slow local engines an interrupted reply is many
   * minutes of work, and the marker lets the NEXT turn continue instead of
   * starting over blind.
   */
  abortedByUser?: boolean;
  /** 1-based provider-request attempt; 2 means the watchdog retried once. */
  attempt?: number;
  /**
   * The engine's own verdict on why the generation ended, straight from
   * choice.finish_reason: 'stop' (model finished its turn), 'length' (hit a
   * token cap), 'tool_calls', or null when the provider omitted it. The
   * decisive datum for 'was a cut-off cucode or the model'.
   */
  finishReason?: string | null;
}

export function chatEndpoint(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, "");
  if (!trimmed) return "/v1/chat/completions";
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // ASCII fast path: prompts are overwhelmingly ASCII, and the code-point
  // iterator below is several times slower per character. Same result:
  // every char counts as ascii, so ceil(text.length / 4) + 0.
  let asciiOnly = true;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 128) {
      asciiOnly = false;
      break;
    }
  }
  if (asciiOnly) return Math.ceil(text.length / 4);
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4) + nonAscii;
}

/**
 * Per-message memo for estimateContextTokens: the context probe runs on every
 * turn boundary over a mostly frozen history, and only the tail messages
 * (if any) actually move. Keyed by message object (WeakMap: dropped turns
 * fall out), validated against a snapshot of every field the estimate reads.
 */
interface MessageTokenCache {
  contentSnapshot: string;
  imagesLen: number;
  name: string | undefined;
  reasoningSnapshot: string | undefined;
  toolCallsRef: ToolCall[] | undefined;
  toolCallsLen: number;
  tokens: number;
}
const messageTokenCache = new WeakMap<ChatMessage, MessageTokenCache>();

/**
 * Token cost of one message, using the same cache estimateContextTokens uses.
 * Compaction and overflow fitting walk the history message by message, so
 * exposing this lets them sum a suffix or a block without slicing the array
 * (a slice is a new array, and the cache is keyed on the message objects, so
 * slicing never saved anything).
 */
export function estimateMessageTokens(message: ChatMessage): number {
  const imagesLen = message.images?.length ?? 0;
  const toolCallsLen = message.tool_calls?.length ?? 0;
  const cached = messageTokenCache.get(message);
  if (
    cached &&
    cached.contentSnapshot === message.content &&
    cached.imagesLen === imagesLen &&
    cached.name === message.name &&
    cached.reasoningSnapshot === message.reasoning_content &&
    cached.toolCallsRef === message.tool_calls &&
    cached.toolCallsLen === toolCallsLen
  ) {
    return cached.tokens;
  }
  let tokens = estimateTokens(message.content) + 4;
  if (message.images?.length) tokens += message.images.length * IMAGE_TOKEN_COST;
  if (message.name) tokens += 1;
  // The reasoning channel costs context whether or not it is replayed: the
  // engine generated it, so it is part of what the parked checkpoint covers.
  if (message.reasoning_content) tokens += estimateTokens(message.reasoning_content);
  if (message.tool_calls) tokens += estimateTokens(JSON.stringify(message.tool_calls));
  messageTokenCache.set(message, {
    contentSnapshot: message.content,
    imagesLen,
    name: message.name,
    reasoningSnapshot: message.reasoning_content,
    toolCallsRef: message.tool_calls,
    toolCallsLen,
    tokens,
  });
  return tokens;
}

export function estimateContextTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}

/**
 * Recognize a provider context-window rejection (HTTP 400
 * "maximum context length is N tokens; prompt (M tokens) leaves no room
 * to answer"; llama.cpp-style engines report this and never truncate) and
 * extract the numbers it carries. `cap`/`prompt` are 0 when the provider
 * omits a number; null means the message is not a context overflow.
 */
export function parseContextOverflow(
  message: string,
): { cap: number; prompt: number } | null {
  if (!/context_length_exceeded|maximum context length/i.test(message)) return null;
  const cap = /maximum context length is (\d+)/i.exec(message)?.[1];
  const prompt = /prompt \((\d+)/i.exec(message)?.[1];
  return { cap: cap ? Number(cap) : 0, prompt: prompt ? Number(prompt) : 0 };
}

/**
 * Drop whole turns (oldest first, keeping the leading system prompt) until
 * the request fits the window an overflow rejection describes. The
 * provider's own numbers calibrate the character estimate when both sides
 * are known (dense code and chat-template overhead make it under-count);
 * otherwise a 1.35 safety factor stands in. Turns break at user-message
 * boundaries so assistant tool_calls never get orphaned from their tool
 * results.
 */
export function fitMessagesToWindow(
  messages: ChatMessage[],
  overflow: { cap: number; prompt: number },
  requestEstimate: number,
  windowFallback: number,
): ChatMessage[] {
  const cap = overflow.cap > 0 ? overflow.cap : windowFallback;
  const ratio =
    overflow.prompt > 0 && requestEstimate > 0
      ? Math.max(1, overflow.prompt / requestEstimate)
      : 1.35;
  const budget = Math.max(1, Math.floor((cap - Math.min(4096, Math.floor(cap * 0.05))) / ratio));

  // Keep every leading system message: the original prompt, and after a
  // compaction the handoff summary at index 1. Dropping the summary to make
  // room loses the notes the cut was made to preserve.
  let headEnd = 0;
  while (headEnd < messages.length && messages[headEnd].role === "system") headEnd += 1;
  let total = estimateContextTokens(messages);

  // A single-user agentic loop has no later user boundary to drop at. Keep
  // the leading system messages and the user's task, then drop whole
  // assistant/tool-call steps from the oldest end until the calibrated budget
  // fits. After a compaction the sole user turn sits after the summary note,
  // so it is still the one user boundary to keep.
  const userIndices: number[] = [];
  for (let i = headEnd; i < messages.length; i += 1) {
    if (messages[i].role === "user") userIndices.push(i);
  }
  if (userIndices.length === 1) {
    const keepUpTo = userIndices[0] + 1;
    let start = keepUpTo;
    while (start < messages.length && messages[start].role !== "assistant") start += 1;
    while (total > budget && start < messages.length) {
      let next = start + 1;
      while (next < messages.length && messages[next].role !== "assistant") next += 1;
      if (next >= messages.length) break;
      for (let k = start; k < next; k += 1) total -= estimateMessageTokens(messages[k]);
      start = next;
    }
    return [...messages.slice(0, keepUpTo), ...messages.slice(start)];
  }

  let start = headEnd;
  while (total > budget && start < messages.length) {
    let next = start + 1;
    while (next < messages.length && messages[next].role !== "user") next += 1;
    if (next >= messages.length) break;
    for (let k = start; k < next; k += 1) total -= estimateMessageTokens(messages[k]);
    start = next;
  }
  return [...messages.slice(0, headEnd), ...messages.slice(start)];
}

interface StreamOptions {
  config: Config;
  messages: ChatMessage[];
  tools: readonly unknown[];
  signal?: AbortSignal;
  /** Tool-free persona chat: hidden thinking is not replayed on the wire. */
  chatMode?: boolean;
  /**
   * Side-request thinking dials, per call instead of per config object.
   *
   * A side request that rides the live conversation's prefix (the compaction
   * summarizer) must send the SAME config object the main thread sends: the
   * replay-degrade ladder and the pinned reasoning-field name are remembered
   * per config object, and a copied config restarts that ladder at level 0 -
   * a different wire shape from the conversation the engine just parked, which
   * is the cache miss all over again. These two fields carry the overrides
   * instead, and neither moves the cached prefix: `thinkingLevel` is a chat
   * template kwarg on the generation prompt at the very tail, and
   * `maxReasoningChars` is a client-side watchdog that never reaches the wire.
   */
  thinkingLevel?: string;
  maxReasoningChars?: number;
  onContent?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  /**
   * Generated tool-call text: native tool_calls delta fragments, or the DSML
   * draft the content filter swallows (it never reaches onContent, but the
   * model really did generate it). Callers count it as output tokens so the
   * live tok/s and ctx readouts keep moving while a tool call streams.
   */
  onToolCall?: (chunk: string, call?: ToolCall, index?: number) => void;
  /** User-visible transport notice: e.g. a replay-degrade level took effect
   * because the provider rejected the request shape. */
  onNotice?: (message: string) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries: number,
): Promise<Response> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetch(url, init);
      if (response.ok) return response;

      const body = await response.text();
      const error = new Error(
        `Provider returned HTTP ${response.status}: ${body.slice(0, 1200)}${requestExcerpt(
          String(init.body ?? ""),
          body,
        )}`,
      ) as HttpRequestError;
      error.status = response.status;
      error.body = body;

      // Client errors are not transient; only 429 and 5xx are retried.

      if (response.status !== 429 && response.status < 500) throw error;
      lastError = error;
    } catch (error) {
      if (isAbort(error, init.signal ?? undefined)) throw error;
      // A client-error Response was thrown above; rethrow it here instead of
      // swallowing it and retrying the same refusal once per attempt.
      const status = (error as HttpRequestError)?.status;
      if (typeof status === "number" && status !== 429 && status < 500) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
    }

    if (attempt < maxRetries) {
      await sleep(400 * Math.pow(2, attempt));
    }
  }

  throw lastError ?? new Error("Provider request failed");
}

function toolSignature(call: ToolCall): string {
  return `${call.function.name}\u0000${call.function.arguments}`;
}

function hasValidToolArguments(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** A complete text-channel call can recover a native fragment cut off mid-JSON. */
function preferRecoveredTextCalls(providerCalls: ToolCall[], textCalls: ToolCall[]): ToolCall[] {
  if (!textCalls.length) return providerCalls;
  const recovered = new Set(textCalls.map((call) => call.function.name));
  return providerCalls.filter((call) => hasValidToolArguments(call.function.arguments) || !recovered.has(call.function.name));
}

function dedupeToolCalls(calls: ToolCall[]): ToolCall[] {
  const seen = new Set<string>();
  const result: ToolCall[] = [];
  for (const call of calls) {
    const signature = toolSignature(call);
    if (seen.has(signature)) continue;
    seen.add(signature);
    result.push(call);
  }
  return result;
}

/** Lift text-channel scraper calls (Mistral 5 shape) into wire ToolCalls. */
function toToolCalls(calls: MistralToolCall[]): ToolCall[] {
  return calls.map((call) => ({
    id: call.id,
    type: "function" as const,
    function: { name: call.name, arguments: call.arguments },
  }));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toolNamesFromDefinitions(tools: readonly unknown[]): string[] {
  const names: string[] = [];
  for (const tool of tools) {
    const entry = tool as { function?: { name?: unknown }; name?: unknown };
    const name = typeof entry?.function?.name === "string"
      ? entry.function.name
      : typeof entry?.name === "string" ? entry.name : "";
    if (name.trim()) names.push(name.trim());
  }
  return names;
}

function recoverToolName(name: string, knownNames: string[]): string | undefined {
  const lower = name.toLowerCase();
  const hits = knownNames.filter((known) => {
    const pattern = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(known.toLowerCase())}(?:[^a-z0-9_]|$)`, "i");
    return pattern.test(lower);
  });
  if (!hits.length) return undefined;
  hits.sort((a, b) => b.length - a.length);
  return hits[0];
}

function looksLikeMalformedToolName(name: string): boolean {
  return name.length > 32 || /\s/.test(name) || /[\[\]<>]/.test(name);
}

function normalizeToolName(rawName: string, knownNames: string[], dialect: DSMLDialect): string {
  let name = stripChannelMarkersFromText(rawName);
  if (knownNames.length) {
    const fn = name.match(/(?:^|\s)(?:to=)?functions\.([A-Za-z0-9_]+)/i);
    if (fn) {
      const canonical = knownNames.find((known) => known.toLowerCase() === fn[1].toLowerCase());
      if (canonical) return canonical;
    }
  }
  name = stripDSML(name, dialect).text;
  name = stripChannelMarkersFromText(name);
  const canonical = knownNames.find((known) => known.toLowerCase() === name.toLowerCase());
  if (canonical) return canonical;
  if (knownNames.length) {
    const recovered = recoverToolName(name, knownNames);
    if (recovered) return recovered;
  }
  return name;
}

/**
 * Strip leaked DSML markup from tool-call names and arguments - but only on
 * wires that speak the DeepSeek dialect (wire = dsmlWireEnabled): a native
 * engine's structured calls carry its own spellings, and feeding them to the
 * DSML stripper is how real output used to get eaten. Names are validated
 * against the request's tool definitions: malformed prose names are dropped,
 * embedded known names are recovered, and simple unknown names stay for the
 * executor's explicit "Unknown tool" error.
 */
function sanitizeToolCalls(
  calls: ToolCall[],
  startTags: number,
  wire: boolean,
  knownNames: string[],
  dialect: DSMLDialect,
): { toolCalls: ToolCall[]; tags: number; dropped: number } {
  let tags = startTags;
  let dropped = 0;
  const strip = (s: string): DSMLResult => (wire ? stripDSML(s, dialect) : { text: s, tags: 0, detected: false });
  const toolCalls: ToolCall[] = [];
  for (const call of calls) {
    const name = normalizeToolName(call.function.name, knownNames, dialect);
    if (knownNames.length && !knownNames.some((known) => known.toLowerCase() === name.toLowerCase())) {
      if (!name || looksLikeMalformedToolName(name)) {
        dropped += 1;
        continue;
      }
    }
    if (!name) {
      dropped += 1;
      continue;
    }
    const args = strip(call.function.arguments);
    tags += args.tags;
    toolCalls.push({
      ...call,
      function: { name, arguments: args.text },
    });
  }
  return { toolCalls, tags, dropped };
}

function mergeToolCall(acc: Map<number, ToolCall>, call: any, fallbackIndex: number): void {
  const index = typeof call.index === "number" ? call.index : fallbackIndex;
  let existing = acc.get(index);
  if (!existing) {
    existing = {
      id: typeof call.id === "string" ? call.id : `call_${index}`,
      type: "function",
      function: { name: "", arguments: "" },
    };
    acc.set(index, existing);
  }
  if (typeof call.id === "string") existing.id = call.id;
  if (call.type === "function") existing.type = "function";
  if (typeof call.function?.name === "string") existing.function.name += call.function.name;
  if (typeof call.function?.arguments === "string") existing.function.arguments += call.function.arguments;
}

/**
 * Both text-channel scrapers (the DS4 DSML filter and the Mistral 5
 * bracket-dialect filter) speak this shape: feed streamed chunks, flush
 * the tail, and report what the filter swallowed so the caller can count
 * it as generated output.
 */
interface TextStreamFilter {
  feed(chunk: string): string;
  flush(): { text: string; tags: number };
  lastSwallowed: string;
}

interface StreamState {
  rawContent: string;
  rawReasoning: string;
  /** Which wire field this provider served the thinking on, once seen;
   * finalizeStream remembers it per config for the replay dialect. */
  reasoningField?: string;
  usage?: Usage;
  timings?: ProviderTimings;
  firstDeltaAt?: number;
  toolCalls: Map<number, ToolCall>;
  tools: readonly unknown[];
  contentFilter: TextStreamFilter;
  reasoningFilter: TextStreamFilter;
  thinkingRouter: ThinkingRouter;
  onContent?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  onToolCall?: (chunk: string, call?: ToolCall, index?: number) => void;
  /** Last native call index, used when a provider omits index on later deltas. */
  lastToolCallIndex?: number;
  contentSentinel: RepetitionSentinel;
  reasoningSentinel: RepetitionSentinel;
  watchdog: "repetition" | "reasoning_cap" | null;
  /** choice.finish_reason as the last chunk reported it, if ever.
   * null distinguishes "provider said nothing" from absent.
   */
  finishReason: string | null;
  loggedContent: boolean;
  loggedReasoning: boolean;
  loggedToolCall: boolean;
}

function applyPayload(payload: any, state: StreamState): void {
  if (payload?.usage) state.usage = payload.usage;
  const timings = normalizeTimings(payload?.timings);
  if (timings) state.timings = timings;

  const choice = payload?.choices?.[0];
  if (!choice) return;

  // Keep the engine's stop verdict even when no guard tripped: it is the
  // forensic difference between 'the model ended early' and 'a cap cut it'.
  if (typeof choice.finish_reason === "string") {
    state.finishReason = choice.finish_reason;
  }

  const delta = choice.delta ?? choice.message ?? {};

  // Thinking-channel dialect probe: whichever candidate field carries text
  // in this delta is the name this provider speaks (canonical llama.cpp
  // spelling leads; first hit wins). state.reasoningField pins it for the
  // replay, finalizeStream remembers it per config.
  let reasoningText: string | undefined;
  for (const field of REASONING_FIELDS) {
    const value = (delta as Record<string, unknown>)[field];
    if (typeof value === "string" && value.length) {
      reasoningText = value;
      if (state.reasoningField === undefined) state.reasoningField = field;
      break;
    }
  }

  // The first delta that carries generated payload opens the request's
  // generation window, whatever its kind: a tool-call-only reply streams no
  // content, and the session tok/s statistic still has to account for it.
  if (
    state.firstDeltaAt === undefined &&
    ((typeof delta.content === "string" && delta.content.length) ||
      reasoningText !== undefined ||
      (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0))
  ) {
    state.firstDeltaAt = performance.now();
  }

  if (typeof delta.content === "string" && delta.content.length) {
    state.rawContent += delta.content;
    const clean = state.contentFilter.feed(delta.content);
    if (clean.length) {
      // Live leaked-thinking routing: text past a [reasoning] marker line
      // reaches the think box as it is generated, not the answer box
      // (see ThinkingRouter). rawContent above keeps everything, so the
      // finalize fold still has the last word on the result.
      const routed = state.thinkingRouter.feed(clean);
      if (routed.prose.length) state.onContent?.(routed.prose);
      if (routed.think.length) state.onReasoning?.(routed.think);
      const shown = routed.prose + routed.think;
      if (shown.length && state.contentSentinel.feed(shown)) state.watchdog ??= "repetition";
    }
    // The DSML draft the filter hid is still generated output: report it.
    if (state.contentFilter.lastSwallowed.length) {
      state.onToolCall?.(state.contentFilter.lastSwallowed);
    }
  }

  if (reasoningText !== undefined) {
    state.rawReasoning += reasoningText;
    const clean = state.reasoningFilter.feed(reasoningText);
    if (clean.length) state.onReasoning?.(clean);
    if (clean.length && state.reasoningSentinel.feed(clean)) state.watchdog ??= "repetition";
  }

  const calls = delta.tool_calls;
  if (Array.isArray(calls)) {
    for (const call of calls) {
      const frag =
        (typeof call.function?.name === "string" ? call.function.name : "") +
        (typeof call.function?.arguments === "string" ? call.function.arguments : "");
      const hasName = typeof call.function?.name === "string" && call.function.name.length > 0;
      const hasNewId =
        typeof call.id === "string" &&
        ![...state.toolCalls.values()].some((existing) => existing.id === call.id);
      // Providers commonly send index only on the first fragment. A later
      // arguments-only delta belongs to the call just merged, while a new
      // name or id starts the next call.
      const index =
        typeof call.index === "number"
          ? call.index
          : hasName || hasNewId
            ? state.toolCalls.size
            : state.lastToolCallIndex ?? Math.max(0, state.toolCalls.size - 1);
      mergeToolCall(state.toolCalls, call, index);
      state.lastToolCallIndex = index;
      const merged = state.toolCalls.get(index);
      if (frag.length) state.onToolCall?.(frag, merged, index);
    }
  }
}

/** Normalize a llama.cpp-style timings object from a provider payload. */
function normalizeTimings(raw: unknown): ProviderTimings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const t = raw as Record<string, unknown>;
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;
  return {
    promptMs: num(t.prompt_ms),
    promptPerSecond: num(t.prompt_per_second),
    predictedMs: num(t.predicted_ms),
    predictedPerSecond: num(t.predicted_per_second),
  };
}

function parseJsonResponse(payload: any, options: StreamOptions): StreamResult {
  const choice = payload?.choices?.[0];
  const message = choice?.message ?? {};
  const rawContent = typeof message.content === "string" ? message.content : "";
  // Same dialect probe as the streaming path: the field this provider spells
  // thinking on is the field its replay must carry.
  let rawReasoning = "";
  for (const field of REASONING_FIELDS) {
    const value = (message as Record<string, unknown>)[field];
    if (typeof value === "string" && value.length) {
      rawReasoning = value;
      stickyReasoningField.set(options.config, field);
      break;
    }
  }

  const wire = dsmlWireEnabled(options.config.model);
  const dialect = dsmlDialectFor(options.config.model);
  const knownNames = toolNamesFromDefinitions(options.tools);
  // Family-scoped text-channel scraping: DS4 speaks the DeepSeek DSML
  // dialect (src/dsml.ts), the Mistral 5 family writes
  // [TOOL_CALLS]name[ARGS]{json} blocks (src/mistral.ts), and every other
  // engine's text stays exactly as served. Mistral blocks land in either
  // channel, so both get parsed.
  const mistral = toolParserFor(options.config.model) === "mistral5";
  const mistralContent = mistral ? extractMistralToolCalls(rawContent) : null;
  const mistralReasoning = mistral ? extractMistralToolCalls(rawReasoning) : null;
  const parsedContent: DSMLParseResult = mistralContent
    ? { toolCalls: [], text: mistralContent.text, tags: mistralContent.tags }
    : wire
      ? extractDSMLToolCalls(rawContent, dialect)
      : { toolCalls: [], text: rawContent, tags: 0 };
  const parsedReasoning: DSMLResult = mistralReasoning
    ? { text: mistralReasoning.text, tags: mistralReasoning.tags, detected: mistralReasoning.tags > 0 }
    : wire
      ? stripDSML(rawReasoning, dialect)
      : { text: rawReasoning, tags: 0, detected: false };

  if (parsedContent.text) options.onContent?.(parsedContent.text);
  if (parsedReasoning.text) options.onReasoning?.(parsedReasoning.text);

  const providerCalls: ToolCall[] = [];
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      providerCalls.push({
        id: typeof call.id === "string" ? call.id : `call_${providerCalls.length}`,
        type: "function",
        function: {
          name: String(call.function?.name ?? ""),
          arguments: String(call.function?.arguments ?? ""),
        },
      });
    }
  }

  const dsmlCalls: ToolCall[] = parsedContent.toolCalls.map((call) => ({
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  }));

  const textCalls: ToolCall[] = mistral
    ? [...toToolCalls(mistralContent?.toolCalls ?? []), ...toToolCalls(mistralReasoning?.toolCalls ?? [])]
    : [];

  const merged = [...preferRecoveredTextCalls(providerCalls, textCalls), ...dsmlCalls, ...textCalls];
  const combined = dedupeToolCalls(merged);
  const sanitized = sanitizeToolCalls(combined, parsedContent.tags + parsedReasoning.tags, wire, knownNames, dialect);
  logSanitize(options.config, merged.length - combined.length, sanitized.dropped, sanitized.tags);

  // Non-streaming replies land in one piece: hand the tool-call text to the
  // same callback the streaming path uses, so the token accounting matches.
  if (options.onToolCall) {
    for (const call of combined) {
      const frag = `${call.function.name}${call.function.arguments}`;
      if (frag.length) options.onToolCall(frag);
    }
  }

  const leaked = foldLeakedThinking(parsedContent.text, parsedReasoning.text);
  const result: StreamResult = {
    content: leaked.content,
    reasoning: leaked.reasoning,
    toolCalls: sanitized.toolCalls,
    usage: payload?.usage,
    timings: normalizeTimings(payload?.timings),
    dsmlTags: sanitized.tags,
    finishReason:
      typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
  };
  // Non-streaming replies get the same guard checks after the fact; the
  // streamChat wrapper retries once when they trip.
  if (
    (options.maxReasoningChars ?? options.config.maxReasoningChars) > 0 &&
    result.reasoning.length > (options.maxReasoningChars ?? options.config.maxReasoningChars)
  ) {
    result.loopAborted = "reasoning_cap";
  } else {
    const sentinel = new RepetitionSentinel();
    if (sentinel.feed(result.reasoning) || sentinel.feed(result.content)) {
      result.loopAborted = "repetition";
    }
  }
  return result;
}

/** A whole line that is only an open marker - "[reasoning]", "<s>", or a
 * garbled variant like "[reasoning e continued]". The harness puts
 * [reasoning] headers in its own history (reasoning-in-context re-injection),
 * so the model mirrors them in both channels and mangles them the way it
 * mangles everything else; matching is case-insensitive and tolerates any
 * junk inside the brackets. An exact string test let those variants through
 * as prose, and a garbled end marker left a leak block unclosed - which then
 * swallowed the real answer that followed into the think channel. */
const REASONING_OPEN_LINE = /^\s*(?:\[\s*(?:reasoning|analysis)\b[^\]]*\]|<\s*(?:s|think)\b[^>]*>)\s*$/i;

/** The same for an end marker; matched anywhere in the line, because models
 * routinely run the prose straight into it ("...how do I answer?[/reasoning]").
 * DS4 1214 also leaks truncated closers ("</think" without ">") and
 * "[analysis]" markers; the optional > group keeps a bare </think matched
 * without swallowing the answer that follows. */
const REASONING_CLOSE_TOKEN = /\[\s*\/\s*(?:reasoning|analysis)\b[^\]]*\]|<\s*\/\s*(?:s|think)\b(?:\s*[^>]*>)?/i;

/** True for a line that is only an end marker. */
const REASONING_CLOSE_LINE = /^\s*(?:\[\s*\/\s*(?:reasoning|analysis)\b[^\]]*\]|<\s*\/\s*(?:s|think)\b(?:\s*[^>]*>)?)\s*$/i;

/** Drop whole-line channel markers: they are wiring, not thought. A marker
 * mentioned inside a sentence is real text and stays. */
function stripChannelMarkerLines(text: string): string {
  return text
    .split(String.fromCharCode(10))
    .filter(
      (line) => !REASONING_OPEN_LINE.test(line) && !REASONING_CLOSE_LINE.test(line),
    )
    .join(String.fromCharCode(10));
}

/**
 * Some local templates (measured: Qwen3.8 Flash Next) leak a second thinking
 * pass into the visible channel: out-loud prose, then a line reading
 * [reasoning], then monologue, often ending on a raw stop token instead of an
 * answer. The monologue is genuine thinking, so it is re-routed, not deleted:
 * content keeps only what was said out loud, and when a block swallows the
 * rest of the turn the result is a clean think entry with no out-loud answer
 * at all. The markers themselves never survive on either side - neither the
 * visible text nor the think text is allowed to carry channel wiring, and
 * that includes markers the model echoed inside its own reasoning channel.
 */
export function foldLeakedThinking(
  content: string,
  reasoning: string,
): { content: string; reasoning: string } {
  const LF = String.fromCharCode(10);
  const said: string[] = [];
  const blocks: string[] = [];
  let thinking: string[] | null = null;
  let leaked = false;
  for (const line of content.split(LF)) {
    const close = line.match(REASONING_CLOSE_TOKEN);
    if (thinking !== null) {
      if (close) {
        // Prose before the end marker on that line thought on until the
        // marker; prose after it is out loud again.
        const at = close.index ?? 0;
        const before = line.slice(0, at).trim();
        const after = line.slice(at + close[0].length).trim();
        if (before) thinking.push(before);
        blocks.push(thinking.join(LF));
        thinking = null;
        if (after) said.push(after);
      } else {
        thinking.push(line);
      }
      continue;
    }
    if (REASONING_OPEN_LINE.test(line)) {
      leaked = true;
      thinking = [];
      continue;
    }
    if (close) {
      // A stray end or stop token is channel wiring, never out-loud prose -
      // but both sides of it on the same line are, and they stay one line.
      leaked = true;
      const stripped = line
        .replace(REASONING_CLOSE_TOKEN, " ")
        .trim()
        .replace(/ {2,}/g, " ");
      if (stripped) said.push(stripped);
      continue;
    }
    said.push(line);
  }
  if (thinking !== null) {
    leaked = true;
    blocks.push(thinking.join(LF));
  }
  // Markers echoed inside the model's own thinking channel get stripped too,
  // in every direction the text moves.
  const cleanReasoning = stripChannelMarkerLines(reasoning);
  if (!leaked) {
    return cleanReasoning === reasoning
      ? { content, reasoning }
      : { content, reasoning: cleanReasoning.trim() };
  }
  const kept = said.join(LF).trim();
  const body = blocks
    .map((block) => stripChannelMarkerLines(block).trim())
    .filter(Boolean)
    .join(LF + LF);
  if (!body) return { content: kept, reasoning: cleanReasoning.trim() };
  const head = cleanReasoning.trim();
  const folded = head ? head + LF + LF + body : body;
  return { content: kept, reasoning: folded.trim() };
}

/** True while a prose-mode line could still turn into an open-marker line
 * (REASONING_OPEN_LINE): a prefix of the pattern that has not been
 * contradicted yet. Contradicted prefixes flush immediately so ordinary
 * prose keeps streaming token-early. */
function couldBeOpenLine(partial: string): boolean {
  let i = 0;
  while (i < partial.length && (partial[i] === " " || partial[i] === "\t")) i += 1;
  if (i === partial.length) return true;
  const c = partial[i];
  if (c === "[") {
    i += 1;
    while (i < partial.length && (partial[i] === " " || partial[i] === "\t")) i += 1;
    const rest = partial.slice(i);
    for (const word of ["reasoning", "analysis"]) {
      let w = 0;
      let j = 0;
      while (j < rest.length && w < word.length) {
        if (rest[j].toLowerCase() !== word[w]) break;
        j += 1;
        w += 1;
      }
      if (w < word.length) {
        if (j === rest.length) return true;
        continue;
      }
      if (j < rest.length && /\w/.test(rest[j])) continue;
      const after = rest.slice(j);
      const close = after.indexOf("]");
      if (close === -1) return true;
      if (/^[ \t]*$/.test(after.slice(close + 1))) return true;
    }
    return false;
  }
  if (c === "<") {
    const rest = partial.slice(i);
    if (/^<\s*(?:s|think)\b[^>]*>\s*$/i.test(rest)) return true;
    if (/^<\s*$/.test(rest)) return true;
    if (/^<\s*s(?:\s*>?)?$/i.test(rest)) return true;
    if (/^<\s*think(?:\b[^>]*>?)?$/i.test(rest)) return true;
    if (/^<\s*t(?:h(?:i(?:n(?:k)?)?)?)?$/i.test(rest)) return true;
    return false;
  }
  return false;
}

/** True while a think-mode line fragment could still grow into a close or
 * stop token (REASONING_CLOSE_TOKEN); everything before such a fragment is
 * settled thought and can be displayed. */
function couldBeginCloseToken(frag: string): boolean {
  if (frag[0] === "[") {
    let i = 1;
    while (i < frag.length && (frag[i] === " " || frag[i] === "\t")) i += 1;
    if (i === frag.length) return true;
    if (frag[i] !== "/") return false;
    i += 1;
    while (i < frag.length && (frag[i] === " " || frag[i] === "\t")) i += 1;
    const rest = frag.slice(i);
    for (const word of ["reasoning", "analysis"]) {
      let w = 0;
      let j = 0;
      while (j < rest.length && w < word.length) {
        if (rest[j].toLowerCase() !== word[w]) break;
        j += 1;
        w += 1;
      }
      if (w < word.length) {
        if (j === rest.length) return true;
        continue;
      }
      if (j < rest.length && /\w/.test(rest[j])) continue;
      return true;
    }
    return false;
  }
  if (frag[0] === "<") {
    const rest = frag;
    if (/^<\s*\/?\s*(?:s|think)\b(?:\s*[^>]*>)?$/i.test(rest)) return true;
    if (/^<\s*\/?\s*$/.test(rest)) return true;
    if (/^<\s*\/?\s*s(?:\s*>?)?$/i.test(rest)) return true;
    if (/^<\s*\/?\s*think(?:\b[^>]*>?)?$/i.test(rest)) return true;
    if (/^<\s*\/?\s*t(?:h(?:i(?:n(?:k)?)?)?)?$/i.test(rest)) return true;
    return false;
  }
  return false;
}

/**
 * The live sibling of foldLeakedThinking: while a stream is in flight,
 * content deltas that fall after a `[reasoning]` marker line are dispatched
 * to the thinking callback instead of the prose callback, so a leaked
 * monologue shows up in the think box as it is generated rather than
 * flashing in the answer and being yanked out when the turn finalizes
 * (what read as the span "disappearing from the chat"). Line handling
 * mirrors the fold exactly - marker lines are wiring and emit nothing, a
 * close marker returns prose mid-line - and rawContent still accumulates
 * every delta, so the finalize fold remains the authority on the result;
 * for a well-routed stream that fold is a no-op.
 */
export class ThinkingRouter {
  private buf = "";
  private inThink = false;

  feed(chunk: string): { prose: string; think: string } {
    return this.drain(chunk, false);
  }

  flush(): { prose: string; think: string } {
    return this.drain("", true);
  }

  private drain(chunk: string, final: boolean): { prose: string; think: string } {
    let prose = "";
    let think = "";
    this.buf += chunk;
    for (;;) {
      const nl = this.buf.indexOf("\n");
      if (nl < 0) break;
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      const r = this.classify(line, "\n");
      prose += r.prose;
      think += r.think;
    }
    if (this.buf) {
      if (final) {
        const r = this.classify(this.buf, "");
        this.buf = "";
        prose += r.prose;
        think += r.think;
      } else {
        const held = this.holdFrom(this.buf);
        if (held > 0) {
          const safe = this.buf.slice(0, held);
          this.buf = this.buf.slice(held);
          if (this.inThink) think += safe;
          else prose += safe;
        }
      }
    }
    return { prose, think };
  }

  private classify(line: string, eol: string): { prose: string; think: string } {
    if (this.inThink) {
      const close = line.match(REASONING_CLOSE_TOKEN);
      if (close) {
        this.inThink = false;
        const at = close.index ?? 0;
        const before = line.slice(0, at).trim();
        const after = line.slice(at + close[0].length).trim();
        return {
          prose: after ? after + eol : "",
          think: before ? before + eol : "",
        };
      }
      return { prose: "", think: line + eol };
    }
    if (REASONING_OPEN_LINE.test(line)) {
      this.inThink = true;
      return { prose: "", think: "" };
    }
    const close = line.match(REASONING_CLOSE_TOKEN);
    if (close) {
      const stripped = line
        .replace(REASONING_CLOSE_TOKEN, " ")
        .trim()
        .replace(/ {2,}/g, " ");
      return { prose: stripped ? stripped + eol : "", think: "" };
    }
    return { prose: line + eol, think: "" };
  }

  private holdFrom(partial: string): number {
    if (this.inThink) {
      const i = Math.max(partial.lastIndexOf("<"), partial.lastIndexOf("["));
      if (i < 0) return partial.length;
      return couldBeginCloseToken(partial.slice(i)) ? i : partial.length;
    }
    return couldBeOpenLine(partial) ? 0 : partial.length;
  }
}

/** Nudge appended to the context when a generation guard trips. */
const LOOP_NUDGE =
  "(cucode watchdog) Your previous generation was stopped: it fell into a repetition loop or ran past the thinking budget. Continue the task now. Do not repeat yourself; keep thinking short and go straight to the next tool call or answer.";

/**
 * Consecutive-repetition detector for streamed text. Degenerate low-bit
 * quants fall into verbatim loops (the same sentence over and over). The
 * detector fires when the tail of the fed text is one unit of 48-400
 * characters repeated three or more times back to back - a signal ordinary
 * prose and code do not produce, and the loop period need not divide any
 * fixed window.
 */
export class RepetitionSentinel {
  private buf = "";
  private sinceCheck = 0;
  triggered = false;

  feed(text: string): boolean {
    if (this.triggered) return true;
    this.buf += text;
    this.sinceCheck += text.length;
    if (this.sinceCheck < 128) return false;
    this.sinceCheck = 0;
    if (this.detect()) this.triggered = true;
    if (this.buf.length > 4_096) this.buf = this.buf.slice(-2_048);
    return this.triggered;
  }

  private detect(): boolean {
    const tail = this.buf.slice(-1_200);
    for (let p = 48; p <= 400 && tail.length >= 3 * p; p += 1) {
      let ok = true;
      for (let i = tail.length - 2 * p; i < tail.length; i += 1) {
        if (tail[i] !== tail[i - p]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      let letters = 0;
      for (const ch of tail.slice(-p)) {
        if (/[^\W\d_]/.test(ch)) {
          letters += 1;
          if (letters >= 12) break;
        }
      }
      if (letters >= 12) return true;
    }
    return false;
  }
}

/** Log tool-call discards (duplicate calls, malformed names, stripped DSML fragments). */
function logSanitize(config: Config, droppedDuplicateCalls: number, droppedMalformedCalls: number, tags: number): void {
  if (droppedDuplicateCalls <= 0 && droppedMalformedCalls <= 0 && tags <= 0) return;
  debugCall(config, "api", "sanitize", {
    droppedDuplicateCalls,
    droppedMalformedCalls,
    dsmlTags: tags,
  });
}

/** Fold a finished (or watchdog-truncated) stream into a StreamResult. */
function finalizeStream(state: StreamState, config: Config): StreamResult {
  // Remember this provider's thinking-channel spelling for the replay
  // dialect: what it serves is what it expects back.
  if (state.reasoningField !== undefined) {
    stickyReasoningField.set(config, state.reasoningField);
  }
  const wire = dsmlWireEnabled(config.model);
  const dialect = dsmlDialectFor(config.model);
  // Family-scoped text-channel scraping; see parseJsonResponse. Mistral 5
  // blocks land in either channel, so both raw strings get parsed.
  const mistral = toolParserFor(config.model) === "mistral5";
  const mistralContent = mistral ? extractMistralToolCalls(state.rawContent) : null;
  const mistralReasoning = mistral ? extractMistralToolCalls(state.rawReasoning) : null;
  const knownNames = toolNamesFromDefinitions(state.tools);
  const parsedContent: DSMLParseResult = mistralContent
    ? { toolCalls: [], text: mistralContent.text, tags: mistralContent.tags }
    : wire
      ? extractDSMLToolCalls(state.rawContent, dialect)
      : { toolCalls: [], text: state.rawContent, tags: 0 };
  const reasoningResult = state.reasoningFilter.flush();
  // Wire-off engines still draft tool calls inside their monologue: a
  // closed draft block is channel wiring no matter which dialect spelled
  // it, and leaving it on screen reads as a broken tool call (measured:
  // qwen38 serve, 2026-12-18). Whole blocks only - no stream state, so
  // none of the tail-swallowing that keeps this engine's filter off. The
  // Mistral 5 scraper already handles its own dialect, so it skips this.
  let reasoningText = reasoningResult.text;
  if (mistralReasoning && mistralReasoning.toolCalls.length) {
    reasoningText = mistralReasoning.text;
  }
  if (!wire && !mistral) {
    const stripped = stripToolCallBlocks(reasoningText, dialect);
    if (stripped.blocks) {
      reasoningText = stripped.text;
      debugCall(config, "stream", "strip_reasoning_drafts", { blocks: stripped.blocks });
    }
  }

  const providerCalls = Array.from(state.toolCalls.values())
    .filter((call) => call.function.name)
    .sort((a, b) => a.id.localeCompare(b.id));

  const dsmlCalls: ToolCall[] = parsedContent.toolCalls.map((call) => ({
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  }));

  const textCalls: ToolCall[] = mistral
    ? [
        ...toToolCalls(mistralContent?.toolCalls ?? []),
        ...toToolCalls(mistralReasoning?.toolCalls ?? []),
      ]
    : [];

  const merged = [...preferRecoveredTextCalls(providerCalls, textCalls), ...dsmlCalls, ...textCalls];
  const combined = dedupeToolCalls(merged);
  const sanitized = sanitizeToolCalls(combined, parsedContent.tags + reasoningResult.tags, wire, knownNames, dialect);
  logSanitize(config, merged.length - combined.length, sanitized.dropped, sanitized.tags);

  const leaked = foldLeakedThinking(parsedContent.text, reasoningText);
  if (leaked.reasoning !== reasoningText) {
    debugCall(config, "stream", "fold_leaked_thinking", {
      foldedChars: parsedContent.text.length - leaked.content.length,
    });
  }

  return {
    content: leaked.content,
    reasoning: leaked.reasoning,
    toolCalls: sanitized.toolCalls,
    usage: state.usage,
    timings: state.timings,
    firstDeltaAt: state.firstDeltaAt,
    dsmlTags: sanitized.tags,
    finishReason: state.finishReason,
  };
}

export async function streamChat(options: StreamOptions): Promise<StreamResult> {
  const { config, tools, signal } = options;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

  // Generation guards (repetition loop, thinking budget) get exactly one
  // retry: the same context plus a nudge, and a raised repeat penalty for
  // engines that honor it. Whatever the second attempt produces is the
  // answer; its loopAborted flag tells the caller the guard stayed tripped.
  let messages = options.messages;
  let repeatPenalty = config.repeatPenalty > 0 ? config.repeatPenalty : 0;
  // Set when a thinking-budget bust retries: this provider's chat template
  // uses enable_thinking, so a false value skips thinking entirely. A nudge
  // alone does not reliably stop the model from re-inflating its thinking,
  // and one reinflated run costs minutes on slow local engines.
  let templateKwargs: Record<string, unknown> | undefined =
    thinkingTemplateKwargs(options.thinkingLevel ?? config.thinkingLevel);
  // The reasoning-budget watchdog, per call: a side request caps its own
  // thinking without copying the config (see StreamOptions).
  const maxReasoningChars = options.maxReasoningChars ?? config.maxReasoningChars;

  // Generation-guard retries never re-walk the replay-degrade ladder.
  let degrade = stickyReplayDegrade.get(config) ?? 0;
  for (let attempt = 1; ; attempt += 1) {
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    // Body (re)built per attempt: a degrade step changes the request shape.
    const plain = degrade >= MAX_REPLAY_DEGRADE;
    const buildBody = (): string => {
      const wires = messages.map(toWireMessage);
      // Thinking round-trips as `reasoning_content`, which is what lets the
      // engine match the KV checkpoint it parked at the end of its own reply.
      // Losing the field costs that match and nothing else, so it is the
      // ladder's first rung: a strict schema refusing the unknown field
      // loses replay speed, not tools or sampling. The config knob drops it
      // from the start: every later turn then re-reads the whole previous
      // thinking reply.
      if (!config.reasoningInContext || degrade >= 1 || (options.chatMode && !config.chatShowReasoning)) {
        // Knob off, ladder level 1 and beyond, or chat with thinking hidden:
        // no thinking on the wire, under any dialect spelling an earlier
        // detection may have chosen. Chat keeps the human-persona fiction;
        // replaying the AI reasoning channel would hand the mask back.
        for (const wire of wires) {
          const rec = wire as Record<string, unknown>;
          for (const field of REASONING_FIELDS) delete rec[field];
        }
      } else {
        // Speak the provider's own tongue: rename the internal canonical
        // field to the wire name its model profile pins, or that its own
        // replies revealed (profile wins: it is evidence, the detection is
        // only this run's observation).
        const field =
          reasoningFieldFor(config.model) ??
          stickyReasoningField.get(config) ??
          "reasoning_content";
        if (field !== "reasoning_content") {
          for (const wire of wires) {
            const rec = wire as Record<string, unknown>;
            if (typeof rec.reasoning_content === "string") {
              rec[field] = rec.reasoning_content;
              delete rec.reasoning_content;
            }
          }
        }
      }
      const payload: Record<string, unknown> = {
        model: config.model,
        messages: plain ? toPlainReplayWire(wires) : wires,
        stream: true,
      };
      if (degrade < 3 && (tools.length || !options.chatMode)) {
        payload.tools = tools;
        payload.tool_choice = "auto";
      }
      if (degrade < 2) {
        payload.temperature = config.temperature;
        if (config.topP > 0) payload.top_p = config.topP;
        if (config.topK > 0) payload.top_k = config.topK;
        if (config.minP > 0) payload.min_p = config.minP;
        if (repeatPenalty > 0) payload.repeat_penalty = repeatPenalty;
        if (templateKwargs) payload.chat_template_kwargs = templateKwargs;
      }
      return JSON.stringify(payload);
    };

    try {

      const response = await fetchWithRetry(
        chatEndpoint(config.providerUrl),
        { method: "POST", headers, body: buildBody(), signal: controller.signal },
        config.maxRetries,
      );
      // Stick the level that worked: keep using the degraded form
      // immediately instead of re-walking the ladder on later turns.
      if (degrade) stickyReplayDegrade.set(config, degrade);


      const contentType = response.headers.get("content-type") ?? "";

      if (!contentType.includes("text/event-stream")) {
        const payload = await response.json();
        const result = parseJsonResponse(payload, options);
        result.attempt = attempt;
        if (result.loopAborted && attempt === 1) {
          debugCall(config, "stream", "watchdog", {
            reason: result.loopAborted,
            attempt,
            contentChars: result.content.length,
            reasoningChars: result.reasoning.length,
          });
          messages = [...options.messages, { role: "user", content: LOOP_NUDGE }];
          repeatPenalty = Math.max(repeatPenalty, 1.1);
          if (result.loopAborted === "reasoning_cap") templateKwargs = { enable_thinking: false };
          debugCall(config, "stream", "retry", {
            attempt: attempt + 1,
            repeatPenalty,
            ...(templateKwargs ? { chatTemplateKwargs: templateKwargs } : {}),
          });
          continue;
        }
        return result;
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("Provider returned no response body");

      const decoder = new TextDecoder();
      const dsml = dsmlWireEnabled(config.model);
      const dialect = dsmlDialectFor(config.model);
      // The live stream filter follows the model's family: DS4 gets the
      // DSML scraper, the Mistral 5 family its own bracket-dialect filter,
      // and every other engine a disabled pass-through.
      const makeFilter = (): TextStreamFilter =>
        toolParserFor(config.model) === "mistral5"
          ? new MistralStreamFilter()
          : new DSMLStreamFilter(dsml, dialect);
      const state: StreamState = {
        rawContent: "",
        rawReasoning: "",
        usage: undefined,
        toolCalls: new Map<number, ToolCall>(),
        tools: options.tools,
        contentFilter: makeFilter(),
        reasoningFilter: makeFilter(),
        thinkingRouter: new ThinkingRouter(),
        onContent: options.onContent,
        onReasoning: options.onReasoning,
        onToolCall: options.onToolCall,
        contentSentinel: new RepetitionSentinel(),
        reasoningSentinel: new RepetitionSentinel(),
        watchdog: null,
        finishReason: null,
        loggedContent: false,
        loggedReasoning: false,
        loggedToolCall: false,
      };

      let buffer = "";

      const consumeLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(":")) return;
        if (!trimmed.startsWith("data:")) return;
        const data = trimmed.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let payload: any;
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }
        applyPayload(payload, state);
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) consumeLine(line);

          // Stream-channel channel events: the first delta of each kind.
          if (!state.loggedContent && state.rawContent) {
            state.loggedContent = true;
            debugCall(config, "stream", "first_content", { attempt });
          }
          if (!state.loggedReasoning && state.rawReasoning) {
            state.loggedReasoning = true;
            debugCall(config, "stream", "first_reasoning", { attempt });
          }
          if (!state.loggedToolCall && state.toolCalls.size) {
            state.loggedToolCall = true;
            debugCall(config, "stream", "first_tool_call", { attempt });
          }

          if (
            !state.watchdog &&
            maxReasoningChars > 0 &&
            state.rawReasoning.length > maxReasoningChars
          ) {
            state.watchdog = "reasoning_cap";
          }
          if (state.watchdog) {
            controller.abort();
            break;
          }
        }
        if (buffer.trim() && !state.watchdog) consumeLine(buffer);
      } catch (error) {
        // The watchdog aborts the reader on purpose. A user interrupt with
        // nothing streamed yet must still propagate as an AbortError, but
        // once content, reasoning or tool-call arguments exist, fall
        // through: finalizeStream returns the partial and the caller keeps
        // it (abortedByUser) instead of discarding minutes of generation.
        if (!state.watchdog) {
          const aborted =
            signal?.aborted === true || (error instanceof Error && error.name === "AbortError");
          const hasPartial =
            state.rawContent.length > 0 || state.rawReasoning.length > 0 || state.toolCalls.size > 0;
          if (!aborted || !hasPartial) throw error;
        }
      }

      const tail = state.thinkingRouter.flush();
      if (tail.prose.length) state.onContent?.(tail.prose);
      if (tail.think.length) state.onReasoning?.(tail.think);
      const result = finalizeStream(state, config);
      result.attempt = attempt;
      if (!state.watchdog && signal?.aborted) result.abortedByUser = true;
      if (state.watchdog) result.loopAborted = state.watchdog;

      if (result.loopAborted && attempt === 1) {
        debugCall(config, "stream", "watchdog", {
          reason: result.loopAborted,
          attempt,
          contentChars: state.rawContent.length,
          reasoningChars: state.rawReasoning.length,
        });
        messages = [...options.messages, { role: "user", content: LOOP_NUDGE }];
        repeatPenalty = Math.max(repeatPenalty, 1.1);
        if (result.loopAborted === "reasoning_cap") templateKwargs = { enable_thinking: false };
        debugCall(config, "stream", "retry", {
          attempt: attempt + 1,
          repeatPenalty,
          ...(templateKwargs ? { chatTemplateKwargs: templateKwargs } : {}),
        });
        continue;
      }
      return result;
    } catch (error) {
      if (!isPayloadRejection(error) || degrade >= MAX_REPLAY_DEGRADE) throw error;
      degrade += 1;
      // Skip a rung that would rebuild the identical body: with the knob
      // off, or no thinking in this history, level 1 strips nothing and
      // the retry would be rejected by the same words again.
      if (degrade === 1 && !(config.reasoningInContext && messages.some((m) => m.reasoning_content))) {
        degrade = 2;
      }
      debugCall(config, "api", "degrade", {
        level: degrade,
        status: (error as HttpRequestError).status,
        rejected: ((error as HttpRequestError).body ?? "").slice(0, 400),
      });
      options.onNotice?.(
        degrade === MAX_REPLAY_DEGRADE
          ? "Provider kept rejecting the request; replaying as plain text for this session."
          : `Provider rejected the request; retrying without ${DEGRADE_DROPS[degrade]} (level ${degrade}).`,
      );
      continue;
    } finally {

      if (signal) signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
