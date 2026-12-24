/**
 * Minimal MCP (Model Context Protocol) client.
 *
 * Connects to external tool servers over the two transports that matter
 * from a terminal harness:
 * - stdio: the server is spawned as a subprocess and speaks
 *   newline-delimited JSON-RPC on its stdin/stdout.
 * - http(s): streamable HTTP — every message is POSTed to the endpoint,
 *   which answers with a JSON body or an SSE stream; the Mcp-Session-Id
 *   issued by initialize is echoed back on later requests.
 *
 * A connected server contributes its tools to the model's tool list under
 * mcp_<server>_<tool> names; callMcpTool routes those calls back over the
 * wire. Deliberately dependency-free (no config import): main.ts owns the
 * connection map and feeds it here.
 */

export interface McpServerConfig {
  name: string;
  transport: "stdio" | "http";
  /** stdio: program to spawn... */
  command?: string;
  /** stdio: ... and its arguments. */
  args?: string[];
  /** http(s): the MCP endpoint URL. */
  url?: string;
  /** http(s): extra request headers (auth tokens and the like). */
  headers?: Record<string, string>;
  /** ACP sessions can supply their own workspace and environment. */
  cwd?: string;
  env?: Record<string, string>;
  enabled: boolean;
}

export type McpStatus = "off" | "connecting" | "connected" | "failed";

/** One tool a connected server contributed, already renamed for the model. */
export interface McpTool {
  /** Prefixed name the model sees (mcp_<server>_<tool>). */
  name: string;
  server: string;
  tool: string;
  description: string;
  inputSchema: unknown;
}

export interface McpConnection {
  config: McpServerConfig;
  status: McpStatus;
  error: string;
  tools: McpTool[];
  /** stdio: the spawned server process. */
  proc?: any;
  /** http: session id issued by initialize. */
  sessionId?: string;
  nextId: number;
  pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>;
}

/** The protocol revision we ask servers to speak. */
const PROTOCOL_VERSION = "2025-03-26";
const HANDSHAKE_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 120_000;

/** Model-visible name for one server tool: mcp_<server>_<tool>, sanitized. */
export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
  const full = `mcp_${clean(server)}_${clean(tool)}`;
  return full.length <= 64 ? full : full.slice(0, 64);
}

/** True for names this module hands out, used to route tool calls. */
export function isMcpToolName(name: string): boolean {
  return name.startsWith("mcp_");
}

/** Human-readable endpoint for status lines and menu hints. */
export function mcpEndpoint(c: McpServerConfig): string {
  if (c.transport === "http") return c.url ?? "(no url)";
  return [c.command ?? "(no command)", ...(c.args ?? [])].join(" ");
}

function dispatch(conn: McpConnection, msg: any): void {
  // Notifications and server-initiated requests carry a method: ignore.
  if (!msg || typeof msg !== "object" || msg.method !== undefined) return;
  const p = conn.pending.get(msg.id);
  if (!p) return;
  conn.pending.delete(msg.id);
  if (msg.error) p.reject(new Error(String(msg.error?.message ?? "MCP error")));
  else p.resolve(msg.result);
}

/** stdio: read the server's stdout line by line and settle pending calls. */
async function readStdio(conn: McpConnection): Promise<void> {
  let buf = "";
  try {
    for await (const chunk of conn.proc?.stdout ?? []) {
      buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          dispatch(conn, JSON.parse(line));
        } catch {
          // Non-JSON noise on stdout: skip it.
        }
      }
    }
  } catch {
    // Stream broke: fall through and fail everything pending.
  }
  for (const p of conn.pending.values()) p.reject(new Error("MCP server closed the connection"));
  conn.pending.clear();
}

function stdioRoundtrip(
  conn: McpConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = ++conn.nextId;
    const timer = setTimeout(() => {
      conn.pending.delete(id);
      reject(new Error(`MCP request "${method}" timed out`));
    }, timeoutMs);
    timer.unref?.();
    conn.pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    const msg = { jsonrpc: "2.0", id, method, params };
    try {
      conn.proc?.stdin?.write(JSON.stringify(msg) + "\n");
    } catch (error) {
      clearTimeout(timer);
      conn.pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function httpHeaders(conn: McpConnection): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(conn.config.headers ?? {}),
    ...(conn.sessionId ? { "mcp-session-id": conn.sessionId } : {}),
  };
}

/** Pull JSON messages out of an SSE body (data: lines). */
function sseMessages(body: string): any[] {
  const out: any[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try {
        out.push(JSON.parse(line.slice(5).trim()));
      } catch {
        // Skip malformed frames.
      }
    }
  }
  return out;
}

