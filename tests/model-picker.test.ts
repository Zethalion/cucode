import { describe, expect, test } from "bun:test";
import { renderModelPopup, type ModelPopupItem, type ModelPopupState } from "../src/ui";

const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const items = (n: number): ModelPopupItem[] =>
  Array.from({ length: n }, (_, i) => ({
    profileId: i % 2 ? "other" : "work",
    serverId: "main",
    provider: i % 2 ? "Other" : "Work",
    server: "Main",
    url: `http://example.test/${i}/v1`,
    model: `model-${i + 1}`,
    current: i === 1,
  }));

describe("renderModelPopup", () => {
  test("lists saved provider, server and model rows with the current marker", () => {
    const popup: ModelPopupState = { index: 1, items: items(2) };
    const { lines, regions } = renderModelPopup(popup, 80, 20);
    const plain = lines.map(strip);
    expect(plain.some((line) => line.includes("Work / Main  model-1"))).toBe(true);
    expect(plain.some((line) => line.includes("Other / Main  model-2  (current)"))).toBe(true);
    expect(regions.map((region) => region.index)).toEqual([0, 1]);
  });

  test("marks only the highlighted row and windows long lists", () => {
    const popup: ModelPopupState = { index: 20, items: items(50) };
    const { lines, regions } = renderModelPopup(popup, 80, 20);
    const marked = lines.map(strip).filter((line) => line.includes("▸"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("model-21");
    expect(regions.length).toBeLessThan(popup.items.length);
    expect(regions[0].index).toBeGreaterThan(0);
    expect(regions[regions.length - 1].index).toBeLessThan(50);
  });
});
