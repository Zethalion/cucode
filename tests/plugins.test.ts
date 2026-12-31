import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plugin framework tests use throwaway plugin folders and a throwaway plugin
// directory; the global config singleton is restored at the end so later suite
// files see the original plugin states and built-in contributions.

const root = mkdtempSync(join(tmpdir(), "cucode-plugins-"));
const previousPluginDir = process.env.CUCODE_PLUGIN_DIR;
process.env.CUCODE_PLUGIN_DIR = join(root, "global-plugins");
mkdirSync(process.env.CUCODE_PLUGIN_DIR, { recursive: true });

const workspacePluginDir = join(root, ".cucode", "plugins");
const echoDir = join(workspacePluginDir, "echo-plugin");
mkdirSync(echoDir, { recursive: true });
writeFileSync(
  join(echoDir, "plugin.json"),
  JSON.stringify(
    {
      id: "echo-plugin",
      name: "Echo Plugin",
      version: "1.2.0",
      description: "test plugin for framework contributions",
      entry: "index.js",
      defaultEnabled: true,
    },
    null,
    2,
  ),
  "utf8",
);
writeFileSync(
  join(echoDir, "index.js"),
  [
    'export const manifest = { id: "echo-plugin", name: "Echo Plugin", version: "1.2.0", description: "test plugin", defaultEnabled: true };',
    'export const config = [{ key: "echoPluginSetting", kind: "string", default: "from-plugin" }];',
    "export function activate(ctx) {",
    "  globalThis.__pluginContext = { config: ctx.config, cwd: ctx.cwd };",
    '  ctx.registerCommand({ name: "echo", description: "echo test command", surfaces: ["code"], handler: (rest) => { globalThis.__pluginRest = rest; return true; } });',
    '  ctx.registerTool({ definition: { type: "function", function: { name: "plugin_echo", description: "plugin echo", parameters: {} } }, surfaces: ["code"], execute: (args) => `echo:${args.text ?? ""}` });',
    '  ctx.registerPromptSection({ id: "echo", surfaces: ["code"], text: () => "ECHO_PROMPT_MARKER" });',
    '  ctx.registerStatusSegment({ id: "echo", text: () => "ECHO_STATUS" });',
    '  ctx.registerConfigField({ group: "Test Plugin", field: { key: "about", label: "Echo row", value: "on", readonly: true } });',
    '  ctx.registerHook("configReload", () => { (globalThis.__pluginEvents ??= []).push("configReload"); });',
    '  ctx.registerHook("sessionStart", () => { (globalThis.__pluginEvents ??= []).push("sessionStart"); });',
    '  ctx.registerHook("turnEnd", () => { (globalThis.__pluginEvents ??= []).push("turnEnd"); });',
    '  ctx.registerHook("shutdown", () => { (globalThis.__pluginEvents ??= []).push("shutdown"); });',
    '  ctx.onDispose(() => { globalThis.__pluginDisposed = true; });',
    "}",
  ].join("\n"),
  "utf8",
);

// A broken plugin.json records a diagnostic instead of silently vanishing.
const badDir = join(workspacePluginDir, "bad-plugin");
mkdirSync(badDir, { recursive: true });
writeFileSync(join(badDir, "plugin.json"), "{ not valid json", "utf8");

const plugins = await import("../src/plugins");
const surfaces = await import("../src/surfaces");
const configModule = await import("../src/config");
const tools = await import("../src/tools");
const protocol = await import("../src/protocol");
const initialPluginStates = { ...configModule.config.pluginStates };

afterAll(async () => {
  configModule.config.pluginStates = initialPluginStates;
  await plugins.reloadPlugins(process.cwd());
  if (previousPluginDir === undefined) delete process.env.CUCODE_PLUGIN_DIR;
  else process.env.CUCODE_PLUGIN_DIR = previousPluginDir;
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {}
});

