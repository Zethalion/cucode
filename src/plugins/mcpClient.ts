// Built-in MCP client plugin. The wire protocol remains in mcp.ts; this module
// owns the slash command, MCP menu contribution, and connection lifecycle.

import { config as liveConfig, mcpToolEnabled, saveConfig, type Config } from "../config";
import { info } from "../main";
import { mcpToolName, type McpServerConfig } from "../mcp";
import {
  closeMcpOne,
  connectMcpAll,
  connectMcpOne,
  mcpConns,
  mcpMenuFields,
  mcpStatusLine,
} from "../menu";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "mcp-client",
  name: "MCP Client",
  version: "1.0.0",
  description: "MCP server connections, tools, commands, and menu controls.",
  builtIn: true,
  defaultEnabled: true,
} as const;

function mcpCommand(rest: string, config: Config): void {
  const usage =
    "Usage: /mcp · /mcp add <name> stdio <command> [args...] · /mcp add <name> http <url>\n" +
    "/mcp remove <name> · /mcp on|off <name> · /mcp reconnect [name]\n" +
    "/mcp tools <name> · /mcp tool <name> <tool> on|off  (per-tool switches)";
  const parts = rest.length ? rest.split(/\s+/) : [];
  const sub = (parts[0] ?? "").toLowerCase();
  if (!sub || sub === "list") {
    info(
      config.mcpServers.length
        ? config.mcpServers.map(mcpStatusLine).join("\n")
        : "No MCP connections. /mcp add <name> stdio <command> [args...] or /mcp add <name> http <url>.",
    );
    return;
  }
  if (sub === "add") {
    const name = parts[1] ?? "";
    const transport = (parts[2] ?? "").toLowerCase();
    const tail = parts.slice(3);
    if (!name || (transport !== "stdio" && transport !== "http") || !tail.length) {
      info(usage);
      return;
    }
    if (config.mcpServers.some((server) => server.name === name)) {
      info(`MCP "${name}" already exists: /mcp remove ${name} first.`);
      return;
    }
    const entry: McpServerConfig = transport === "stdio"
      ? { name, transport, command: tail[0], args: tail.slice(1), enabled: true }
      : { name, transport, url: tail[0], enabled: true };
    config.mcpServers.push(entry);
    saveConfig(config);
    connectMcpOne(entry);
    info(`MCP "${name}" added (${transport}).`);
    return;
  }
  if (sub === "remove" || sub === "rm") {
    const name = parts[1] ?? "";
    const at = config.mcpServers.findIndex((server) => server.name === name);
    if (at === -1) {
      info(`No MCP connection named "${name}".`);
      return;
    }
    config.mcpServers.splice(at, 1);
    saveConfig(config);
    closeMcpOne(name);
    info(`MCP "${name}" removed.`);
    return;
  }
  if (sub === "on" || sub === "off") {
    const name = parts[1] ?? "";
    const entry = config.mcpServers.find((server) => server.name === name);
    if (!entry) {
      info(`No MCP connection named "${name}".`);
      return;
    }
    entry.enabled = sub === "on";
    saveConfig(config);
    if (entry.enabled) connectMcpOne(entry);
    else closeMcpOne(name);
    info(`MCP "${name}" ${entry.enabled ? "enabled" : "disabled"}.`);
    return;
  }
  if (sub === "tools") {
    const name = parts[1] ?? "";
    const entry = config.mcpServers.find((server) => server.name === name);
    if (!entry) {
      info("Usage: /mcp tools <name> - the tools a server offered, and whether each is switched on.");
      return;
    }
    const conn = mcpConns.get(name);
    if (!conn || !conn.tools.length) {
      info(`MCP "${name}" is not connected (status: ${conn?.status ?? "off"}). /mcp reconnect ${name} to ask it for its tools.`);
      return;
    }
    info(
      [
        `${conn.tools.length} tool(s) from "${name}" (on/off is per tool, not per server):`,
        ...conn.tools.map((tool) =>
          `  ${mcpToolEnabled(config, tool.name) ? "on " : "off"} ${tool.tool.padEnd(24)} ${tool.description
            .split("\n")[0]
            .slice(0, 72)}`,
        ),
        "  /mcp tool <name> <tool> on|off  ·  config menu, MCP tab: tools",
      ].join("\n"),
    );
    return;
  }
  if (sub === "tool") {
    const name = parts[1] ?? "";
    const tool = parts[2] ?? "";
    const want = (parts[3] ?? "").toLowerCase();
    const entry = config.mcpServers.find((server) => server.name === name);
    if (!entry || !tool || (want !== "on" && want !== "off")) {
      info("Usage: /mcp tool <name> <tool> on|off");
      return;
    }
    const prefixed = tool.startsWith(`mcp_${name}_`) ? tool : mcpToolName(name, tool);
    config.mcpToolStates = { ...config.mcpToolStates, [prefixed]: want === "on" };
    saveConfig(config);
    info(`MCP tool "${prefixed}" ${want === "on" ? "enabled" : "disabled"}.`);
    return;
  }
  if (sub === "reconnect") {
    const name = parts[1] ?? "";
    const targets = name
      ? config.mcpServers.filter((server) => server.name === name)
      : config.mcpServers;
    if (!targets.length) {
      info(`No MCP connection named "${name}".`);
      return;
    }
    for (const entry of targets) {
      closeMcpOne(entry.name);
      if (entry.enabled) connectMcpOne(entry);
    }
    info(name ? `Reconnecting MCP "${name}"...` : "Reconnecting all enabled MCP servers...");
    return;
  }
  info(usage);
}

export function activate(ctx: PluginContext): void {
  ctx.registerCommand({
    name: "mcp",
    description: "manage MCP tool-server connections",
    surfaces: ["code"],
    handler: (rest, _state, context) => {
      mcpCommand(rest, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerConfigField({
    group: "MCP",
    before: "Plugins",
    fields: () => mcpMenuFields(),
  });
  ctx.registerHook("startup", () => connectMcpAll());
  ctx.registerHook("configReload", () => connectMcpAll());
  ctx.onDispose(() => {
    for (const name of [...mcpConns.keys()]) closeMcpOne(name);
  });
}
