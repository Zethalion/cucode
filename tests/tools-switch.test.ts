import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config";
import {
  BUILTIN_TOOL_NAMES,
  TOOL_DEFINITIONS,
  disabledToolNames,
  enabledToolDefinitions,
  runTool,
  toolDisabledMessage,
} from "../src/tools";

// The built-in tool switches (config menu -> Tools tab). Two halves matter:
// what the model is OFFERED, and what a call is REFUSED even when it arrives
// anyway - a model that hallucinates a disabled tool must be answered in words,
// not run, and not crash the turn.

const scratch = mkdtempSync(join(tmpdir(), "cucfg-tools-"));

/** The shipped settings with only the tool switches replaced. */
const withTools = (toolStates: Record<string, boolean>): Config => ({
  ...loadConfig(scratch),
  toolStates,
  // `subagent` answers to the provider as well as to the switches, so these
  // fixtures start from a server with a spare slot: what follows is about the
  // switches. The capacity rule has its own test (tests/subagents.test.ts).
  providerParallel: 2,
});

describe("the tool list follows the switches", () => {
  test("with nothing switched off every built-in is offered", () => {
    // `name` is a literal union in the as-const registry: widen to string[] so
    // the assertions can compare against the name list.
    const names: string[] = enabledToolDefinitions(withTools({})).map((tool) => tool.function.name);
    expect(names).toEqual([...BUILTIN_TOOL_NAMES]);
    expect(names.length).toBe(TOOL_DEFINITIONS.length);
  });

  test("a switched-off tool disappears from the list, in registry order", () => {
    const config = withTools({ grep: false, shell: false });
    const names: string[] = enabledToolDefinitions(config).map((tool) => tool.function.name);
    expect(names).not.toContain("grep");
    expect(names).not.toContain("shell");
    expect(names).toContain("read_file");
    expect(disabledToolNames(config)).toEqual(["grep", "shell"]);
  });

  test("a missing entry means on, and an unknown name changes nothing", () => {
    const config = withTools({ nonexistent_tool: false });
    expect(disabledToolNames(config)).toEqual([]);
    expect(enabledToolDefinitions(config).length).toBe(TOOL_DEFINITIONS.length);
  });

  test("an explicit true keeps a tool offered (a project re-enabling a global off)", () => {
    expect(disabledToolNames(withTools({ grep: true }))).toEqual([]);
  });
});

describe("the selected shell is the only shell offered", () => {
  const offeredShellEnum = (config: Config): string[] => {
    const tool = enabledToolDefinitions(config).find((candidate) => candidate.function.name === "shell");
    expect(tool).toBeDefined();
    return (tool!.function.parameters as any).properties.shell.enum;
  };

  test("bash selection exposes bash only", () => {
    expect(offeredShellEnum({ ...withTools({}), shell: "bash" })).toEqual(["bash"]);
  });

  test("pwsh selection exposes pwsh only", () => {
    expect(offeredShellEnum({ ...withTools({}), shell: "pwsh" })).toEqual(["pwsh"]);
  });
});

describe("a disabled tool refuses execution", () => {
  test("the call is answered in words the model can act on", async () => {
    const config = withTools({ grep: false });
    await expect(runTool("grep", JSON.stringify({ pattern: "x" }), config, scratch)).rejects.toThrow(
      /switched off/,
    );
    const message = toolDisabledMessage("grep");
    expect(message).toContain("grep");
    expect(message).toContain("config menu");
  });

  test("the refusal lands before argument parsing, so bad args cannot mask it", async () => {
    const config = withTools({ grep: false });
    await expect(runTool("grep", "this is not json", config, scratch)).rejects.toThrow(
      /is switched off/,
    );
  });

  test("an enabled tool still runs", async () => {
    const repo = join(import.meta.dir, "..");
    const output = await runTool("glob", JSON.stringify({ pattern: "src/config.ts" }), withTools({}), repo);
    expect(output).toContain("src/config.ts");
  });
});
