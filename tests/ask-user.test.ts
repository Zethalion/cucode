import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config";
import { ASK_DECIDE_OPTION, askUserRows, runTool } from "../src/tools";
import { renderAskUser } from "../src/ui";

// The ask_user executor (bug 7): the tool turns a model's question into a
// popup and the pick (or the dismissal) into words. The popup itself is
// dispatch/ui territory; this file pins the executor contract - what the
// model reads back for every shape of call and answer.

const scratch = mkdtempSync(join(tmpdir(), "cucode-ask-"));
const config: Config = loadConfig(scratch);

type Ask = (question: string, options: string[]) => Promise<string | null>;

const call = (args: unknown, ask?: Ask) =>
  runTool("ask_user", JSON.stringify(args), config, scratch, undefined, undefined, "build", ask);

describe("ask_user executor", () => {
  test("a pick comes back as the answer the model can act on", async () => {
    const seen: { question?: string; options?: string[] } = {};
    const out = await call(
      { question: "Which engine?", options: ["A", "B", "C"] },
      async (question, options) => {
        seen.question = question;
        seen.options = options;
        return "B";
      },
    );
    expect(seen).toEqual({ question: "Which engine?", options: ["A", "B", "C", ASK_DECIDE_OPTION] });
    expect(out).toBe("User answered: B");
  });

  test("dismissal is an answer, and the model is told to respect it", async () => {
    const out = await call({ question: "Ship it?", options: ["Yes", "No"] }, async () => null);
    expect(out).toContain("dismissed");
    expect(out).toContain("Do not re-ask");
    // The person took the floor back: the model must not pick a course, and
    // the turn loop stops on the dismissal flag (dispatch/turn).
    expect(out).toContain("Do not re-ask the same way and do not pick a course yourself");
    expect(out).toContain("ends this turn");
  });

  test("options are trimmed and empties dropped before the popup", async () => {
    const seen: { options?: string[] } = {};
    await call(
      { question: "Q", options: ["  A  ", "", "B"] },
      async (_q, o) => {
        seen.options = o;
        return "A";
      },
    );
    expect(seen.options).toEqual(["A", "B", ASK_DECIDE_OPTION]);
  });

  test("one option is not a choice: refused in words the model can recover from", async () => {
    await expect(call({ question: "Q", options: ["Only"] })).rejects.toThrow(/at least two/);
  });

  test("a missing question is refused", async () => {
    await expect(call({ options: ["A", "B"] })).rejects.toThrow(/requires a question/);
  });

  test("without a prompt surface the tool degrades to prose advice, never a hang", async () => {
    const out = await call({ question: "Q", options: ["A", "B"] });
    expect(out).toContain("prose");
  });

  test("more than six options is capped, not rejected", async () => {
    const seen: { options?: string[] } = {};
    await call(
      { question: "Q", options: ["1", "2", "3", "4", "5", "6", "7"] },
      async (_q, o) => {
        seen.options = o;
        return "1";
      },
    );
    // Six model options plus cucode's own "you decide" row.
    expect(seen.options).toHaveLength(7);
  });

  test("the decide row is last, and never doubled", () => {
    expect(askUserRows(["A", "B"])).toEqual(["A", "B", ASK_DECIDE_OPTION]);
    // A model that already offered the escape hatch gets no second copy.
    expect(askUserRows(["A", "Up to you"])).toEqual(["A", "Up to you"]);
    expect(askUserRows(["A", "Your call - use your judgment"])).toEqual(["A", "Your call - use your judgment"]);
  });

  test("choosing the decide row hands the decision back in words", async () => {
    const out = await call({ question: "Which engine?", options: ["A", "B"] }, async (_q, o) => o[o.length - 1]);
    expect(out).toContain("you decide");
    expect(out).toContain("proceed on your own judgment");
    expect(out).toContain("Name the course you took");
  });

  test("text typed while the box is open is the person's own answer", async () => {
    const out = await call({ question: "Which engine?", options: ["A", "B"] }, async () => "actually, the inkling one");
    expect(out).toBe("User answered: actually, the inkling one");
  });
});

// The popup itself: an option that cannot be read is not a choice, so the box
// wraps instead of clipping, and every row of a wrapped option stays clickable.
describe("ask_user popup rendering", () => {
  const plain = (lines: string[]): string =>
    lines
      .map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").replace(/[│┌┐└┘─]/g, "").trimEnd())
      .join("\n");
  // A wrapped label spans rows, so containment is checked on the box with its
  // row breaks folded away.
  const flat = (lines: string[]): string => plain(lines).replace(/\s+/g, " ");

  test("the box is wide when the terminal is, up to 96 columns", () => {
    expect(renderAskUser("Q", ["A", "B"], 0, 120).width).toBe(96);
    expect(renderAskUser("Q", ["A", "B"], 0, 40).width).toBe(36);
  });

  test("a long option wraps across rows and stays whole", () => {
    const long = "Write Stage 5 AND run it - I approve starting the Glimmer serve now";
    const box = renderAskUser("Next step on the Glimmer KV re-read?", [long, "Short"], 0, 60);
    const text = flat(box.lines);
    // Nothing is cut: the tail of the label is on screen somewhere.
    expect(text).toContain("approve starting the Glimmer serve now");
    expect(text).toContain("Short");
    // The wrapped option owns more than one row, the next option starts right
    // after it, and the click block is contiguous (dispatch/ui agree on rows).
    expect(box.optionRows[0].end).toBeGreaterThan(box.optionRows[0].start);
    expect(box.optionRows[1].start).toBe(box.optionRows[0].end + 1);
    expect(box.lines[box.optionRows[0].start]).toContain("1.");
  });

  test("a long question wraps too, and control characters never reach the box", () => {
    const question = "Which fix do you want first?\nIt changes the popup and the turn loop.";
    const box = renderAskUser(`${question}\x07`, ["A", "B"], 0, 60);
    const text = flat(box.lines);
    expect(text).toContain("Which fix do you want first?");
    expect(text).toContain("It changes the popup and the turn loop.");
    expect(plain(box.lines)).not.toContain("\x07");
  });
});
