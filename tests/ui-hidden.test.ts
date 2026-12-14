import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderTranscript } from "../src/ui";

// Memory tools are internal: their transcript entries carry hidden=true and must
// never be rendered, while normal entries around them stay visible.
describe("hidden entries", () => {
  const config = loadConfig();

  test("renderTranscript skips hidden entries", () => {
    const lines = renderTranscript(
      [
        { kind: "tool", text: "shell(ls)" },
        { kind: "tool", text: "remember(saved a fact)", hidden: true },
        { kind: "tool", text: "recall(query)", hidden: true },
        { kind: "assistant", text: "visible reply" },
      ],
      80,
      config,
    );

    const text = lines.join("\n");
    expect(text).toContain("shell(ls)");
    expect(text).not.toContain("remember(saved a fact)");
    expect(text).not.toContain("recall(query)");
    expect(text).toContain("visible reply");
  });

  test("a transcript of only hidden entries renders nothing", () => {
    const lines = renderTranscript(
      [
        { kind: "tool", text: "remember(x)", hidden: true },
        { kind: "tool", text: "recall(x)", hidden: true },
      ],
      80,
      config,
    );
    expect(lines.filter((l) => l.trim()).length).toBe(0);
  });
});
