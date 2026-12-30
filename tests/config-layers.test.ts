import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONFIG_FILE,
  loadConfig,
  projectConfigFile,
  projectOverrides,
  saveConfig,
  settingsFileFor,
  toolEnabled,
  type Config,
} from "../src/config";

// Two settings layers - the machine-wide file and <folder>/.cucode/config.json -
// and the choice of which one a save writes. Every case here works against a
// throwaway workspace folder, so the developer's real global file is never
// touched and never has to be known: the project layer sits on top of whatever
// the global one holds, and that is exactly the property under test.

const workspace = (written: Record<string, unknown> | null): string => {
  const dir = mkdtempSync(join(tmpdir(), "cucfg-layers-"));
  if (written) {
    mkdirSync(join(dir, ".cucode"), { recursive: true });
    writeFileSync(join(dir, ".cucode", "config.json"), JSON.stringify(written, null, 2), "utf8");
  }
  return dir;
};

describe("project settings layer", () => {
  test("a folder without its own file reads as before (all tools on, global saves)", () => {
    const config = loadConfig(workspace(null));
    for (const name of ["read_file", "grep", "shell", "skill"]) {
      expect(toolEnabled(config, name)).toBe(true);
    }
    expect(config.settingsScope).toBe("global");
    expect(config.toolStates).toEqual({});
  });

  test("the project file overrides the global layer for the keys it holds", () => {
    const baseline = loadConfig(workspace(null));
    const dir = workspace({ model: "project-model", toolStates: { grep: false } });
    const config = loadConfig(dir);
    expect(config.model).toBe("project-model");
    expect(toolEnabled(config, "grep")).toBe(false);
    // Keys the project file does not mention keep coming from below.
    expect(config.providerUrl).toBe(baseline.providerUrl);
    expect(toolEnabled(config, "read_file")).toBe(true);
    expect(config.maxContext).toBe(baseline.maxContext);
  });

  test("showMemoryOps defaults hidden and the project layer can turn it on", () => {
    expect(loadConfig(workspace({ showMemoryOps: false })).showMemoryOps).toBe(false);
    expect(loadConfig(workspace({ showMemoryOps: true })).showMemoryOps).toBe(true);
  });

  test("Sys raw view defaults off and the project layer can turn it on", () => {
    expect(loadConfig(workspace(null)).debugRawSys).toBe(false);
    expect(loadConfig(workspace({ debugRawSys: true })).debugRawSys).toBe(true);
  });

  test("a malformed project layer is ignored rather than fatal to the load", () => {
    const dir = workspace({ model: "project-model" });
    writeFileSync(join(dir, ".cucode", "config.json"), "{ nope", "utf8");
    const config = loadConfig(dir);
    expect(config.model).not.toBe("project-model");
    expect(toolEnabled(config, "grep")).toBe(true);
  });

  test("a project file can also switch a globally disabled tool back on", () => {
    const dir = workspace({ settingsScope: "local", toolStates: { grep: true, shell: false } });
    const config = loadConfig(dir);
    expect(toolEnabled(config, "grep")).toBe(true);
    expect(toolEnabled(config, "shell")).toBe(false);
  });
});

describe("settings scope: where a save writes", () => {
  const fresh = (over: Partial<Config>): Config => ({ ...loadConfig(workspace(null)), ...over });

  test("settingsFileFor follows the scope", () => {
    const dir = workspace(null);
    expect(settingsFileFor(fresh({ settingsScope: "global" }), dir)).toBe(CONFIG_FILE);
    expect(settingsFileFor(fresh({ settingsScope: "local" }), dir)).toBe(projectConfigFile(dir));
  });

  test("a local save writes the folder's file, round-trips, and leaves nothing elsewhere", () => {
    const dir = workspace(null);
    const before = existsSync(projectConfigFile(dir));
    const config = fresh({ settingsScope: "local", model: "saved-locally", toolStates: { grep: false } });
    const written = saveConfig(config, dir);
    expect(before).toBe(false);
    expect(written).toBe(projectConfigFile(dir));
    const saved = JSON.parse(readFileSync(written, "utf8")) as Record<string, unknown>;
    expect(saved.model).toBe("saved-locally");
    expect(saved.settingsScope).toBe("local");
    expect((saved.toolStates as Record<string, boolean>).grep).toBe(false);
    // Reading the folder back sees the saved choices, and the file is created
    // on demand (.cucode/ did not exist yet).
    const reread = loadConfig(dir);
    expect(reread.model).toBe("saved-locally");
    expect(toolEnabled(reread, "grep")).toBe(false);
    expect(reread.settingsScope).toBe("local");
  });

  test("a malformed saved value is skipped, not swallowed whole", () => {
    const dir = workspace({ maxContext: "not-a-number", model: "still-read" });
    const config = loadConfig(dir);
    expect(config.model).toBe("still-read");
    expect(Number.isFinite(config.maxContext)).toBe(true);
  });
});

describe("projectOverrides: what a global save cannot outvote", () => {
  test("names the switches this folder's file still decides", () => {
    const dir = workspace({ settingsScope: "local", toolStates: { grep: false, shell: true } });
    // A config that just saved globally with grep back on and scope global: the
    // project layer keeps contradicting both, and the notice must say so.
    const config: Config = {
      ...loadConfig(dir),
      settingsScope: "global",
      toolStates: { grep: true },
    };
    const notes = projectOverrides(config, dir);
    expect(notes).toContain('tool "grep" stays off');
    expect(notes).toContain("the save location stays local");
    // shell: the project pins it on and the config has it on anyway - nothing
    // to warn about, so it must not appear.
    expect(notes.join(" ")).not.toContain("shell");
  });

  test("a folder with no settings file of its own overrides nothing", () => {
    const dir = workspace(null);
    expect(projectOverrides(loadConfig(dir), dir)).toEqual([]);
  });
});

describe("the saved default system prompt follows the next-steps contract", () => {
  // The retired defaults, rebuilt here verbatim: a saved config holding one
  // of them unchanged is an uncustomized install, and it must inherit the
  // current default - including the promise that a reply needing input
  // frames its choices, which is what makes the next-steps popup appear.
  const sharedRules = [
    "Plan first. Prefer glob/grep before reading large files, and use edit_file for targeted changes instead of rewriting whole files.",
    "Tool paths are workspace-relative or absolute; omit a directory argument to use the current one.",
    "The memory and skill tools are internal: use them silently and never narrate their mechanics to the user.",
    "Do not repeat identical tool calls. Use tools only when needed, and stop when the task is done.",
  ];
  const retiredDefaults = [
    [
      "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
      ...sharedRules,
      "Keep answers concise, concrete, and easy to follow. Do not emit DSML tags or delimiter fragments.",
    ].join(" "),
    [
      "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
      ...sharedRules,
      "Keep answers concise, concrete, and easy to follow. Use DSML tags only for tool calls, never in prose; do not emit delimiter fragments elsewhere.",
    ].join(" "),
  ];

  for (const [index, retired] of retiredDefaults.entries()) {
    test(`retired default ${index + 1} upgrades to the current one`, () => {
      const config = loadConfig(workspace({ systemPrompt: retired }));
      expect(config.systemPrompt).not.toBe(retired);
      expect(config.systemPrompt).toContain("Show the Next steps option window only when the user must provide input");
    });
  }

  test("a hand-edited prompt is left alone, contract or no contract", () => {
    const edited = retiredDefaults[1] + " Be extra terse.";
    expect(loadConfig(workspace({ systemPrompt: edited })).systemPrompt).toBe(edited);
  });
});
