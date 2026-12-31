// Agent Client Protocol (ACP) stdio agent.
//
// ACP is the editor-facing protocol; MCP remains the agent-facing tool
// protocol. This module deliberately uses the provider/tool/session modules
// directly instead of the TUI turn loop, so stdout contains only newline
// delimited JSON-RPC messages.

import { createInterface } from "node:readline";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";
import { appVersion } from "../about";
import {
  estimateContextTokens,
  fitMessagesToWindow,
  parseContextOverflow,
  streamChat,
  systemMessage,
  type ChatMessage,
  type StreamResult,
  type ToolCall,
} from "../api";
import { loadConfig, mcpToolEnabled, type Config } from "../config";
import {
  callMcpTool,
  closeMcpConnection,
  connectMcpServer,
  isMcpToolName,
  mcpToolDefinitions,
  type McpConnection,
  type McpServerConfig,
} from "../mcp";
import { createSession, readSessionById, saveSession, type SessionRecord } from "../session";
import {
  enabledToolDefinitions,
  readFileForPrompt,
  runTool,
  type OutsideAnswer,
  type OutsidePolicy,
} from "../tools";
import type { Entry } from "../ui";
import { pluginToolDefinitions } from "../surfaces";
import type { AgentMode } from "../mode";

const ACP_PROTOCOL_VERSION = 1;

type RequestId = string | number;
type JsonObject = Record<string, any>;

export class AcpError extends Error {
  constructor(public readonly code: number, message: string) {
    super(message);
    this.name = "AcpError";
  }
}

class AcpCancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "AcpCancelledError";
  }
}

export interface AcpSessionStore {
  load(id: string): SessionRecord | null;
  save(record: SessionRecord): void;
}

export interface AcpServerOptions {
  input?: Readable;
  output?: (chunk: string) => unknown;
  config?: Config;
  store?: AcpSessionStore;
  streamChat?: typeof streamChat;
  runTool?: typeof runTool;
  connectMcpServer?: typeof connectMcpServer;
  callMcpTool?: typeof callMcpTool;
}

interface AcpSession {
  id: string;
  cwd: string;
  record: SessionRecord;
  controller: AbortController | null;
  mcp: Map<string, McpConnection>;
  grants: string[];
  busy: boolean;
  nextMessage: number;
}

interface PendingClientRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  sessionId?: string;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const cloneRecord = (record: SessionRecord): SessionRecord => {
  const copy = JSON.parse(JSON.stringify(record)) as SessionRecord;
  copy.entries ??= [];
  copy.history ??= [];
  copy.queue ??= [];
  return copy;
};

/** A small, dependency-injectable ACP agent server. */
export class AcpServer {
  private readonly config: Config;
  private readonly store: AcpSessionStore;
  private readonly output: (chunk: string) => unknown;
  private readonly chat: typeof streamChat;
  private readonly toolRunner: typeof runTool;
  private readonly mcpConnector: typeof connectMcpServer;
  private readonly mcpCaller: typeof callMcpTool;
  private readonly sessions = new Map<string, AcpSession>();
  private readonly pending = new Map<RequestId, PendingClientRequest>();
  private nextRequestId = 1;
  private nextPermissionId = 1;
  private initialized = false;
  private closed = false;

  constructor(options: AcpServerOptions = {}) {
    this.config = options.config ?? loadConfig();
    this.store = options.store ?? { load: readSessionById, save: saveSession };
    this.output = options.output ?? ((chunk) => process.stdout.write(chunk));
    this.chat = options.streamChat ?? streamChat;
    this.toolRunner = options.runTool ?? runTool;
    this.mcpConnector = options.connectMcpServer ?? connectMcpServer;
    this.mcpCaller = options.callMcpTool ?? callMcpTool;
  }

  /** Handle one newline-delimited JSON-RPC message. */
  async handleLine(line: string): Promise<void> {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    await this.handleMessage(message);
  }

