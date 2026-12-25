import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, saveConfig } from "../src/config";
import {
  defaultProviderProfiles,
  normalizeProviderProfiles,
  selectProviderProfile,
} from "../src/providerProfiles";

const workspace = (written?: Record<string, unknown>): string => {
  const dir = mkdtempSync(join(tmpdir(), "cucode-provider-profiles-"));
  if (written) {
    mkdirSync(join(dir, ".cucode"), { recursive: true });
    writeFileSync(join(dir, ".cucode", "config.json"), JSON.stringify(written), "utf8");
  }
  return dir;
};

describe("provider profiles", () => {
  test("defaults include Local, Custom and Other", () => {
    const profiles = defaultProviderProfiles("http://127.0.0.1:8080/v1", "model");
    expect(profiles.map((profile) => profile.id)).toEqual(["local", "custom", "other"]);
    expect(profiles[0].kind).toBe("local");
    expect(profiles[1].kind).toBe("custom");
    expect(profiles[2].kind).toBe("other");
  });

  test("a profile selects any saved server and any of its models", () => {
    const config = loadConfig(workspace());
    config.providerProfiles = normalizeProviderProfiles([{
      id: "work",
      name: "Work",
      kind: "custom",
      servers: [
        { id: "one", name: "One", url: "http://one/v1", apiKey: "a", models: ["m1", "m2"] },
        { id: "two", name: "Two", url: "http://two/v1", apiKey: "b", models: ["m3", "m4"] },
      ],
    }]);
    expect(selectProviderProfile(config, "work", "two", "m4")).toBeNull();
    expect(config.providerUrl).toBe("http://two/v1");
    expect(config.apiKey).toBe("b");
    expect(config.model).toBe("m4");
    expect(config.activeProviderProfile).toBe("work");
    expect(config.activeProviderServer).toBe("two");
    expect(selectProviderProfile(config, "work", "two", "missing")).toContain("not saved");
  });

  test("manual selection clears saved ids without changing the live connection", () => {
    const config = loadConfig(workspace());
    config.providerProfiles = normalizeProviderProfiles([{
      id: "work",
      kind: "custom",
      servers: [{ id: "main", url: "http://work/v1", models: ["model-a"] }],
    }]);
    expect(selectProviderProfile(config, "work")).toBeNull();
    expect(selectProviderProfile(config, "manual")).toBeNull();
    expect(config.activeProviderProfile).toBe("");
    expect(config.activeProviderServer).toBe("");
    expect(config.providerUrl).toBe("http://work/v1");
    expect(config.model).toBe("model-a");
  });

  test("normalization keeps valid entries and removes duplicate models", () => {
    const profiles = normalizeProviderProfiles([{
      id: "Work Profile",
      name: "Work Profile",
      kind: "other",
      servers: [{
        id: "Main Server",
        name: "Main Server",
        url: "https://example.com/v1",
        models: ["model-a", "model-a", " model-b "],
      }],
    }]);
    expect(profiles).toHaveLength(1);
    expect(profiles[0].id).toBe("work-profile");
    expect(profiles[0].servers[0].id).toBe("main-server");
    expect(profiles[0].servers[0].models).toEqual(["model-a", "model-b"]);
  });

  test("provider profiles and active selection round-trip through config", () => {
    const dir = workspace({
      providerProfiles: [{
        id: "saved",
        name: "Saved",
        kind: "custom",
        servers: [{ id: "main", name: "Main", url: "http://saved/v1", apiKey: "key", models: ["one", "two"] }],
      }],
      activeProviderProfile: "saved",
      activeProviderServer: "main",
      providerUrl: "http://saved/v1",
      apiKey: "key",
      model: "two",
    });
    const config = loadConfig(dir);
    expect(config.providerProfiles[0].id).toBe("saved");
    expect(config.activeProviderProfile).toBe("saved");
    expect(config.activeProviderServer).toBe("main");
    config.settingsScope = "local";
    saveConfig(config, dir);
    const saved = JSON.parse(readFileSync(join(dir, ".cucode", "config.json"), "utf8"));
    expect(saved.providerProfiles[0].servers[0].models).toEqual(["one", "two"]);
    expect(loadConfig(dir).model).toBe("two");
  });
});
