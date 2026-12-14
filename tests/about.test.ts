import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { appVersion, buildInfo, GITHUB_URL, isNewer } from "../src/about";

describe("about / build identity", () => {
  test("appVersion matches package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(appVersion()).toBe(pkg.version);
  });

  test("buildInfo names the running commit (or degrades to source)", () => {
    const info = buildInfo();
    expect(/^[0-9a-f]{7,}(\s·\s.*)?$|^source$/.test(info)).toBe(true);
  });

  test("GitHub page is the project repo", () => {
    expect(GITHUB_URL).toBe("https://github.com/Zethalion/cucode");
  });
});

describe("release comparison", () => {
  test("newer tags win", () => {
    expect(isNewer("0.2.0", "0.1.0")).toBe(true);
    expect(isNewer("v1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.10.0", "0.9.0")).toBe(true);
    expect(isNewer("0.1.1", "0.1.0")).toBe(true);
  });

  test("same or older tags lose", () => {
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("v0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.0.9", "0.1.0")).toBe(false);
    expect(isNewer("0.1", "0.1.0")).toBe(false);
  });

  test("missing segments count as zero", () => {
    expect(isNewer("0.1.1", "0.1")).toBe(true);
    expect(isNewer("1", "0.9.9")).toBe(true);
  });
});
