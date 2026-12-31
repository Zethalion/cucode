// Built-in debug-log plugin. The logging implementation stays in debug.ts;
// this module owns its commands and config-menu presentation.

import { config as liveConfig, saveConfig, type Config } from "../config";
import {
  ACTION_LOG_FILE,
  DEBUG_CHANNELS,
  DEBUG_FILE,
  type DebugChannel,
  actionLines,
  clearActionLog,
  clearDebugLog,
  debugCall,
  debugLines,
} from "../debug";
import { info } from "../main";
import type { MenuField } from "../ui";
import type { PluginContext } from "../plugins";

export const manifest = {
  id: "debug-log",
  name: "Debug Log",
  version: "1.0.0",
  description: "Debug and action log commands and channel controls.",
  builtIn: true,
  defaultEnabled: true,
} as const;

const DEBUG_CHANNEL_HINTS: Record<DebugChannel, string> = {
  api: "Provider protocol: every request and response with token usage, model mismatch and adopt events, argument sanitizing.",
  stream: "Stream health: time to first content, reasoning and tool-call tokens, repetition and thinking-cap watchdog trips, auto-retries.",
  tool: "Tool traffic: every tool call with its arguments, result sizes, cancellations.",
  compaction: "Context compaction: trigger points, summary request and result, skips, fallbacks, manual compact runs.",
  queue: "Message queue: prompts queued mid-turn, their injection into context, drops and recovery.",
  turn: "Turn lifecycle: turn starts, aborts, errors, partial answers kept or discarded after an interrupt.",
  config: "Config changes: settings written to disk, including debug toggles and model-profile applications.",
  memory: "Memory subsystem: remember and recall tool calls, edits to stored records.",
  session: "Session lifecycle: auto-titling and session-level notices.",
};

function actionsCommand(rest: string, config: Config): void {
  const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
  if (!sub || sub === "show") {
    const lines = actionLines(40);
    info([`action log: ${ACTION_LOG_FILE}`, lines.length ? lines.join("\n") : "(empty)"].join("\n"));
    return;
  }
  if (sub === "path") {
    info(`Action log: ${ACTION_LOG_FILE}`);
    return;
  }
  if (sub === "clear") {
    clearActionLog();
    info("Action log cleared.");
    return;
  }
  info("Usage: /actions [show | path | clear]");
}

function debugCommand(rest: string, config: Config): void {
  const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
  const arg = rest.slice(sub.length).trim();
  if (!sub || sub === "show") {
    const lines = debugLines(40);
    info(
      [
        `debug: ${config.debugEnabled ? "on" : "off"}`,
        `channels: ${config.debugChannels.join(", ") || "(none)"}`,
        `log: ${DEBUG_FILE}`,
        lines.length ? lines.join("\n") : "(empty)",
      ].join("\n"),
    );
    return;
  }
  if (sub === "on") {
    config.debugEnabled = true;
    saveConfig(config);
    debugCall(config, "config", "debug_on");
    info("Debug logging enabled.");
    return;
  }
  if (sub === "off") {
    debugCall(config, "config", "debug_off");
    config.debugEnabled = false;
    saveConfig(config);
    info("Debug logging disabled.");
    return;
  }
  if (sub === "channels") {
    if (!arg) {
      info(`Enabled channels: ${config.debugChannels.join(", ") || "(none)"}`);
      return;
    }
    const channels = arg.toLowerCase() === "all"
      ? [...DEBUG_CHANNELS]
      : arg.split(",").map((channel) => channel.trim().toLowerCase()).filter(Boolean);
    const invalid = channels.filter((channel) => !DEBUG_CHANNELS.includes(channel as DebugChannel));
    if (channels.length === 0) info("At least one debug channel is required.");
    else if (invalid.length > 0) info(`Unknown debug channel(s): ${invalid.join(", ")}`);
    else {
      config.debugChannels = channels;
      saveConfig(config);
      debugCall(config, "config", "channels", { channels });
      info(`Debug channels set to: ${channels.join(", ")}`);
    }
    return;
  }
  if (sub === "channel") {
    const parts = arg.split(/\s+/);
    const name = (parts[0] ?? "").toLowerCase();
    const action = (parts[1] ?? "").toLowerCase();
    if (!DEBUG_CHANNELS.includes(name as DebugChannel)) {
      info(`Unknown debug channel: ${name || "(none)"}`);
      return;
    }
    if (action === "on") {
      if (!config.debugChannels.includes(name)) config.debugChannels.push(name);
      saveConfig(config);
      debugCall(config, "config", "channel_on", { channel: name });
      info(`Debug channel ${name} enabled.`);
    } else if (action === "off") {
      config.debugChannels = config.debugChannels.filter((channel) => channel !== name);
      saveConfig(config);
      debugCall(config, "config", "channel_off", { channel: name });
      info(`Debug channel ${name} disabled.`);
    } else info("Usage: /debug channel <name> on|off");
    return;
  }
  if (sub === "clear") {
    clearDebugLog();
    info("Debug log cleared.");
    return;
  }
  info("Usage: /debug [show | on | off | channels <list> | channel <name> on|off | clear]");
}

function debugFields(config: Config): MenuField[] {
  return [
    {
      key: "debugEnabled",
      label: "Debug log",
      value: config.debugEnabled ? "on" : "off",
      cycle: ["on", "off"],
      hint: "on: append protocol events to ~/.cucode/debug.log for troubleshooting provider, stream and tool behavior.",
    },
    {
      key: "debugRawSys",
      label: "Sys raw view",
      value: config.debugRawSys ? "on" : "off",
      cycle: ["on", "off"],
      hint: "off (default): the second bar's Sys tab shows system-message content. on: show the complete raw JSON message objects.",
    },
    ...DEBUG_CHANNELS.map((channel): MenuField => ({
      key: "debugChannelState",
      label: channel,
      value: config.debugChannels.includes(channel) ? "on" : "off",
      cycle: ["on", "off"],
      hint: `${DEBUG_CHANNEL_HINTS[channel]} Space or a click toggles; events land in the log only while the debug log above is on.`,
    })),
  ];
}

function saveDebugFields(fields: MenuField[], config: Config): string | undefined {
  if (!fields.some((field) => field.key === "debugEnabled")) return undefined;
  const get = (key: MenuField["key"]): string => fields.find((field) => field.key === key)?.value ?? "";
  const debugValue = get("debugEnabled").trim().toLowerCase();
  if (debugValue !== "on" && debugValue !== "off") return "Debug log must be 'on' or 'off'.";
  const rawValue = get("debugRawSys").trim().toLowerCase();
  if (rawValue !== "on" && rawValue !== "off") return "Sys raw view must be 'on' or 'off'.";
  const channels: DebugChannel[] = [];
  for (const field of fields) {
    if (field.key !== "debugChannelState") continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") return `Debug channel "${field.label}" must be on or off.`;
    if (value === "on") channels.push(field.label as DebugChannel);
  }
  config.debugEnabled = debugValue === "on";
  config.debugRawSys = rawValue === "on";
  config.debugChannels = channels;
  return undefined;
}

export function activate(ctx: PluginContext): void {
  ctx.registerCommand({
    name: "actions",
    description: "show, locate, or clear the action log",
    surfaces: ["code"],
    handler: (rest, _state, context) => {
      actionsCommand(rest, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerCommand({
    name: "debug",
    description: "debug channel logging",
    surfaces: ["code"],
    handler: (rest, _state, context) => {
      debugCommand(rest, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerConfigField({
    group: "Debug",
    before: "Agent",
    fields: (config) => debugFields(config),
    save: (fields, config) => saveDebugFields(fields, config),
  });
}