async function httpRoundtrip(
  conn: McpConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
): Promise<any> {
  const id = ++conn.nextId;
  const res = await fetch(conn.config.url ?? "", {
    method: "POST",
    headers: httpHeaders(conn),
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const sid = res.headers.get("mcp-session-id");
  if (sid) conn.sessionId = sid;
  if (!res.ok) throw new Error(`MCP HTTP ${res.status} ${res.statusText}`);
  const body = await res.text();
  const ctype = res.headers.get("content-type") ?? "";
  if (ctype.includes("text/event-stream")) {
    for (const msg of sseMessages(body)) {
      if (msg?.id === id) {
        if (msg.error) throw new Error(String(msg.error?.message ?? "MCP error"));
        return msg.result;
      }
    }
    throw new Error(`MCP stream carried no response to "${method}"`);
  }
  let msg: any;
  try {
    msg = JSON.parse(body);
  } catch {
    throw new Error("MCP endpoint answered with invalid JSON");
  }
  if (msg.error) throw new Error(String(msg.error?.message ?? "MCP error"));
  return msg.result;
}

/** Fire a notification (no response expected). */
async function sendNotification(conn: McpConnection, method: string, params?: unknown): Promise<void> {
  if (conn.config.transport === "stdio") {
    conn.proc?.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    return;
  }
  await fetch(conn.config.url ?? "", {
    method: "POST",
    headers: httpHeaders(conn),
    body: JSON.stringify({ jsonrpc: "2.0", method, params }),
    signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
  }).catch(() => {});
}

function sendRequest(
  conn: McpConnection,
  method: string,
  params?: unknown,
  timeoutMs = HANDSHAKE_TIMEOUT_MS,
): Promise<any> {
  return conn.config.transport === "stdio"
    ? stdioRoundtrip(conn, method, params, timeoutMs)
    : httpRoundtrip(conn, method, params, timeoutMs);
}

/**
 * Open one connection: transport setup, initialize handshake, tools/list.
 * Never throws: failures land on the connection as status "failed" with the
 * error message, which the menu and /mcp show.
 */
export async function connectMcpServer(config: McpServerConfig): Promise<McpConnection> {
  const conn: McpConnection = {
    config,
    status: "connecting",
    error: "",
    tools: [],
    nextId: 0,
    pending: new Map(),
  };
  try {
    if (config.transport === "stdio") {
      if (!config.command) throw new Error("stdio server needs a command");
      conn.proc = Bun.spawn([config.command, ...(config.args ?? [])], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        cwd: config.cwd,
        env: config.env ? { ...process.env, ...config.env } : process.env,
      });
      void readStdio(conn);
    } else if (!config.url) {
      throw new Error("http server needs a url");
    }
    await sendRequest(conn, "initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "cucode", version: "0.1" },
    });
    void sendNotification(conn, "notifications/initialized", {}).catch(() => {});
    const listed = await sendRequest(conn, "tools/list", {});
    const tools = Array.isArray(listed?.tools) ? listed.tools : [];
    conn.tools = tools
      .filter((t: any) => t && typeof t.name === "string" && t.name)
      .map((t: any) => ({
        name: mcpToolName(config.name, t.name),
        server: config.name,
        tool: t.name,
        description: String(t.description ?? ""),
        inputSchema: t.inputSchema ?? { type: "object", properties: {} },
      }));
    conn.status = "connected";
  } catch (error) {
    conn.status = "failed";
    conn.error = error instanceof Error ? error.message : String(error);
    closeMcpConnection(conn);
  }
  return conn;
}

/** Tear a connection down: fail pending calls, kill a stdio server. */
export function closeMcpConnection(conn: McpConnection): void {
  for (const p of conn.pending.values()) p.reject(new Error("MCP connection closed"));
  conn.pending.clear();
  try {
    conn.proc?.kill();
  } catch {
    // already gone
  }
}

/** OpenAI-style tool definitions for one connection's tools. */
export function mcpToolDefinitions(conn: McpConnection): {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}[] {
  return conn.tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

/** Flatten a tools/call result into text for the model. */
function flattenCallResult(result: any): string {
  const parts = Array.isArray(result?.content) ? result.content : [];
  const texts = parts.map((p: any) => {
    if (p?.type === "text") return String(p.text ?? "");
    if (p?.type === "image") return "[image content returned by the MCP server]";
    if (p?.type === "resource") return `[resource: ${p?.resource?.uri ?? "?"}]`;
    return `[${p?.type ?? "content"}]`;
  });
  let joined = texts.join("\n").trim();
  if (!joined && result?.structuredContent !== undefined) {
    joined = JSON.stringify(result.structuredContent);
  }
  if (!joined) joined = "(no content)";
  return result?.isError ? `MCP tool error: ${joined}` : joined;
}

/**
 * Run one model tool call against the connection that owns the prefixed
 * name. Throws for unknown names and dead connections; main.ts turns that
 * into a Tool error message.
 */
export async function callMcpTool(
  conns: Map<string, McpConnection>,
  prefixedName: string,
  argsJson: string,
): Promise<string> {
  for (const conn of conns.values()) {
    const tool = conn.tools.find((t) => t.name === prefixedName);
    if (!tool) continue;
    if (conn.status !== "connected") {
      throw new Error(`MCP server "${conn.config.name}" is not connected (${conn.status})`);
    }
    let args: unknown = {};
    try {
      args = argsJson ? JSON.parse(argsJson) : {};
    } catch {
      // The model sent malformed arguments: pass an empty object.
    }
    const result = await sendRequest(
      conn,
      "tools/call",
      { name: tool.tool, arguments: args },
      CALL_TIMEOUT_MS,
    );
    return flattenCallResult(result);
  }
  throw new Error(`unknown MCP tool "${prefixedName}"`);
}