  /** Handle an already parsed message; public to make protocol tests small. */
  async handleMessage(message: unknown): Promise<void> {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      this.write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      return;
    }
    const msg = message as JsonObject;
    // A response to an agent-initiated request has an id but no method.
    if (msg.id !== undefined && typeof msg.method !== "string") {
      this.handleResponse(msg);
      return;
    }
    if (typeof msg.method !== "string") {
      if (msg.id !== undefined) {
        this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "Invalid Request" } });
      }
      return;
    }
    const notification = msg.id === undefined;
    try {
      const result = await this.dispatch(msg.method, (msg.params ?? {}) as JsonObject);
      if (!notification) this.write({ jsonrpc: "2.0", id: msg.id, result: result ?? {} });
    } catch (error) {
      if (!notification) {
        this.write({ jsonrpc: "2.0", id: msg.id, error: this.errorObject(error) });
      } else {
        this.log(`ACP notification ${msg.method} failed: ${errorMessage(error)}`);
      }
    }
  }

  /** Stop all sessions and their MCP children. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const session of this.sessions.values()) {
      session.controller?.abort();
      this.closeMcp(session);
      this.persist(session);
    }
    this.sessions.clear();
    for (const [id, request] of this.pending) {
      this.pending.delete(id);
      request.resolve({ outcome: { outcome: "cancelled" } });
    }
  }

  private async dispatch(method: string, params: JsonObject): Promise<any> {
    if (!this.initialized && method !== "initialize") {
      throw new AcpError(-32002, "Server not initialized");
    }
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "session/new":
        return await this.newSession(params);
      case "session/load":
        return await this.loadSession(params, true);
      case "session/resume":
        return await this.loadSession(params, false);
      case "session/prompt":
        return await this.prompt(params);
      case "session/cancel":
        this.cancelSession(String(params.sessionId ?? ""));
        return {};
      case "session/close": {
        const session = this.requireSession(String(params.sessionId ?? ""));
        this.closeSession(session);
        return {};
      }
      default:
        throw new AcpError(-32601, `Method not found: ${method}`);
    }
  }

  private initialize(params: JsonObject): JsonObject {
    if (Number(params.protocolVersion) !== ACP_PROTOCOL_VERSION) {
      throw new AcpError(-32602, `Unsupported ACP protocol version: ${String(params.protocolVersion)}`);
    }
    this.initialized = true;
    return {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true, sse: false },
        sessionCapabilities: { close: {}, resume: {}, systemPrompt: { mode: { override: {} } } },
      },
      agentInfo: { name: "cucode", version: appVersion() },
      authMethods: [],
    };
  }

  private async newSession(params: JsonObject): Promise<JsonObject> {
    const cwd = this.requireCwd(params.cwd);
    const meta = createSession();
    const record: SessionRecord = {
      ...meta,
      model: this.config.model,
      providerUrl: this.config.providerUrl,
      tokensUsed: 0,
      messages: [systemMessage(this.systemPromptFor(params.systemPrompt, this.config.systemPrompt))],
      entries: [],
      history: [],
      queue: [],
      mode: "build",
    };
    const session = this.makeSession(record, cwd);
    this.sessions.set(session.id, session);
    try {
      await this.connectServers(session, params.mcpServers);
      this.persist(session);
      return { sessionId: session.id };
    } catch (error) {
      this.sessions.delete(session.id);
      this.closeMcp(session);
      throw error;
    }
  }

  private async loadSession(params: JsonObject, replay: boolean): Promise<JsonObject> {
    const id = String(params.sessionId ?? "");
    const saved = this.store.load(id);
    if (!saved) throw new AcpError(-32602, `Unknown session: ${id}`);
    const cwd = this.requireCwd(params.cwd);
    const existing = this.sessions.get(id);
    if (existing) this.closeSession(existing);
    const record = cloneRecord(saved);
    if (!record.messages.length) {
      record.messages = [systemMessage(this.config.systemPrompt)];
    }
    if (params.systemPrompt) {
      record.messages[0] = systemMessage(
        this.systemPromptFor(params.systemPrompt, this.config.systemPrompt),
      );
    }
    const session = this.makeSession(record, cwd);
    this.sessions.set(session.id, session);
    try {
      await this.connectServers(session, params.mcpServers);
      if (replay) await this.replay(session);
      return {};
    } catch (error) {
      this.sessions.delete(session.id);
      this.closeMcp(session);
      throw error;
    }
  }

  private makeSession(record: SessionRecord, cwd: string): AcpSession {
    return {
      id: record.id,
      cwd,
      record,
      controller: null,
      mcp: new Map(),
      grants: [],
      busy: false,
      nextMessage: 0,
    };
  }

  private requireCwd(value: unknown): string {
    if (typeof value !== "string" || !isAbsolute(value)) {
      throw new AcpError(-32602, "session cwd must be an absolute path");
    }
    return value;
  }

  private requireSession(id: string): AcpSession {
    const session = this.sessions.get(id);
    if (!session) throw new AcpError(-32602, `Unknown session: ${id}`);
    return session;
  }

  private systemPromptFor(value: unknown, fallback: string): string {
    if (value === undefined || value === null) return fallback;
    const prompt = value as JsonObject;
    if (prompt.mode !== "append" && prompt.mode !== "override") {
      throw new AcpError(-32602, `Unsupported system prompt mode: ${String(prompt.mode)}`);
    }
    if (!Array.isArray(prompt.content) || !prompt.content.length) {
      throw new AcpError(-32602, "system prompt content must be a non-empty array");
    }
    const text = prompt.content.map((block: any) => {
      if (block?.type !== "text") throw new AcpError(-32602, "system prompt only supports text content");
      return String(block.text ?? "");
    }).join("\n");
    if (!text.trim()) throw new AcpError(-32602, "system prompt content is empty");
    return prompt.mode === "append" ? `${fallback}\n\n${text}` : text;
  }

  private async prompt(params: JsonObject): Promise<JsonObject> {
    const session = this.requireSession(String(params.sessionId ?? ""));
    if (session.busy) throw new AcpError(-32600, "A prompt is already running for this session");
    const message = this.promptMessage(session, params.prompt);
    const stopReason = await this.executePrompt(session, message);
    return { stopReason };
  }

  private promptMessage(session: AcpSession, value: unknown): ChatMessage {
    if (!Array.isArray(value) || !value.length) {
      throw new AcpError(-32602, "session/prompt requires a non-empty prompt array");
    }
    const parts: string[] = [];
    const images: string[] = [];
    for (const raw of value) {
      const block = raw as JsonObject;
      switch (block?.type) {
        case "text":
          parts.push(String(block.text ?? ""));
          break;
        case "resource_link": {
          const uri = String(block.uri ?? "");
          parts.push(`[resource: ${uri}]`);
          if (uri.startsWith("file:")) {
            try {
              parts.push(readFileForPrompt(fileURLToPath(uri), this.config, session.cwd));
            } catch (error) {
              parts.push(`Could not read resource: ${errorMessage(error)}`);
            }
          }
          break;
        }
        case "resource": {
          const resource = block.resource as JsonObject | undefined;
          const uri = String(resource?.uri ?? "unknown");
          parts.push(`[resource: ${uri}]${resource?.text !== undefined ? `\n${String(resource.text)}` : ""}`);
          break;
        }
        case "image": {
          const mimeType = String(block.mimeType ?? "image/png");
          const data = String(block.data ?? "");
          if (data) images.push(`data:${mimeType};base64,${data}`);
          parts.push(`[image: ${String(block.uri ?? mimeType)}]`);
          break;
        }
        default:
          parts.push(`[${String(block?.type ?? "unknown")} content]`);
      }
    }
    const content = parts.filter((part) => part.length > 0).join("\n\n");
    if (!content && !images.length) throw new AcpError(-32602, "session/prompt contains no content");
    return { role: "user", content, ...(images.length ? { images } : {}) };
  }

  private async executePrompt(session: AcpSession, userMessage: ChatMessage): Promise<string> {
    session.busy = true;
    const controller = new AbortController();
    session.controller = controller;
    session.record.messages.push(userMessage);
    session.record.history.push(userMessage.content);
    this.addEntry(session, { kind: "user", text: userMessage.content });
    this.persist(session);

    let steps = 0;
    let toolCallCount = 0;
    let stopReason = "end_turn";
    let partialContent = "";
    let partialReasoning = "";
    const showReasoning = this.config.showReasoning;
    const repeatCounts = new Map<string, number>();
    const savePartial = (): void => {
      if (!partialContent && !partialReasoning) return;
      session.record.messages.push({
        role: "assistant",
        content: partialContent,
        reasoning_content: partialReasoning || undefined,
      });
      const visibleText = partialContent || (showReasoning ? partialReasoning : "");
      if (visibleText) this.addEntry(session, { kind: "assistant", text: visibleText });
      partialContent = "";
      partialReasoning = "";
    };

    try {
      const limit = this.config.maxSteps <= 0 ? Infinity : this.config.maxSteps;
      while (steps < limit) {
        if (controller.signal.aborted) return "cancelled";
        const tools = this.toolDefinitions(session);
        const messageId = `${session.id}:agent:${++session.nextMessage}`;
        let result: StreamResult;
        for (let fit = 0; ; fit += 1) {
          try {
            result = await this.chat({
              config: this.config,
              messages: session.record.messages,
              tools,
              signal: controller.signal,
              onContent: (chunk) => {
                partialContent += chunk;
                this.sendUpdate(session, {
                  sessionUpdate: "agent_message_chunk",
                  messageId,
                  content: { type: "text", text: chunk },
                });
              },
              onReasoning: (chunk) => {
                partialReasoning += chunk;
                if (!showReasoning) return;
                this.sendUpdate(session, {
                  sessionUpdate: "agent_thought_chunk",
                  messageId,
                  content: { type: "text", text: chunk },
                });
              },
            });
            break;
          } catch (error) {
            const overflow = parseContextOverflow(errorMessage(error));
            if (!overflow || fit >= 2 || controller.signal.aborted) throw error;
            session.record.messages = fitMessagesToWindow(
              session.record.messages,
              overflow,
              estimateContextTokens(session.record.messages),
              this.config.maxContext,
            );
          }
        }
        if (controller.signal.aborted) {
          savePartial();
          return "cancelled";
        }

        const assistant: ChatMessage = {
          role: "assistant",
          content: result.content,
          reasoning_content: result.reasoning || undefined,
          tool_calls: result.toolCalls.length ? result.toolCalls : undefined,
        };
        session.record.messages.push(assistant);
        this.addEntry(session, { kind: "assistant", text: result.content || (showReasoning ? result.reasoning : "") });
        partialContent = "";
        partialReasoning = "";

        if (!result.toolCalls.length) {
          return result.finishReason === "length" ? "max_tokens" : "end_turn";
        }

        let stopped = false;
        for (const call of result.toolCalls) {
          if (controller.signal.aborted) {
            stopped = true;
            break;
          }
          if (this.config.maxToolCalls > 0 && toolCallCount >= this.config.maxToolCalls) {
            stopReason = "max_turn_requests";
            stopped = true;
            break;
          }
          const args = call.function.arguments || "{}";
          const signature = `${call.function.name}\u0000${args}`;
          const repeats = (repeatCounts.get(signature) ?? 0) + 1;
          repeatCounts.set(signature, repeats);
          this.emitToolCall(session, call, "pending");
          this.emitToolCall(session, call, "in_progress");
          let output: string;
          try {
            if (repeats > this.config.maxRepeatedCalls) {
              output = `Tool error: repeated tool call ${call.function.name} already ran ${repeats - 1} times.`;
            } else {
              output = await this.executeTool(session, call, args, controller);
            }
          } catch (error) {
            if (controller.signal.aborted || error instanceof AcpCancelledError) throw error;
            output = `Tool error: ${errorMessage(error)}`;
          }
          toolCallCount += 1;
          const failed = output.startsWith("Tool error:") || output.startsWith("tool error:");
          this.emitToolUpdate(session, call, failed ? "failed" : "completed", output);
          session.record.messages.push({
            role: "tool",
            content: output,
            tool_call_id: call.id,
            name: call.function.name,
          });
          this.addEntry(session, { kind: "tool", text: output, toolName: call.function.name });
          this.persist(session);
        }
        if (controller.signal.aborted) {
          savePartial();
          return "cancelled";
        }
        if (stopped) break;
        steps += 1;
      }
      if (this.config.maxSteps > 0 && steps >= this.config.maxSteps) return "max_turn_requests";
      return stopReason;
    } catch (error) {
      if (controller.signal.aborted || error instanceof AcpCancelledError) {
        savePartial();
        return "cancelled";
      }
      savePartial();
      throw new AcpError(-32603, errorMessage(error));
    } finally {
      session.busy = false;
      session.controller = null;
      this.persist(session);
    }
  }

  private toolDefinitions(session: AcpSession): any[] {
    if (session.record.cucodeMode === "chat") return [];
    const mode: AgentMode = session.record.mode === "plan" ? "plan" : "build";
    const cucodeMode = session.record.cucodeMode === "chat" ? "chat" : "code";
    const builtin = enabledToolDefinitions(this.config, mode);
    const plugin = pluginToolDefinitions(cucodeMode, {
      config: this.config,
      cwd: session.cwd,
      mode,
      cucodeMode,
    });
    const external = [...session.mcp.values()]
      .flatMap((connection) => mcpToolDefinitions(connection))
      .filter((tool) => mcpToolEnabled(this.config, tool.function.name));
    return [...builtin, ...plugin, ...external];
  }

  private async executeTool(
    session: AcpSession,
    call: ToolCall,
    args: string,
    controller: AbortController,
  ): Promise<string> {
    const name = call.function.name;
    const cucodeMode = session.record.cucodeMode === "chat" ? "chat" : "code";
    if (cucodeMode === "chat") {
      return `Tool "${name}" is unavailable in chat mode; chat mode has no tools.`;
    }
    if (isMcpToolName(name)) {
      if (!mcpToolEnabled(this.config, name)) {
        return `Tool "${name}" is switched off in cucode's settings, so it is unavailable this session.`;
      }
      return await this.mcpCaller(session.mcp, name, args);
    }

    const mode: AgentMode = session.record.mode === "plan" ? "plan" : "build";
    if (name === "shell" && this.config.shellMode === "confirm") {
      let command = "";
      try { command = String(JSON.parse(args).command ?? ""); } catch { /* runTool reports bad JSON */ }
      const decision = await this.requestPermission(session, {
        toolCallId: call.id,
        title: `shell ${command}`,
        name,
        kind: "execute",
        status: "pending",
      }, [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ]);
      if (decision.cancelled || controller.signal.aborted) throw new AcpCancelledError();
      if (decision.optionId !== "allow_once") return "Tool error: The user declined this shell command.";
    }

    const outside: OutsidePolicy = {
      grants: session.grants,
      ask: async (request) => {
        const decision = await this.requestPermission(session, {
          toolCallId: `outside-${call.id}-${this.nextPermissionId++}`,
          title: `${request.tool}: ${request.path}`,
          name: request.tool,
          kind: "edit",
          status: "pending",
          locations: [{ path: request.path }],
        }, [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Allow this directory", kind: "allow_always" },
          { optionId: "reject_once", name: "Reject", kind: "reject_once" },
        ]);
        if (decision.cancelled) throw new AcpCancelledError();
        if (decision.optionId === "allow_once") return "once" as OutsideAnswer;
        if (decision.optionId === "allow_always") return "always" as OutsideAnswer;
        return "deny" as OutsideAnswer;
      },
      grant: (dir) => {
        if (!session.grants.includes(dir)) session.grants.push(dir);
      },
    };
    return await this.toolRunner(
      name,
      args,
      this.config,
      session.cwd,
      undefined,
      outside,
      mode,
      (question, options) => this.askUser(session, call.id, question, options),
      cucodeMode,
    );
  }

  private async askUser(
    session: AcpSession,
    callId: string,
    question: string,
    options: string[],
  ): Promise<string | null> {
    const decision = await this.requestPermission(session, {
      toolCallId: `ask-${callId}-${this.nextPermissionId++}`,
      title: question,
      kind: "other",
      status: "pending",
    }, options.map((name, index) => ({ optionId: String(index), name, kind: "allow_once" as const })));
    if (decision.cancelled || decision.optionId === null) return null;
    return options[Number(decision.optionId)] ?? null;
  }

  private async requestPermission(
    session: AcpSession,
    toolCall: JsonObject,
    options: JsonObject[],
  ): Promise<{ cancelled: boolean; optionId: string | null }> {
    const result = await this.requestClient("session/request_permission", {
      sessionId: session.id,
      toolCall,
      options,
    }, session.id) as JsonObject;
    const outcome = result?.outcome;
    if (outcome?.outcome === "cancelled") return { cancelled: true, optionId: null };
    if (outcome?.outcome === "selected") {
      return { cancelled: false, optionId: String(outcome.optionId) };
    }
    return { cancelled: false, optionId: null };
  }

  private requestClient(method: string, params: JsonObject, sessionId?: string): Promise<any> {
    const id = `acp-${this.nextRequestId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, sessionId });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private handleResponse(message: JsonObject): void {
    const id = message.id as RequestId;
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    if (message.error) {
      const error = message.error as JsonObject;
      request.reject(new AcpError(Number(error.code ?? -32603), String(error.message ?? "Client request failed")));
    } else {
      request.resolve(message.result);
    }
  }

  private cancelSession(id: string): void {
    const session = this.sessions.get(id);
    session?.controller?.abort();
    for (const [requestId, request] of this.pending) {
      if (request.sessionId !== id) continue;
      this.pending.delete(requestId);
      request.resolve({ outcome: { outcome: "cancelled" } });
    }
  }

  private closeSession(session: AcpSession): void {
    this.cancelSession(session.id);
    this.closeMcp(session);
    this.persist(session);
    this.sessions.delete(session.id);
  }

  private async connectServers(session: AcpSession, value: unknown): Promise<void> {
    const raw = Array.isArray(value)
      ? value
      : Array.isArray(this.config.mcpServers)
        ? this.config.mcpServers
        : [];
    for (const item of raw) {
      const config = this.mcpConfig(item, session.cwd);
      if (!config.enabled) continue;
      if (session.mcp.has(config.name)) throw new AcpError(-32602, `Duplicate MCP server: ${config.name}`);
      const connection = await this.mcpConnector(config);
      if (connection.status !== "connected") {
        throw new AcpError(-32603, `MCP server "${config.name}" failed: ${connection.error || connection.status}`);
      }
      session.mcp.set(config.name, connection);
    }
  }

  private mcpConfig(value: unknown, cwd: string): McpServerConfig {
    if (!value || typeof value !== "object") throw new AcpError(-32602, "Invalid MCP server entry");
    const raw = value as JsonObject;
    const name = String(raw.name ?? "").trim();
    if (!name) throw new AcpError(-32602, "MCP server needs a name");
    const transport = raw.transport ?? raw.type ?? "stdio";
    const enabled = raw.enabled !== false;
    if (transport === "stdio") {
      const command = String(raw.command ?? "").trim();
      if (!command) throw new AcpError(-32602, `MCP server "${name}" needs a command`);
      const env = Array.isArray(raw.env)
        ? Object.fromEntries(raw.env.map((entry: any) => [String(entry.name), String(entry.value ?? "")]))
        : raw.env && typeof raw.env === "object" ? raw.env : undefined;
      return {
        name,
        transport: "stdio",
        command,
        args: Array.isArray(raw.args) ? raw.args.map(String) : [],
        env,
        cwd,
        enabled,
      };
    }
    if (transport === "http") {
      const url = String(raw.url ?? "").trim();
      if (!url) throw new AcpError(-32602, `MCP server "${name}" needs a url`);
      const headers = Array.isArray(raw.headers)
        ? Object.fromEntries(raw.headers.map((entry: any) => [String(entry.name), String(entry.value ?? "")]))
        : raw.headers && typeof raw.headers === "object" ? raw.headers : undefined;
      return { name, transport: "http", url, headers, cwd, enabled };
    }
    throw new AcpError(-32602, `Unsupported MCP transport: ${String(transport)}`);
  }

  private closeMcp(session: AcpSession): void {
    for (const connection of session.mcp.values()) closeMcpConnection(connection);
    session.mcp.clear();
  }

  private async replay(session: AcpSession): Promise<void> {
    for (let index = 0; index < session.record.messages.length; index += 1) {
      const message = session.record.messages[index];
      const messageId = `${session.id}:replay:${index}`;
      if (this.config.showReasoning && message.reasoning_content) {
        this.sendUpdate(session, {
          sessionUpdate: "agent_thought_chunk",
          messageId,
          content: { type: "text", text: message.reasoning_content },
        });
      }
      if ((message.role === "user" || message.role === "assistant") && message.content) {
        this.sendUpdate(session, {
          sessionUpdate: message.role === "user" ? "user_message_chunk" : "agent_message_chunk",
          messageId,
          content: { type: "text", text: message.content },
        });
      }
      for (const call of message.tool_calls ?? []) {
        this.sendUpdate(session, {
          sessionUpdate: "tool_call",
          toolCallId: call.id,
          title: call.function.name,
          name: call.function.name,
          kind: toolKind(call.function.name),
          status: "completed",
        });
      }
      if (message.role === "tool") {
        this.sendUpdate(session, {
          sessionUpdate: "tool_call_update",
          toolCallId: message.tool_call_id ?? "unknown",
          status: "completed",
          content: [{ type: "text", text: message.content }],
        });
      }
    }
  }

  private emitToolCall(session: AcpSession, call: ToolCall, status: "pending" | "in_progress"): void {
    this.sendUpdate(session, {
      sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update",
      toolCallId: call.id,
      title: call.function.name,
      name: call.function.name,
      kind: toolKind(call.function.name),
      status,
      ...(status === "pending" ? { rawInput: call.function.arguments } : {}),
    });
  }

  private emitToolUpdate(
    session: AcpSession,
    call: ToolCall,
    status: "completed" | "failed",
    output: string,
  ): void {
    this.sendUpdate(session, {
      sessionUpdate: "tool_call_update",
      toolCallId: call.id,
      status,
      content: [{ type: "text", text: output }],
      rawOutput: output,
    });
  }

  private sendUpdate(session: AcpSession, update: JsonObject): void {
    if (this.sessions.get(session.id) !== session) return;
    this.write({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: session.id, update },
    });
  }

  private addEntry(session: AcpSession, entry: Entry): void {
    entry.t ??= Date.now();
    session.record.entries.push(entry);
  }

  private persist(session: AcpSession): void {
    session.record.updatedAt = new Date().toISOString();
    session.record.model = this.config.model;
    session.record.providerUrl = this.config.providerUrl;
    session.record.tokensUsed = estimateContextTokens(session.record.messages);
    try {
      this.store.save(session.record);
    } catch (error) {
      this.log(`Could not save ACP session ${session.id}: ${errorMessage(error)}`);
    }
  }

  private errorObject(error: unknown): JsonObject {
    if (error instanceof AcpError) return { code: error.code, message: error.message };
    return { code: -32603, message: errorMessage(error) };
  }

  private write(message: unknown): void {
    try {
      this.output(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.log(`Could not write ACP message: ${errorMessage(error)}`);
    }
  }

  private log(message: string): void {
    try { process.stderr.write(`cucode acp: ${message}\n`); } catch { /* stderr may be closed */ }
  }
}

function toolKind(name: string): string {
  if (name === "read_file" || name === "glob" || name === "grep") return name === "read_file" ? "read" : "search";
  if (name === "write_file" || name === "edit_file") return "edit";
  if (name === "shell") return "execute";
  return "other";
}

/** Start the newline-delimited stdio transport used by `cucode acp`. */
export function startAcpServer(options: AcpServerOptions = {}): AcpServer {
  const server = new AcpServer(options);
  const lines = createInterface({ input: options.input ?? process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => { void server.handleLine(line); });
  lines.on("close", () => server.close());
  return server;
}
