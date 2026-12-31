// Built-in web-server protocol plugin. The HTTP/SSE transport and HTML assets
// live beside this module; main only resolves the generic protocol registry.

import { startWebServer } from "./web";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "web-server",
  name: "Web Server",
  version: "1.0.0",
  description: "HTTP/SSE web transport and HTML application shell.",
  builtIn: true,
  defaultEnabled: true,
} as const;

let server: ReturnType<typeof startWebServer> | null = null;

export function activate(ctx: PluginContext): void {
  ctx.registerProtocol({
    id: "web-server",
    mode: "web",
    start: ({ args }) => {
      const portArg = args.find((arg) => /^\d+$/.test(arg));
      server = startWebServer({
        port: portArg ? Number(portArg) : undefined,
        open: !args.includes("--no-open"),
      });
    },
    stop: () => {
      server?.stop();
      server = null;
    },
  });
  ctx.onDispose(() => {
    server?.stop();
    server = null;
  });
}
