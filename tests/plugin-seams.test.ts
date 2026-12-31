import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig, saveConfig } from "../src/config";
import {
  registerPluginConfigSchemas,
  removePluginConfigSchemas,
} from "../src/pluginConfig";
import {
  closePluginOverlay,
  handlePluginOverlayKey,
  openPluginOverlay,
  pluginCompletionMatches,
  pluginConfigFields,
  pluginOverlayLines,
  pluginProviderCapability,
  pluginSessionViewLines,
  pluginStatusSegmentTexts,
  pluginTranscriptLines,
  registerCompletionRecord,
  registerMenuActionRecord,
  registerOverlayRecord,
  registerProviderRecord,
  registerSessionViewRecord,
  registerToolRecord,
  registerTranscriptRecord,
  removePluginContributions,
  runPluginMenuAction,
  startPluginWorkers,
  stopPluginWorkers,
  type PluginTool,
  type PluginUiContext,
} from "../src/surfaces";
import { runTool } from "../src/tools";
import { registerProtocolEntrypoint, startProtocolEntrypoint, stopProtocolEntrypoints } from "../src/protocol";
import type { AppState } from "../src/main";

const cleanupIds = ["seam-config", "seam-ui", "seam-tool", "seam-nested"];
afterEach(() => {
  for (const id of cleanupIds) {
    removePluginContributions(id);
    removePluginConfigSchemas(id);
  }
});

