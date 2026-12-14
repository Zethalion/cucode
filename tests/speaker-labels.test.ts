import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, speakerLabel } from "../src/ui";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("speaker labels", () => {
  test("every label occupies the same visible width", () => {
    for (const name of ["user", "cucode", "think", "tool", "err", "info", "a", "anthonygarcia"]) {
      expect(speakerLabel(name)).toHaveLength(11); // 8 cells + " › "
    }
  });

  test("names are padded to the 8-cell column", () => {
    expect(speakerLabel("user")).toBe("user     › ");
    expect(speakerLabel("cucode")).toBe("cucode   › ");
  });

  test("long names clip to 8 cells", () => {
    expect(speakerLabel("anthonygarcia")).toBe("anthony… › "); // truncatePlain marks the cut
    expect(speakerLabel("anthonygarcia")).toHaveLength(11);
  });

  test("empty or blank names fall back to user", () => {
    expect(speakerLabel("")).toBe(speakerLabel("user"));
    expect(speakerLabel("   ")).toBe(speakerLabel("user"));
  });

  test("transcript uses cucode/user labels and honors /nick", () => {
    const base = {
      cols: 100,
      rows: 30,
      entries: [
        { kind: "user", text: "hello" },
        { kind: "assistant", text: "hi there" },
      ],
      input: "",
      cursor: 0,
      speed: null,
      usedTokens: 10,
      streaming: false,
      activeJobs: 0,
      scrollOffset: 0,
      queueCount: 0,
      queued: null,
      confirm: null,
      filePopup: null,
      suggestions: null,
      statusNote: "",
      imagePopup: null,
      tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
      tabScroll: 0,
      sessionPopup: null,
      menu: null,
    } as any;

    const plain = renderScreen({ ...base, config: loadConfig() }).lines.map(strip).join("\n");
    expect(plain).toContain("user     › hello");
    expect(plain).toContain("cucode   › hi there");
    expect(plain).not.toContain("you ›");
    expect(plain).not.toContain("ds ›");

    const nicked = { ...loadConfig(), userNick: "anthony" };
    const nickScreen = renderScreen({ ...base, config: nicked }).lines
      .map(strip)
      .join("\n");
    expect(nickScreen).toContain("anthony  › hello");
    // The assistant column stays aligned with the renamed user column.
    expect(nickScreen).toContain("cucode   › hi there");
  });
});
