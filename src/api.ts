import { stripDSML } from "./dsml";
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
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface StreamResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: Usage;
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
    if (message.name) total += 1;
    if (message.tool_calls) total += estimateTokens(JSON.stringify(message.tool_calls));
  }
  return total;
}

interface StreamOptions {
  config: Config;
  messages: ChatMessage[];
  tools: unknown[];
  signal?: AbortSignal;
  onContent?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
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

function applyPayload(payload: any, state: {
  content: string;
  reasoning: string;
  usage?: Usage;
  toolCalls: Map<number, ToolCall>;
  onContent?: (chunk: string) => void;
  onReasoning?: (chunk: string) => void;
}): void {
  if (payload?.usage) state.usage = payload.usage;

  const choice = payload?.choices?.[0];
  if (!choice) return;

  const delta = choice.delta ?? choice.message ?? {};
  if (typeof delta.content === "string" && delta.content.length) {
    state.content += delta.content;
    state.onContent?.(delta.content);
  }
  if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length) {
    state.reasoning += delta.reasoning_content;
    state.onReasoning?.(delta.reasoning_content);
  }

  const calls = delta.tool_calls;
  if (Array.isArray(calls)) {
    for (const call of calls) {
      mergeToolCall(state.toolCalls, call, state.toolCalls.size);
    }
  }
}

function parseJsonResponse(payload: any, options: StreamOptions): StreamResult {
  const choice = payload?.choices?.[0];
  const message = choice?.message ?? {};
  const rawContent = typeof message.content === "string" ? message.content : "";
  const rawReasoning = typeof message.reasoning_content === "string" ? message.reasoning_content : "";
  if (rawContent) options.onContent?.(rawContent);
  if (rawReasoning) options.onReasoning?.(rawReasoning);

  const content = stripDSML(rawContent);
  const reasoning = stripDSML(rawReasoning);

  const toolCalls: ToolCall[] = [];
  let dsmlTags = content.tags + reasoning.tags;
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      const name = stripDSML(String(call.function?.name ?? ""));
      const args = stripDSML(String(call.function?.arguments ?? ""));
      dsmlTags += name.tags + args.tags;
      toolCalls.push({
        id: typeof call.id === "string" ? call.id : `call_${toolCalls.length}`,
        type: "function",
        function: {
          name: name.text,
          arguments: args.text,
        },
      });
    }
  }

  return {
    content: content.text,
    reasoning: reasoning.text,
    toolCalls,
    usage: payload?.usage,
    dsmlTags,
  };
}

export async function streamChat(options: StreamOptions): Promise<StreamResult> {
  const { config, messages, tools, signal } = options;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

  const response = await fetch(chatEndpoint(config.providerUrl), {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: config.model,
      messages,
      tools,
      tool_choice: "auto",
      stream: true,
      temperature: 0.2,
    }),
    signal,
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Provider returned HTTP ${response.status}: ${body.slice(0, 1200)}`);
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (!contentType.includes("text/event-stream")) {
    const payload = await response.json();
    return parseJsonResponse(payload, options);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error("Provider returned no response body");

  const decoder = new TextDecoder();
  const state = {
    content: "",
    reasoning: "",
    usage: undefined as Usage | undefined,
    toolCalls: new Map<number, ToolCall>(),
    onContent: options.onContent,
    onReasoning: options.onReasoning,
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

  const content = stripDSML(state.content);
  const reasoning = stripDSML(state.reasoning);
  let dsmlTags = content.tags + reasoning.tags;

  const toolCalls = Array.from(state.toolCalls.values())
    .filter((call) => call.function.name)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((call) => {
      const name = stripDSML(call.function.name);
      const args = stripDSML(call.function.arguments);
      dsmlTags += name.tags + args.tags;
      return {
        ...call,
        function: { name: name.text, arguments: args.text },
      };
    });

  return {
    content: content.text,
    reasoning: reasoning.text,
    toolCalls,
    usage: state.usage,
    dsmlTags,
  };
}