describe("plugin framework", () => {
  test("external plugins load, contribute, and appear in /plugins and the menu tab", async () => {
    await plugins.loadPlugins(root);
    const infos = plugins.pluginInfos(root);
    const echo = infos.find((entry) => entry.id === "echo-plugin");
    expect(echo).toMatchObject({
      source: "workspace",
      builtIn: false,
      enabled: true,
      active: true,
      version: "1.2.0",
    });
    expect(plugins.pluginListText(root)).toContain("echo-plugin");
    expect(surfaces.pluginErrors().some((err) => err.path?.includes("bad-plugin"))).toBe(true);

    const menu = plugins.pluginMenuFields(root);
    const toggle = menu.find((field) => field.payload === "echo-plugin");
    expect(toggle?.key).toBe("pluginState");
    expect(toggle?.value).toBe("on");
    expect(toggle?.cycle).toEqual(["on", "off"]);
    expect(menu.some((field) => field.readonly && field.value === "problem")).toBe(true);

    const command = surfaces.pluginCommandsFor("code").find((entry) => entry.name === "echo");
    expect(command).toBeDefined();
    expect(command!.handler("hello", {} as any)).toBe(true);
    expect((globalThis as any).__pluginRest).toBe("hello");

    expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).toContain("ECHO_PROMPT_MARKER");
    expect(surfaces.pluginStatusSegmentTexts({} as any, configModule.config)).toContain("ECHO_STATUS");
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Test Plugin")).toBe(true);
    expect(configModule.config.echoPluginSetting).toBe("from-plugin");
    expect((globalThis as any).__pluginContext.cwd).toBe(root);
    expect((globalThis as any).__pluginContext.config).toBe(configModule.config);
  });

  test("plugin tools reach allToolDefinitions and runTool executes them", async () => {
    const definitions = surfaces.pluginToolDefinitions("code");
    expect(definitions.map((definition) => definition.function.name)).toContain("plugin_echo");
    expect(surfaces.pluginToolByName("plugin_echo", "chat")).toBeUndefined();
    expect(surfaces.pluginToolByName("plugin_echo", "code")).toBeDefined();
    const output = await tools.runTool(
      "plugin_echo",
      JSON.stringify({ text: "hi" }),
      configModule.config,
      root,
      undefined,
      undefined,
      "build",
      undefined,
      "code",
    );
    expect(output).toBe("echo:hi");
  });

  test("reloadPlugins re-imports external code so disk edits land", async () => {
    writeFileSync(
      join(echoDir, "plugin.json"),
      JSON.stringify(
        {
          id: "echo-plugin",
          name: "Echo Plugin",
          version: "1.2.1",
          description: "test plugin for framework contributions",
          entry: "index.js",
          defaultEnabled: true,
        },
        null,
        2,
      ),
      "utf8",
    );
    writeFileSync(
      join(echoDir, "index.js"),
      [
        'export const manifest = { id: "echo-plugin", name: "Echo Plugin", version: "1.2.1", description: "test plugin", defaultEnabled: true };',
        "export function activate(ctx) {",
        '  ctx.registerPromptSection({ id: "echo", surfaces: ["code"], text: () => "ECHO_PROMPT_UPDATED" });',
        '  ctx.registerHook("configReload", () => { (globalThis.__pluginEvents ??= []).push("configReload"); });',
        '  ctx.registerHook("sessionStart", () => { (globalThis.__pluginEvents ??= []).push("sessionStart"); });',
        '  ctx.registerHook("turnEnd", () => { (globalThis.__pluginEvents ??= []).push("turnEnd"); });',
        '  ctx.registerHook("shutdown", () => { (globalThis.__pluginEvents ??= []).push("shutdown"); });',
        '  ctx.onDispose(() => { globalThis.__pluginDisposed = true; });',
        "}",
      ].join("\n"),
      "utf8",
    );
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).toContain("ECHO_PROMPT_UPDATED");
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "echo-plugin")?.version).toBe("1.2.1");
  });

  test("disabling a plugin removes every contribution it registered", async () => {
    configModule.config.pluginStates = { ...configModule.config.pluginStates, "echo-plugin": false };
    await plugins.reloadPlugins(root);
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "echo-plugin")?.active).toBe(false);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "echo")).toBe(false);
    expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).not.toContain("ECHO_PROMPT_MARKER");
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Test Plugin")).toBe(false);
    expect((globalThis as any).__pluginDisposed).toBe(true);

    configModule.config.pluginStates["echo-plugin"] = true;
    await plugins.reloadPlugins(root);
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "echo-plugin")?.active).toBe(true);
  });

  test("built-in compaction plugin owns compaction and can be disabled and re-enabled", async () => {
    expect(surfaces.pluginCompaction()).toBeDefined();
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "compact")).toBe(true);

    configModule.config.pluginStates["context-compaction"] = false;
    await plugins.reloadPlugins(root);
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "context-compaction")?.active).toBe(false);
    expect(surfaces.pluginCompaction()).toBeUndefined();
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "compact")).toBe(false);
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Compaction")).toBe(false);

    configModule.config.pluginStates["context-compaction"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCompaction()).toBeDefined();
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "compact")).toBe(true);
  });

  test("built-in persona chat plugin owns the chat surface and can be disabled", async () => {
    expect(surfaces.surfaceFor("chat")).toBeDefined();
    configModule.config.pluginStates["persona-chat"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.surfaceFor("chat")).toBeUndefined();
    expect(surfaces.pluginCommandsFor("chat").some((entry) => entry.name === "nick")).toBe(false);
    expect(surfaces.pluginCommandsFor("chat").some((entry) => entry.name === "persona")).toBe(false);
    expect(surfaces.pluginCommandsFor("chat").some((entry) => entry.name === "soul")).toBe(false);
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "persona-chat")?.active).toBe(false);
    configModule.config.pluginStates["persona-chat"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.surfaceFor("chat")).toBeDefined();
    expect(surfaces.pluginCommandsFor("chat").some((entry) => entry.name === "nick")).toBe(true);
    expect(surfaces.pluginCommandsFor("chat").some((entry) => entry.name === "persona")).toBe(true);
    expect(surfaces.pluginCommandsFor("chat").some((entry) => entry.name === "soul")).toBe(true);
  });

  test("skills plugin owns and removes its complete contribution set", async () => {
    configModule.config.pluginStates["skills"] = false;
    await plugins.reloadPlugins(root);
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "skills")?.active).toBe(false);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "skill")).toBe(false);
    expect(surfaces.pluginToolByName("skill", "code")).toBeUndefined();
    expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).not.toContain("[skills —");
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Skills")).toBe(false);

    configModule.config.pluginStates["skills"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "skill")).toBe(true);
    expect(surfaces.pluginToolByName("skill", "code")).toBeDefined();
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Skills")).toBe(true);
  });

  test("provider profiles plugin owns commands and Connection rows", async () => {
    const names = ["model", "models", "provider", "profile"];
    configModule.config.pluginStates["provider-profiles"] = false;
    await plugins.reloadPlugins(root);
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "provider-profiles")?.active).toBe(false);
    for (const name of names) {
      expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === name)).toBe(false);
    }
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Connection")).toBe(false);

    configModule.config.pluginStates["provider-profiles"] = true;
    await plugins.reloadPlugins(root);
    for (const name of names) {
      expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === name)).toBe(true);
    }
    const keys = surfaces.pluginConfigFields()
      .filter((field) => field.group === "Connection")
      .map((field) => field.field.key);
    expect(keys).toEqual(expect.arrayContaining(["providerProfile", "providerServer", "providerUrl", "apiKey", "model"]));
  });

  test("provider model picker overlay owns keyboard navigation", async () => {
    const sessions = await import("../src/sessions");
    const previous = sessions.state.modelPopup;
    try {
      sessions.state.modelPopup = {
        index: 0,
        items: [
          { profileId: "one", serverId: "default", provider: "One", server: "Default", url: "http://one/v1", model: "a", current: false },
          { profileId: "two", serverId: "default", provider: "Two", server: "Default", url: "http://two/v1", model: "b", current: false },
        ],
      } as any;
      const context = { state: sessions.state, config: configModule.config, cwd: root };
      expect(surfaces.handlePluginOverlayKey({ kind: "down" }, context)).toBe(true);
      expect(sessions.state.modelPopup?.index).toBe(1);
      expect(surfaces.handlePluginOverlayKey({ kind: "esc" }, context)).toBe(true);
      expect(sessions.state.modelPopup).toBeNull();
    } finally {
      sessions.state.modelPopup = previous;
    }
  });

  test("debug and updates plugins own their commands and config rows", async () => {
    configModule.config.pluginStates["debug-log"] = false;
    configModule.config.pluginStates["updates"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "debug")).toBe(false);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "actions")).toBe(false);
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Debug")).toBe(false);
    expect(surfaces.pluginConfigFields().some((field) => field.field.label === "Updates")).toBe(false);

    configModule.config.pluginStates["debug-log"] = true;
    configModule.config.pluginStates["updates"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "debug")).toBe(true);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "actions")).toBe(true);
    expect(surfaces.pluginConfigFields().some((field) => field.group === "Debug")).toBe(true);
    expect(surfaces.pluginConfigFields().some((field) => field.field.label === "Updates")).toBe(true);
  });

  test("subagents plugin owns its tool and prompt contribution", async () => {
    const previousParallel = configModule.config.providerParallel;
    configModule.config.providerParallel = 2;
    try {
      configModule.config.pluginStates["subagents"] = false;
      await plugins.reloadPlugins(root);
      expect(surfaces.pluginToolByName("subagent", "code")).toBeUndefined();
      expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).not.toContain("Subagent delegation");

      configModule.config.pluginStates["subagents"] = true;
      await plugins.reloadPlugins(root);
      expect(surfaces.pluginToolByName("subagent", "code")).toBeDefined();
      expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).toContain("Subagent delegation");
    } finally {
      configModule.config.providerParallel = previousParallel;
    }
  });

  test("MCP plugin owns its command and menu contribution", async () => {
    configModule.config.pluginStates["mcp-client"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "mcp")).toBe(false);
    expect(surfaces.pluginConfigFields().some((field) => field.group === "MCP")).toBe(false);

    configModule.config.pluginStates["mcp-client"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "mcp")).toBe(true);
    expect(surfaces.pluginConfigFields().some((field) => field.group === "MCP")).toBe(true);
  });

  test("memory plugin owns its tools, command, and config contribution", async () => {
    configModule.config.pluginStates["memory"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginToolByName("remember", "code")).toBeUndefined();
    expect(surfaces.pluginToolByName("recall", "code")).toBeUndefined();
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "memory")).toBe(false);
    expect(surfaces.pluginConfigFields().some((entry) => entry.field.key === "memoryEnabled")).toBe(false);

    configModule.config.pluginStates["memory"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginToolByName("remember", "code")).toBeDefined();
    expect(surfaces.pluginToolByName("recall", "code")).toBeDefined();
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "memory")).toBe(true);
    expect(surfaces.pluginConfigFields().some((entry) => entry.field.key === "memoryEnabled")).toBe(true);
  });

  test("stats view plugin owns its command and session view", async () => {
    configModule.config.pluginStates["stats-view"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "stats")).toBe(false);
    expect(surfaces.pluginSessionViews().some((view) => view.id === "stats")).toBe(false);

    configModule.config.pluginStates["stats-view"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "stats")).toBe(true);
    expect(surfaces.pluginSessionViews().some((view) => view.id === "stats")).toBe(true);
  });

  test("undo picker plugin owns its command and overlay", async () => {
    configModule.config.pluginStates["undo-picker"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "undo")).toBe(false);

    configModule.config.pluginStates["undo-picker"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginCommandsFor("code").some((entry) => entry.name === "undo")).toBe(true);
  });

  test("speed status plugin owns its inline segment and reasoning row", async () => {
    configModule.config.pluginStates["speed-status"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginStatusSegmentText("speed", { speed: 1 } as any, configModule.config)).toBeUndefined();
    expect(surfaces.pluginConfigFields().some((entry) => entry.field.key === "showReasoning")).toBe(false);

    configModule.config.pluginStates["speed-status"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginStatusSegmentText("speed", { speed: 1 } as any, configModule.config)).toContain("tok/s");
    expect(surfaces.pluginConfigFields().some((entry) => entry.field.key === "showReasoning")).toBe(true);
  });

  test("media render plugin owns the image vision row", async () => {
    configModule.config.pluginStates["media-render"] = false;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginConfigFields().some((entry) => entry.field.key === "imageVision")).toBe(false);

    configModule.config.pluginStates["media-render"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.pluginConfigFields().some((entry) => entry.field.key === "imageVision")).toBe(true);
  });

  test("web server plugin owns the web protocol entrypoint", async () => {
    configModule.config.pluginStates["web-server"] = false;
    await plugins.reloadPlugins(root);
    expect(protocol.protocolEntrypoints().some((entry) => entry.mode === "web" && entry.pluginId === "web-server")).toBe(false);

    configModule.config.pluginStates["web-server"] = true;
    await plugins.reloadPlugins(root);
    expect(protocol.protocolEntrypoints().some((entry) => entry.mode === "web" && entry.pluginId === "web-server")).toBe(true);
  });

  test("acp server plugin owns the acp protocol entrypoint", async () => {
    configModule.config.pluginStates["acp-server"] = false;
    await plugins.reloadPlugins(root);
    expect(protocol.protocolEntrypoints().some((entry) => entry.mode === "acp" && entry.pluginId === "acp-server")).toBe(false);

    configModule.config.pluginStates["acp-server"] = true;
    await plugins.reloadPlugins(root);
    expect(protocol.protocolEntrypoints().some((entry) => entry.mode === "acp" && entry.pluginId === "acp-server")).toBe(true);
  });

  test("provider capability plugin owns the provider capability contribution", async () => {
    const previousUrl = configModule.config.providerUrl;
    const previousModel = configModule.config.model;
    configModule.config.providerUrl = "not a url";
    configModule.config.model = "test-model";
    try {
      configModule.config.pluginStates["provider-capability"] = false;
      await plugins.reloadPlugins(root);
      expect(await surfaces.pluginProviderCapability(configModule.config)).toBeUndefined();

      configModule.config.pluginStates["provider-capability"] = true;
      await plugins.reloadPlugins(root);
      expect(await surfaces.pluginProviderCapability(configModule.config)).toEqual({
        parallel: 0,
        parked: 0,
        method: "unknown",
      });
    } finally {
      configModule.config.providerUrl = previousUrl;
      configModule.config.model = previousModel;
      configModule.config.pluginStates["provider-capability"] = true;
      await plugins.reloadPlugins(root);
    }
  });

  test("hook dispatch records events, and shutdown runs the shutdown hook and deactivates", async () => {
    await plugins.reloadPlugins(root);
    surfaces.invokePluginHook("configReload", { configFile: "config.json" });
    surfaces.invokePluginHook("sessionStart", { sessionId: "s1" });
    surfaces.invokePluginHook("turnEnd", { steps: 1 });
    expect((globalThis as any).__pluginEvents ?? []).toEqual(
      expect.arrayContaining(["configReload", "sessionStart", "turnEnd"]),
    );
    plugins.shutdownPlugins({} as any);
    expect((globalThis as any).__pluginEvents).toContain("shutdown");
    expect((globalThis as any).__pluginDisposed).toBe(true);
    expect(plugins.activePluginIds()).toEqual([]);
  });
});
