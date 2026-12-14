import { describe, expect, test } from "bun:test";
import { renderSuggestionPopup, type SuggestionPopupState } from "../src/ui";

// Next-steps popup: every choice shows a title row plus its explanation as
// sublines in normal white, and the click spans cover title + sublines.
describe("renderSuggestionPopup", () => {
  const popup: SuggestionPopupState = {
    items: [
      { title: "Commit the batch", detail: "locks in the tool-call and selection work" },
      { title: "Add /mouse", detail: "toggles mouse capture without opening the ESC menu" },
      { title: "Stop here", detail: "" },
    ],
    index: 0,
  };

  test("each choice with a detail renders a title row plus a white subline", () => {
    const { lines, spans } = renderSuggestionPopup(popup, 80, 30);
    // Item 0: title at row 1, detail at row 2 (row 0 is the top border).
    expect(lines[1]).toContain("1. Commit the batch");
    expect(lines[2]).toContain("locks in the tool-call");
    // Normal white = default foreground (reset), not yellow/magenta styling.
    expect(lines[2]).toContain("\x1b[0m");
    // Item 1 starts at row 3; the detail-less item is a single row.
    expect(lines[3]).toContain("2. Add /mouse");
    expect(lines[5]).toContain("3. Stop here");
    expect(spans).toEqual([
      { item: 0, start: 1, end: 2 },
      { item: 1, start: 3, end: 4 },
      { item: 2, start: 5, end: 5 },
    ]);
  });

  test("long details wrap instead of truncating", () => {
    const long: SuggestionPopupState = {
      items: [
        { title: "A", detail: "x".repeat(50) },
        { title: "B", detail: "y" },
      ],
      index: 0,
    };
    const { lines } = renderSuggestionPopup(long, 40, 30);
    const detailRows = lines.filter((l) => l.includes("x"));
    expect(detailRows.length).toBeGreaterThanOrEqual(2);
    for (const row of detailRows) {
      expect(row.replace(/\x1b\[[0-9;]*m/g, "").trimEnd().length).toBeLessThanOrEqual(40);
    }
  });

  test("items that do not fit the height budget are dropped whole", () => {
    const many: SuggestionPopupState = {
      items: Array.from({ length: 4 }, (_, i) => ({
        title: `t${i + 1}`,
        detail: `d${i + 1} `.repeat(6).trim(),
      })),
      index: 0,
    };
    const { lines, spans } = renderSuggestionPopup(many, 30, 14);
    // budget = rows - 10 = 4: top border + one 2-row item + bottom + hint.
    expect(spans.length).toBeLessThan(4);
    for (const span of spans) {
      expect(span.end).toBeLessThan(lines.length - 2);
    }
    // Never split an item: the last rendered row before the border is its end.
    expect(lines[lines.length - 2]).toContain("└");
  });
});
