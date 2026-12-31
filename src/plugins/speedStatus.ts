// Built-in speed-status plugin. The worker implementation and pure speed
// formatting remain core contracts; this module owns their contributions.

import { speedSegmentText } from "../speed";
import { startSpeedWorker, stopSpeedWorker } from "../telemetry";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "speed-status",
  name: "Speed Status",
  version: "1.0.0",
  description: "Speed worker lifecycle and live tok/s status segment.",
  builtIn: true,
  defaultEnabled: true,
} as const;

export function activate(ctx: PluginContext): void {
  ctx.onDispose(() => stopSpeedWorker());
  ctx.registerProvider({
    id: "speed-status",
    worker: {
      start: () => startSpeedWorker(),
      stop: () => stopSpeedWorker(),
    },
  });
  ctx.registerStatusSegment({
    id: "speed",
    inline: true,
    text: (state) => speedSegmentText(state),
  });
  ctx.registerConfigField({
    group: "Context",
    beforeField: "thinkingLevel",
    field: {
      key: "showReasoning",
      label: "Show thinking",
      value: ctx.config.showReasoning ? "show" : "hide",
      cycle: ["show", "hide"],
      hint: "show: the model's thinking appears as collapsible blocks in the transcript. hide: only the answer is shown.",
    },
    save: (fields, config) => {
      const field = fields.find((candidate) => candidate.key === "showReasoning");
      if (!field) return undefined;
      const value = field.value.trim().toLowerCase();
      if (value !== "show" && value !== "hide") return "Show thinking must be 'show' or 'hide'.";
      config.showReasoning = value === "show";
      return undefined;
    },
  });
}