describe("plugin config descriptors", () => {
  test("defaults, environment, validation, and local persistence round-trip", () => {
    const root = mkdtempSync(join(tmpdir(), "cucode-plugin-config-"));
    const previous = process.env.CUCODE_SEAM_NUMBER;
    try {
      registerPluginConfigSchemas("seam-config", [
        { key: "cucodeSeamNumber", kind: "number", default: 7, min: 1, max: 10, env: "CUCODE_SEAM_NUMBER" },
        { key: "cucodeSeamEnabled", kind: "boolean", default: false },
      ]);
      process.env.CUCODE_SEAM_NUMBER = "9";
      const cfg = loadConfig(root);
      expect(cfg.cucodeSeamNumber).toBe(9);
      expect(cfg.cucodeSeamEnabled).toBe(false);
      cfg.settingsScope = "local";
      cfg.cucodeSeamNumber = 8;
      saveConfig(cfg, root);
      const saved = JSON.parse(readFileSync(join(root, ".cucode", "config.json"), "utf8"));
      expect(saved.cucodeSeamNumber).toBe(8);
      delete process.env.CUCODE_SEAM_NUMBER;
      expect(loadConfig(root).cucodeSeamNumber).toBe(8);
    } finally {
      if (previous === undefined) delete process.env.CUCODE_SEAM_NUMBER;
      else process.env.CUCODE_SEAM_NUMBER = previous;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("unknown keys survive even while their plugin is disabled", () => {
    const root = mkdtempSync(join(tmpdir(), "cucode-plugin-unknown-"));
    try {
      mkdirSync(join(root, ".cucode"), { recursive: true });
      writeFileSync(join(root, ".cucode", "config.json"), JSON.stringify({ cucoseamUnknown: { kept: true } }), { encoding: "utf8" });
      const cfg = loadConfig(root);
      expect(cfg.cucoseamUnknown).toEqual({ kept: true });
      cfg.settingsScope = "local";
      saveConfig(cfg, root);
      const saved = JSON.parse(readFileSync(join(root, ".cucode", "config.json"), "utf8"));
      expect(saved.cucoseamUnknown).toEqual({ kept: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("generic plugin UI contributions", () => {
  test("contributions dispatch and disappear with their plugin", () => {
    const id = "seam-ui";
    let open = false;
    const context: PluginUiContext = { state: {} as AppState, config: loadConfig(), cwd: "/tmp" };
    registerMenuActionRecord(id, { id: "seam-action", handler: () => true });
    registerCompletionRecord(id, { id: "seam-completion", complete: () => ["seam:beta", "seam:alpha"] });
    registerOverlayRecord(id, {
      id: "seam-overlay",
      open: () => { open = true; },
      close: () => { open = false; },
      handleKey: () => { open = false; return true; },
      render: () => open ? ["overlay"] : undefined,
    });
    registerSessionViewRecord(id, { id: "seam-view", label: "Seam", render: () => ({ lines: ["view"] }) });
    registerTranscriptRecord(id, {
      id: "seam-transcript",
      render: (input) => input.entries.length ? ["transcript"] : undefined,
    });

    expect(runPluginMenuAction("seam-action", { key: "seam", label: "Seam", value: "" }, context)).toBe(true);
    expect(pluginCompletionMatches("seam:", { ...context, typed: "seam:" })).toEqual(["seam:alpha", "seam:beta"]);
    expect(pluginSessionViewLines("seam-view", context)).toEqual(["view"]);
    expect(pluginTranscriptLines({ entries: [], width: 80, config: context.config })).toBeUndefined();
    expect(pluginTranscriptLines({ entries: [{}], width: 80, config: context.config })).toEqual(["transcript"]);
    expect(openPluginOverlay("seam-overlay", context)).toBe(true);
    expect(pluginOverlayLines(context)).toEqual(["overlay"]);
    expect(handlePluginOverlayKey({ kind: "esc" }, context)).toBe(true);
    expect(closePluginOverlay("seam-overlay", context)).toBe(true);

    removePluginContributions(id);
    expect(runPluginMenuAction("seam-action", { key: "seam", label: "Seam", value: "" }, context)).toBe(false);
    expect(pluginSessionViewLines("seam-view", context)).toBeUndefined();
    expect(pluginOverlayLines(context)).toBeUndefined();
  });
});

describe("provider and protocol seams", () => {
  test("provider contributions precede the core fallback", async () => {
    const cfg = loadConfig();
    registerProviderRecord("seam-tool", {
      id: "seam-provider",
      detectCapabilities: () => ({ parallel: 4, parked: 2, method: "declared" }),
    });
    expect(await pluginProviderCapability(cfg)).toEqual({ parallel: 4, parked: 2, method: "declared" });
  });

  test("profile rows and worker lifecycle use the same contribution", async () => {
    const events: string[] = [];
    const context: PluginUiContext = { state: {} as AppState, config: loadConfig(), cwd: "/tmp" };
    registerProviderRecord("seam-tool", {
      id: "seam-provider-ui",
      profiles: () => [{ group: "Seam", field: { key: "seamProfile", label: "Profile", value: "on", readonly: true } }],
      worker: {
        start: () => { events.push("start"); },
        stop: () => { events.push("stop"); },
        status: () => "seam-worker",
      },
    });
    expect(pluginConfigFields().some((field) => field.group === "Seam")).toBe(true);
    expect(pluginStatusSegmentTexts(context.state, context.config)).toContain("seam-worker");
    await startPluginWorkers(context);
    await stopPluginWorkers(context);
    expect(events).toEqual(["start", "stop"]);
  });

  test("protocol entrypoints start by mode and stop on shutdown", async () => {
    const events: string[] = [];
    const context = { config: loadConfig(), cwd: "/tmp", args: ["8080"] };
    registerProtocolEntrypoint({
      id: "seam-protocol",
      pluginId: "seam-ui",
      mode: "seam",
      start: ({ args }) => { events.push(`start:${args.join(",")}`); },
      stop: () => { events.push("stop"); },
    });
    expect(await startProtocolEntrypoint("seam", context)).toBe(true);
    expect(await startProtocolEntrypoint("missing", context)).toBe(false);
    await stopProtocolEntrypoints(context);
    expect(events).toEqual(["start:8080", "stop"]);
  });
});

describe("rich plugin tool context", () => {
  test("nested tools, callbacks, capability, switches, and plan policy", async () => {
    const root = mkdtempSync(join(tmpdir(), "cucode-plugin-tool-"));
    const cfg = loadConfig(root);
    cfg.providerParallel = 3;
    cfg.providerParked = 2;
    cfg.providerBatchMethod = "declared";
    const state = { marker: "tab" } as unknown as AppState;
    const outside = { grants: [] };
    const nested: PluginTool = {
      definition: { type: "function", function: { name: "seam_nested", description: "nested", parameters: {} } },
      execute: (args) => `nested:${args.text ?? ""}`,
    };
    const outer: PluginTool = {
      definition: { type: "function", function: { name: "seam_tool", description: "outer", parameters: {} } },
      write: true,
      enabled: (context) => context.config.seamToolAllowed !== false,
      execute: async (_args, context) => {
        const answer = await context.askUser?.("Continue?", ["yes", "no"]);
        const nestedResult = await context.runTool?.("seam_nested", { text: "works" });
        context.onShellBackground?.({ id: 42 } as any);
        return JSON.stringify({
          answer,
          nestedResult,
          sameState: context.state === state,
          sameOutside: context.outside === outside,
          slots: context.taskSlots?.stats().running ?? -1,
          parallel: context.providerCapability?.parallel,
          shell: true,
        });
      },
    };
    registerToolRecord("seam-nested", nested);
    registerToolRecord("seam-tool", outer);
    try {
      let shellCallback = false;
      const output = await runTool(
        "seam_tool", "{}", cfg, root,
        () => { shellCallback = true; }, outside, "build",
        async () => "yes", "code", undefined, undefined, state,
      );
      expect(JSON.parse(output)).toEqual({
        answer: "yes", nestedResult: "nested:works", sameState: true,
        sameOutside: true, slots: 0, parallel: 3, shell: true,
      });
      expect(shellCallback).toBe(true);
      await expect(runTool("seam_tool", "{}", cfg, root, undefined, undefined, "plan")).rejects.toThrow("plan mode");
      cfg.toolStates.seam_tool = false;
      await expect(runTool("seam_tool", "{}", cfg, root)).rejects.toThrow("switched off");
      cfg.toolStates.seam_tool = true;
      cfg.seamToolAllowed = false;
      await expect(runTool("seam_tool", "{}", cfg, root)).rejects.toThrow("No plugin tool");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
