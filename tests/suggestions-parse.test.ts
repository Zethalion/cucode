import { describe, expect, test } from "bun:test";
import { parseSuggestions } from "../src/pickers";

// The next-steps popup must only open for an actual offer. A numbered list is
// a shape, not a speech act: a recap of finished work reads exactly like a
// menu and used to be stolen into one, turning a statement into a question
// nobody asked. The framing line decides.

describe("parseSuggestions", () => {
  test("a recap list without an offer line stays prose", () => {
    const text =
      "Clean: 736 pass, 0 fail.\n\n" +
      "Both requirements are now in and verified:\n\n" +
      "1. **No ascii outside program start** — the wordmark heads only the mode chooser.\n" +
      "2. **Chat always asks who answers** — the chooser opens on every entry.\n";
    const parsed = parseSuggestions(text);
    expect(parsed.items).toHaveLength(0);
    expect(parsed.stripped).toBe(text);
  });

  test("a bare next-steps label does not turn user tasks into choices", () => {
    const text =
      "The fix is in. Next steps:\n" +
      "1. Restart cucode\n" +
      "2. Run the tests\n";
    const parsed = parseSuggestions(text);
    expect(parsed.items).toHaveLength(0);
    expect(parsed.stripped).toBe(text);
  });

  test("an offered list becomes clickable choices and leaves the prose", () => {
    const text =
      "The fix is in. Which should I do next?\n" +
      "1. Run the full suite — bun test, about 35 s\n" +
      "2. Commit — conventional message\n";
    const parsed = parseSuggestions(text);
    expect(parsed.items.map((item) => item.title)).toEqual(["Run the full suite", "Commit"]);
    expect(parsed.items[0].detail).toBe("bun test, about 35 s");
    expect(parsed.stripped).toBe("The fix is in. Which should I do next?");
  });

  test("a question frames the list even without a keyword", () => {
    const text = "Want me to keep going?\n1. Fix the flake first\n2. Ship as is\n";
    const parsed = parseSuggestions(text);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.stripped).toBe("Want me to keep going?");
  });

  test("an indented follow-up folds into the choice above it", () => {
    const text = "Which one?\n1. Tighten the parser\n     it currently eats any numbered line\n2. Stop here\n";
    const parsed = parseSuggestions(text);
    expect(parsed.items[0].detail).toBe("it currently eats any numbered line");
    expect(parsed.stripped).toBe("Which one?");
  });

  test("a lone numbered line is prose, and the cap stays at four", () => {
    const lone = parseSuggestions("Next steps:\n1. Only one thing\n");
    expect(lone.items).toHaveLength(0);
    expect(lone.stripped).toBe("Next steps:\n1. Only one thing\n");
    const bareOptions = parseSuggestions("Options:\n1. one\n2. two\n");
    expect(bareOptions.items).toHaveLength(0);
    const many = parseSuggestions("Options: choose one\n" + "1. step\n".repeat(6));
    expect(many.items).toHaveLength(4);
    expect(many.stripped).toBe("Options: choose one\n1. step\n1. step");
  });

  test("a prose list mid-reply does not block a real offer later", () => {
    const text =
      "Findings:\n1. the parser scans every line\n2. no test pinned it\n\n" +
      "How should I proceed?\n1. Fix and pin\n2. Just fix\n";
    const parsed = parseSuggestions(text);
    expect(parsed.items.map((item) => item.title)).toEqual(["Fix and pin", "Just fix"]);
    expect(parsed.stripped).toContain("1. the parser scans every line");
    expect(parsed.stripped).not.toContain("1. Fix and pin");
  });
});
