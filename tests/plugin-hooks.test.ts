import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "../src/config";
import {
  registerHookRecord,
  registerToolRecord,
  removePluginContributions,
} from "../src/surfaces";
import { runTool } from "../src/tools";

const pluginId = "plugin-hooks-test";
const roots: string[] = [];

afterEach(() => {
  removePluginContributions(pluginId);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "cucode-plugin-hooks-"));
  roots.push(root);
  return root;
}

describe("awaitable plugin decision hooks", () => {
  test("toolCall transforms arguments and toolResult transforms output", async () => {
    const root = workspace();
    const cfg = loadConfig(root);
    const events: string[] = [];
    const callIds: unknown[] = [];
    registerHookRecord(pluginId, "toolCall", async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`call:${event.name}`);
      callIds.push(event.callId);
      return { args: { ...(event.args as Record<string, unknown>), text: "changed" } };
    });
    registerHookRecord(pluginId, "toolResult", async (event) => {
      events.push(`result:${event.name}`);
      callIds.push(event.callId);
      return { output: `wrapped:${event.output}` };
    });
    registerToolRecord(pluginId, {
      definition: {
        type: "function",
        function: { name: "hook_echo", description: "hook echo", parameters: {} },
      },
      execute: (args) => `echo:${args.text ?? ""}`,
    });

    const output = await runTool("hook_echo", JSON.stringify({ text: "original" }), cfg, root);
    expect(output).toBe("wrapped:echo:changed");
    expect(events).toEqual(["call:hook_echo", "result:hook_echo"]);
    expect(typeof callIds[0]).toBe("string");
    expect(callIds[1]).toBe(callIds[0]);
  });

  test("a toolCall refusal prevents execution and becomes the tool result", async () => {
    const root = workspace();
    const cfg = loadConfig(root);
    let executions = 0;
    registerHookRecord(pluginId, "toolCall", () => ({ refusal: "blocked by plugin" }));
    registerToolRecord(pluginId, {
      definition: {
        type: "function",
        function: { name: "hook_refused", description: "refused", parameters: {} },
      },
      execute: () => {
        executions += 1;
        return "should not run";
      },
    });

    await expect(runTool("hook_refused", "{}", cfg, root)).resolves.toBe("blocked by plugin");
    expect(executions).toBe(0);
  });
});
