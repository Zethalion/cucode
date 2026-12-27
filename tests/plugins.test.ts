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
    "export function activate(ctx) {",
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
    expect(surfaces.pluginPromptText("code", {} as any, configModule.config)).toBe("");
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
    expect(plugins.pluginInfos(root).find((entry) => entry.id === "persona-chat")?.active).toBe(false);
    configModule.config.pluginStates["persona-chat"] = true;
    await plugins.reloadPlugins(root);
    expect(surfaces.surfaceFor("chat")).toBeDefined();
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
