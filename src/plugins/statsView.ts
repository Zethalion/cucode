// Built-in Stats view plugin. stats.ts remains the core aggregation contract;
// this module owns the /stats command and the full-size session view.

import { buildFullStatsRows } from "../stats";
import { renderStatsView } from "../ui";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "stats-view",
  name: "Stats View",
  version: "1.0.0",
  description: "Stats command and full-size session statistics view.",
  builtIn: true,
  defaultEnabled: true,
} as const;

export function activate(ctx: PluginContext): void {
  ctx.registerCommand({
    name: "stats",
    description: "show session statistics",
    surfaces: ["code"],
    handler: (_rest, state) => {
      state.statsPopup = true;
      return true;
    },
  });
  ctx.registerSessionView({
    id: "stats",
    label: "Stats",
    before: "sys",
    render: (context) =>
      renderStatsView(
        buildFullStatsRows(context.state, context.config),
        context.width ?? 80,
      ).lines,
  });
}
