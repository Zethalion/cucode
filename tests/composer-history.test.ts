import { describe, expect, test } from "bun:test";
import { completeSlashCommand, navigateHistory } from "../src/composer";
import { config } from "../src/config";
import { handleThinkPickKey, thinkPick } from "../src/input";
import { state } from "../src/sessions";
import { suggestionText } from "../src/pickers";
import { submit } from "../src/dispatch";

// The input box keeps what the person typed. History recall replaces the box
// content - that is recall - and it used to take the draft with it: an
// accidental ↑ deleted a prompt in progress and left an old one sitting in the
// box, which Enter then processed a second time, in full.

/** A box mid-typing, at the bottom of a history of `history`. */
function fresh(input: string, history: string[]): void {
  state.input = input;
  state.cursor = input.length;
  state.history = [...history];
  state.historyIndex = history.length;
  state.draft = null;
  state.slashCycle = null;
}

describe("history recall keeps the draft", () => {
  test("an accidental Up shows the previous prompt and keeps the draft", () => {
    fresh("half-typed thoug", ["first prompt", "second prompt"]);
    navigateHistory(-1);
    expect(state.input).toBe("second prompt");
    expect(state.draft).toBe("half-typed thoug");
  });

  test("coming back down puts the draft back, not a blank box", () => {
    fresh("half-typed thoug", ["first prompt", "second prompt"]);
    navigateHistory(-1);
    navigateHistory(1);
    expect(state.historyIndex).toBe(2);
    expect(state.input).toBe("half-typed thoug");
    expect(state.cursor).toBe(state.input.length);
  });

  test("the draft survives a walk through every prompt", () => {
    fresh("my draft", ["one", "two", "three"]);
    navigateHistory(-1);
    navigateHistory(-1);
    navigateHistory(-1);
    expect(state.input).toBe("one");
    navigateHistory(1);
    navigateHistory(1);
    navigateHistory(1);
    expect(state.input).toBe("my draft");
  });

  test("editing a recalled prompt leaves the stashed draft intact", () => {
    fresh("my draft", ["one", "two"]);
    navigateHistory(-1);
    expect(state.input).toBe("two");
    state.input = `${state.input} and make it stop`;
    navigateHistory(1);
    expect(state.input).toBe("my draft");
  });

  test("Down at the bottom changes nothing", () => {
    fresh("my draft", ["one"]);
    navigateHistory(1);
    expect(state.input).toBe("my draft");
    expect(state.historyIndex).toBe(1);
  });

  test("an empty box browses as before, and its draft is the empty box", () => {
    fresh("", ["one", "two"]);
    navigateHistory(-1);
    expect(state.input).toBe("two");
    expect(state.draft).toBe("");
    navigateHistory(1);
    expect(state.input).toBe("");
  });

  test("Up at the oldest prompt stays there instead of clearing the box", () => {
    fresh("my draft", ["only"]);
    navigateHistory(-1);
    navigateHistory(-1);
    expect(state.input).toBe("only");
  });

  test("no history means the keys cannot touch the draft", () => {
    fresh("still typing", []);
    navigateHistory(-1);
    expect(state.input).toBe("still typing");
    expect(state.draft).toBeNull();
  });
});

describe("an accepted suggestion adds to the prompt", () => {
  test("a suggestion picked over a draft is appended, not swapped in", () => {
    expect(suggestionText("also add a test", "Fix the composer history recall")).toBe(
      "also add a test\nFix the composer history recall",
    );
  });

  test("with nothing typed the suggestion is the whole prompt", () => {
    expect(suggestionText("   ", "Fix the composer history recall")).toBe("Fix the composer history recall");
  });
});

describe("Tab on /thinking opens the level browser", () => {
  test("the command autotabs to the picker instead of cycling names", () => {
    // Pin the model so the active card is deterministic, whatever the live
    // config happens to point at.
    config.model = "qwen3.8-flash-next-iq3_s-abliterated-524k";
    fresh("/thinking", []);
    completeSlashCommand();
    expect(thinkPick).not.toBeNull();
    // The browser carries the active card's data: descriptions for the pane and
    // the extended tags for the list.
    expect(Object.keys(thinkPick!.descriptions).length).toBe(41);
    expect(thinkPick!.extended.length).toBe(38);
    // The input stays exactly where the user typed it: the picker is the answer.
    expect(state.input).toBe("/thinking");
    handleThinkPickKey({ kind: "esc" }); // close it again for the next test
    expect(thinkPick).toBeNull();
  });

  test("a partial command still cycles normally", () => {
    fresh("/thi", []);
    completeSlashCommand();
    expect(thinkPick).toBeNull();
    // The cycle walks matches alphabetically; "think" comes before "thinking".
    expect(state.input).toBe("/think");
  });
});

describe("slash command history", () => {
  test("a submitted command can be recalled with the prompts", () => {
    const previous = {
      input: state.input,
      cursor: state.cursor,
      history: state.history,
      historyIndex: state.historyIndex,
      draft: state.draft,
      startScreen: state.startScreen,
      personaPick: state.personaPick,
      personaWizard: state.personaWizard,
    };
    try {
      state.startScreen = false;
      state.personaPick = null;
      state.personaWizard = null;
      fresh("/definitely-not-a-command", []);
      submit();
      expect(state.history).toEqual(["/definitely-not-a-command"]);
      expect(state.historyIndex).toBe(1);
      navigateHistory(-1);
      expect(state.input).toBe("/definitely-not-a-command");
    } finally {
      state.input = previous.input;
      state.cursor = previous.cursor;
      state.history = previous.history;
      state.historyIndex = previous.historyIndex;
      state.draft = previous.draft;
      state.startScreen = previous.startScreen;
      state.personaPick = previous.personaPick;
      state.personaWizard = previous.personaWizard;
    }
  });
});
