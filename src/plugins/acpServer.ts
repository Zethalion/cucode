// Built-in ACP protocol plugin. The JSON-RPC/stdio transport lives in acp.ts
// beside this module; main resolves it through the generic protocol registry.

import { startAcpServer } from "./acp";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "acp-server",
  name: "ACP Server",
  version: "1.0.0",
  description: "Agent Client Protocol stdio transport.",
  builtIn: true,
  defaultEnabled: true,
} as const;

let server: ReturnType<typeof startAcpServer> | null = null;

export function activate(ctx: PluginContext): void {
  ctx.registerProtocol({
    id: "acp-server",
    mode: "acp",
    start: ({ config }) => {
      server = startAcpServer({ config });
    },
    stop: () => {
      server?.close();
      server = null;
    },
  });
  ctx.onDispose(() => {
    server?.close();
    server = null;
  });
}
