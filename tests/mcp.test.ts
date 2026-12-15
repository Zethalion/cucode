import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  callMcpTool,
  closeMcpConnection,
  connectMcpServer,
  isMcpToolName,
  mcpEndpoint,
  mcpToolDefinitions,
  mcpToolName,
  type McpConnection,
  type McpServerConfig,
} from "../src/mcp";

// --- naming -------------------------------------------------------------------

describe("mcpToolName", () => {
  test("prefixes and sanitizes", () => {
    expect(mcpToolName("files", "read")).toBe("mcp_files_read");
    expect(mcpToolName("my server", "do.it!")).toBe("mcp_my_server_do_it_");
  });

  test("stays within the 64-char provider limit", () => {
    const name = mcpToolName("s".repeat(40), "t".repeat(40));
    expect(name.length).toBeLessThanOrEqual(64);
    expect(name.startsWith("mcp_")).toBe(true);
  });

  test("isMcpToolName recognizes only prefixed names", () => {
    expect(isMcpToolName("mcp_files_read")).toBe(true);
    expect(isMcpToolName("read_file")).toBe(false);
  });

  test("endpoint renders both transports", () => {
    expect(mcpEndpoint({ name: "a", transport: "http", url: "http://h:1/mcp", enabled: true })).toBe("http://h:1/mcp");
    expect(
      mcpEndpoint({ name: "b", transport: "stdio", command: "node", args: ["s.js"], enabled: true }),
    ).toBe("node s.js");
  });
});

// --- shared mock protocol answers ----------------------------------------------

function answer(msg: any): any | null {
  if (msg.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mock", version: "1" },
      },
    };
  }
  if (msg.method === "notifications/initialized") return null; // notification
  if (msg.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "echo",
            description: "echo the text back",
            inputSchema: { type: "object", properties: { text: { type: "string" } } },
          },
        ],
      },
    };
  }
  if (msg.method === "tools/call") {
    const text = msg.params?.arguments?.text ?? "";
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: { content: [{ type: "text", text: `echo:${text}` }] },
    };
  }
  return msg.id !== undefined ? { jsonrpc: "2.0", id: msg.id, error: { code: -1, message: "nope" } } : null;
}

// --- http (streamable) transport -------------------------------------------------

describe("mcp over http", () => {
  const server = Bun.serve({
    port: 43291,
    async fetch(req) {
      const msg = await req.json().catch(() => null);
      if (!msg) return new Response("bad json", { status: 400 });
      const reply = answer(msg);
      if (reply === null) return new Response("", { status: 202 });
      // Answer in SSE form to exercise that parse path too.
      const sse = `event: message\ndata: ${JSON.stringify(reply)}\n\n`;
      return new Response(sse, {
        headers: {
          "content-type": "text/event-stream",
          "mcp-session-id": "sess-42",
        },
      });
    },
  });

  test("connect, list tools and call one over SSE", async () => {
    const conn = await connectMcpServer({
      name: "web",
      transport: "http",
      url: `http://127.0.0.1:${server.port}/`,
      enabled: true,
    });
    expect(conn.status).toBe("connected");
    expect(conn.error).toBe("");
    expect(conn.tools.map((t) => t.name)).toEqual(["mcp_web_echo"]);
    expect(conn.sessionId).toBe("sess-42");
    const defs = mcpToolDefinitions(conn);
    expect(defs[0].function.description).toBe("echo the text back");

    const conns = new Map<string, McpConnection>([[conn.config.name, conn]]);
    const out = await callMcpTool(conns, "mcp_web_echo", JSON.stringify({ text: "hi" }));
    expect(out).toBe("echo:hi");

    // Unknown names throw instead of hanging.
    expect(await callMcpTool(conns, "mcp_web_missing", "{}").catch((e) => (e as Error).message)).toContain(
      "unknown MCP tool",
    );
    closeMcpConnection(conn);
    server.stop(true);
  });

  test("an unreachable endpoint fails cleanly", async () => {
    const conn = await connectMcpServer({
      name: "down",
      transport: "http",
      url: "http://127.0.0.1:1/nope",
      enabled: true,
    });
    expect(conn.status).toBe("failed");
    expect(conn.error.length).toBeGreaterThan(0);
    expect(conn.tools).toEqual([]);
  });
});

// --- stdio transport --------------------------------------------------------------

describe("mcp over stdio", () => {
  const dir = mkdtempSync(join(tmpdir(), "cucode-mcp-stdio-"));
  const script = join(dir, "server.ts");
  writeFileSync(
    script,
    `
const rl = require("readline").createInterface({ input: process.stdin });
rl.on("line", (line: string) => {
  let msg: any;
  try { msg = JSON.parse(line); } catch { return; }
  const send = (m: any) => process.stdout.write(JSON.stringify(m) + "\\n");
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "stdio-mock", version: "1" } } });
  } else if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "echo", inputSchema: { type: "object" } }] } });
  } else if (msg.method === "tools/call") {
    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo:" + (msg.params?.arguments?.text ?? "") }] } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
`,
  );

  test("spawn, handshake and call a tool", async () => {
    const config: McpServerConfig = {
      name: "local",
      transport: "stdio",
      command: process.execPath, // the bun running the test spawns another bun
      args: [script],
      enabled: true,
    };
    const conn = await connectMcpServer(config);
    expect(conn.status).toBe("connected");
    expect(conn.tools.map((t) => t.name)).toEqual(["mcp_local_echo"]);
    const conns = new Map<string, McpConnection>([[config.name, conn]]);
    expect(await callMcpTool(conns, "mcp_local_echo", '{"text":"yo"}')).toBe("echo:yo");
    // Closing kills the child: the process exits on its own.
    let exited = false;
    const exitP = conn.proc?.exited.then(() => {
      exited = true;
    });
    closeMcpConnection(conn);
    await Promise.race([exitP, new Promise((r) => setTimeout(r, 3000))]);
    expect(exited).toBe(true);
  });

  test("a command that cannot spawn fails cleanly", async () => {
    const conn = await connectMcpServer({
      name: "broken",
      transport: "stdio",
      command: "definitely-not-a-real-binary-xyz",
      enabled: true,
    });
    // Either the spawn throws (failed) or the handshake times out; accept
    // failed, but never a hang past the call itself.
    expect(["failed", "connecting"]).toContain(conn.status);
  });
});
