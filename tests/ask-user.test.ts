import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config";
import { runTool } from "../src/tools";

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
    expect(seen).toEqual({ question: "Which engine?", options: ["A", "B", "C"] });
    expect(out).toBe("User answered: B");
  });

  test("dismissal is an answer, and the model is told to respect it", async () => {
    const out = await call({ question: "Ship it?", options: ["Yes", "No"] }, async () => null);
    expect(out).toContain("dismissed");
    expect(out).toContain("Do not re-ask");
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
    expect(seen.options).toEqual(["A", "B"]);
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
    expect(seen.options).toHaveLength(6);
  });
});
