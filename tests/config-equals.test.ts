// The disk watch adopts a fresh config only when values actually moved;
// configEquals is the structural comparison behind that decision. It must
// agree with value semantics on nested arrays and records, and catch every
// change class the old JSON.stringify comparison caught.
import { test, expect } from "bun:test";
import { loadConfig, configEquals, type Config } from "../src/config";

// A real layered config (defaults + env) as the base object.
const base = loadConfig(process.cwd());

const clone = (c: Config): Config => structuredClone(c);

test("equal configs compare equal", () => {
  expect(configEquals(base, clone(base))).toBe(true);
  expect(configEquals(base, base)).toBe(true);
});

test("changed primitive key is detected", () => {
  const other = clone(base);
  other.model = base.model + "-x";
  expect(configEquals(base, other)).toBe(false);

  const num = clone(base);
  num.maxSteps = base.maxSteps + 1;
  expect(configEquals(base, num)).toBe(false);

  const bool = clone(base);
  bool.showReasoning = !base.showReasoning;
  expect(configEquals(base, bool)).toBe(false);
});

test("nested array changes are detected by content and length", () => {
  const same = clone(base);
  same.debugChannels = [...base.debugChannels];
  expect(configEquals(base, same)).toBe(true);

  const extended = clone(base);
  extended.debugChannels = [...base.debugChannels, "extra"];
  expect(configEquals(base, extended)).toBe(false);

  const mutated = clone(base);
  if (mutated.debugChannels.length) mutated.debugChannels[0] = "zzz";
  else mutated.debugChannels = ["zzz"];
  expect(configEquals(base, mutated)).toBe(false);
});

test("record (map-like) changes are detected", () => {
  const same = clone(base);
  same.skillStates = { ...base.skillStates };
  same.toolStates = { ...base.toolStates };
  expect(configEquals(base, same)).toBe(true);

  const flipped = clone(base);
  const key = Object.keys(flipped.toolStates)[0];
  if (key) flipped.toolStates[key] = !flipped.toolStates[key];
  else flipped.toolStates.probe = true;
  expect(configEquals(base, flipped)).toBe(false);

  const added = clone(base);
  added.skillStates["__probe__"] = "dormant";
  expect(configEquals(base, added)).toBe(false);
});

test("undefined vs null vs missing keys are distinct", () => {
  const asConfig = (o: Record<string, unknown>): Config => o as unknown as Config;
  const a = { ...base } as Record<string, unknown>;
  const b = { ...base, model: undefined } as Record<string, unknown>;
  expect(configEquals(asConfig(a), asConfig(b))).toBe(false);

  const c = { ...base, model: null } as Record<string, unknown>;
  expect(configEquals(asConfig(b), asConfig(c))).toBe(false);

  const d = { ...base } as Record<string, unknown>;
  delete d.model;
  // Missing key and explicit undefined are both "absent", like JSON: equal.
  expect(configEquals(asConfig(b), asConfig(d))).toBe(true);
  expect(configEquals(asConfig(d), asConfig({ ...base, model: undefined }))).toBe(true);
});

test("mcpServers array of objects compares deeply", () => {
  const same = clone(base);
  same.mcpServers = clone(base).mcpServers;
  expect(configEquals(base, same)).toBe(true);

  const changed = clone(base);
  if (changed.mcpServers.length) changed.mcpServers[0].url = "http://changed";
  else changed.mcpServers = [{ name: "x", url: "http://changed", headers: {}, enabled: true } as never];
  expect(configEquals(base, changed)).toBe(false);
});
