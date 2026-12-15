import { DSMLStreamFilter, extractDSMLToolCalls, stripDSML } from "./dsml";
import type { Config } from "./config";

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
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

/** Wire form of a message: images become image_url content parts. */
export function toWireMessage(message: ChatMessage): unknown {
  const { images, ...rest } = message;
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
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4) + nonAscii;
}

export function estimateContextTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateTokens(message.content) + 4;
    if (message.images?.length) total += message.images.length * IMAGE_TOKEN_COST;
    if (message.name) total += 1;
    if (message.tool_calls) total += estimateTokens(JSON.stringify(message.tool_calls));
  }
  return total;
}

interface StreamOptions {
  config: Config;
  messages: ChatMessage[];
  tools: readonly unknown[];
  signal?: AbortSignal;
  onContent?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  /**
   * Generated tool-call text: native tool_calls delta fragments, or the DSML
   * draft the content filter swallows (it never reaches onContent, but the
   * model really did generate it). Callers count it as output tokens so the
   * live tok/s and ctx readouts keep moving while a tool call streams.
   */
  onToolCall?: (chunk: string) => void;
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
      const error = new Error(`Provider returned HTTP ${response.status}: ${body.slice(0, 1200)}`);

      // Client errors are not transient; only 429 and 5xx are retried.
      if (response.status !== 429 && response.status < 500) throw error;
      lastError = error;
    } catch (error) {
      if (isAbort(error, init.signal ?? undefined)) throw error;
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

function sanitizeToolCalls(calls: ToolCall[], startTags: number): { toolCalls: ToolCall[]; tags: number } {
  let tags = startTags;
  const toolCalls = calls.map((call) => {
    const name = stripDSML(call.function.name);
    const args = stripDSML(call.function.arguments);
    tags += name.tags + args.tags;
    return {
      ...call,
      function: { name: name.text, arguments: args.text },
    };
  });
  return { toolCalls, tags };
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
  if (typeof call.function?.name === "string") existing.function.name = call.function.name;
  if (typeof call.function?.arguments === "string") existing.function.arguments += call.function.arguments;
}

interface StreamState {
  rawContent: string;
  rawReasoning: string;
  usage?: Usage;
  timings?: ProviderTimings;
  firstDeltaAt?: number;
  toolCalls: Map<number, ToolCall>;
  contentFilter: DSMLStreamFilter;
  reasoningFilter: DSMLStreamFilter;
  onContent?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
  onToolCall?: (chunk: string) => void;
}

function applyPayload(payload: any, state: StreamState): void {
  if (payload?.usage) state.usage = payload.usage;
  const timings = normalizeTimings(payload?.timings);
  if (timings) state.timings = timings;

  const choice = payload?.choices?.[0];
  if (!choice) return;

  const delta = choice.delta ?? choice.message ?? {};

  // The first delta that carries generated payload opens the request's
  // generation window, whatever its kind: a tool-call-only reply streams no
  // content, and the session tok/s statistic still has to account for it.
  if (
    state.firstDeltaAt === undefined &&
    ((typeof delta.content === "string" && delta.content.length) ||
      (typeof delta.reasoning_content === "string" && delta.reasoning_content.length) ||
      (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0))
  ) {
    state.firstDeltaAt = performance.now();
  }

  if (typeof delta.content === "string" && delta.content.length) {
    state.rawContent += delta.content;
    const clean = state.contentFilter.feed(delta.content);
    if (clean.length) state.onContent?.(clean);
    // The DSML draft the filter hid is still generated output: report it.
    if (state.contentFilter.lastSwallowed.length) {
      state.onToolCall?.(state.contentFilter.lastSwallowed);
    }
  }

  if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length) {
    state.rawReasoning += delta.reasoning_content;
    const clean = state.reasoningFilter.feed(delta.reasoning_content);
    if (clean.length) state.onReasoning?.(clean);
  }

  const calls = delta.tool_calls;
  if (Array.isArray(calls)) {
    for (const call of calls) {
      const frag =
        (typeof call.function?.name === "string" ? call.function.name : "") +
        (typeof call.function?.arguments === "string" ? call.function.arguments : "");
      if (frag.length) state.onToolCall?.(frag);
      mergeToolCall(state.toolCalls, call, state.toolCalls.size);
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
  const rawReasoning = typeof message.reasoning_content === "string" ? message.reasoning_content : "";

  const parsedContent = extractDSMLToolCalls(rawContent);
  const parsedReasoning = stripDSML(rawReasoning);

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

  const combined = dedupeToolCalls([...providerCalls, ...dsmlCalls]);
  const sanitized = sanitizeToolCalls(combined, parsedContent.tags + parsedReasoning.tags);

  // Non-streaming replies land in one piece: hand the tool-call text to the
  // same callback the streaming path uses, so the token accounting matches.
  if (options.onToolCall) {
    for (const call of combined) {
      const frag = `${call.function.name}${call.function.arguments}`;
      if (frag.length) options.onToolCall(frag);
    }
  }

  return {
    content: parsedContent.text,
    reasoning: parsedReasoning.text,
    toolCalls: sanitized.toolCalls,
    usage: payload?.usage,
    timings: normalizeTimings(payload?.timings),
    dsmlTags: sanitized.tags,
  };
}

export async function streamChat(options: StreamOptions): Promise<StreamResult> {
  const { config, messages, tools, signal } = options;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

  const response = await fetchWithRetry(
    chatEndpoint(config.providerUrl),
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: config.model,
        messages: messages.map(toWireMessage),
        tools,
        tool_choice: "auto",
        stream: true,
        temperature: 0.2,
      }),
      signal,
    },
    config.maxRetries,
  );

  const contentType = response.headers.get("content-type") ?? "";

  if (!contentType.includes("text/event-stream")) {
    const payload = await response.json();
    return parseJsonResponse(payload, options);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("Provider returned no response body");

  const decoder = new TextDecoder();
  const state: StreamState = {
    rawContent: "",
    rawReasoning: "",
    usage: undefined,
    toolCalls: new Map<number, ToolCall>(),
    contentFilter: new DSMLStreamFilter(),
    reasoningFilter: new DSMLStreamFilter(),
    onContent: options.onContent,
    onReasoning: options.onReasoning,
    onToolCall: options.onToolCall,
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

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) consumeLine(line);
  }
  if (buffer.trim()) consumeLine(buffer);

  const parsedContent = extractDSMLToolCalls(state.rawContent);
  const reasoningResult = state.reasoningFilter.flush();

  const providerCalls = Array.from(state.toolCalls.values())
    .filter((call) => call.function.name)
    .sort((a, b) => a.id.localeCompare(b.id));

  const dsmlCalls: ToolCall[] = parsedContent.toolCalls.map((call) => ({
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  }));

  const combined = dedupeToolCalls([...providerCalls, ...dsmlCalls]);
  const sanitized = sanitizeToolCalls(combined, parsedContent.tags + reasoningResult.tags);

  return {
    content: parsedContent.text,
    reasoning: reasoningResult.text,
    toolCalls: sanitized.toolCalls,
    usage: state.usage,
    timings: state.timings,
    firstDeltaAt: state.firstDeltaAt,
    dsmlTags: sanitized.tags,
  };
}
