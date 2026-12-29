import { expect, test } from "bun:test";
import { MistralStreamFilter, extractMistralToolCalls } from "../src/mistral";

// The dialect measured on session f0490756 (nemochonk-ultra-uncensored):
// the Strata serve writes calls into the text channel as
//   [TOOL_CALLS]name[ARGS]{"json": ...}
// sometimes followed by an explicit [/TOOL_CALLS] closer.

test("extracts a single bracketed call and strips it from the text", () => {
  const r = extractMistralToolCalls(
    'I’ll inspect the audio.\n[TOOL_CALLS]read_file[ARGS]{"path": "cucode-tetris-v2.html", "offset": 373, "limit": 36}\n',
  );
  expect(r.toolCalls).toHaveLength(1);
  expect(r.toolCalls[0].name).toBe("read_file");
  expect(JSON.parse(r.toolCalls[0].arguments)).toEqual({
    path: "cucode-tetris-v2.html",
    offset: 373,
    limit: 36,
  });
  // The block sits on its own line: its line goes, the prose line keeps
  // its newline.
  expect(r.text).toBe("I’ll inspect the audio.\n");
  expect(r.tags).toBe(1);
});

test("extracts several calls from one turn", () => {
  const r = extractMistralToolCalls(
    'plan\n[TOOL_CALLS]shell[ARGS]{"command": "ls"}[TOOL_CALLS]glob[ARGS]{"pattern": "*.ts"}\ndone',
  );
  expect(r.toolCalls.map((c) => c.name)).toEqual(["shell", "glob"]);
  expect(r.text).toBe("plan\ndone");
});

test("consumes an explicit closer when the model writes one", () => {
  const r = extractMistralToolCalls(
    'x [TOOL_CALLS]shell[ARGS]{"command": "ls"}[/TOOL_CALLS] y',
  );
  expect(r.toolCalls).toHaveLength(1);
  expect(r.text).toBe("x  y");
});

test("balanced-brace scan survives nested objects and escaped quotes", () => {
  const r = extractMistralToolCalls(
    '[TOOL_CALLS]edit_file[ARGS]{"path": "a.ts", "old_string": "brace } in \\"string\\"", "new_string": {"deep": {"deeper": 1}}}[/TOOL_CALLS]',
  );
  expect(r.toolCalls).toHaveLength(1);
  const args = JSON.parse(r.toolCalls[0].arguments);
  expect(args.path).toBe("a.ts");
  expect(args.old_string).toBe('brace } in "string"');
  expect(args.new_string).toEqual({ deep: { deeper: 1 } });
});

test("a truncated JSON draft still surfaces as a call with its raw text", () => {
  const r = extractMistralToolCalls(
    'thinking\n[TOOL_CALLS]write_file[ARGS]{"path": "big.ts", "content": "const x = {',
  );
  expect(r.toolCalls).toHaveLength(1);
  expect(r.toolCalls[0].name).toBe("write_file");
  expect(r.toolCalls[0].arguments).toContain('{"path": "big.ts"');
});

test("prose that merely mentions the marker stays put", () => {
  const r = extractMistralToolCalls("Remember: [TOOL_CALLS] is the block opener, nothing else.");
  expect(r.toolCalls).toHaveLength(0);
  expect(r.text).toBe("Remember: [TOOL_CALLS] is the block opener, nothing else.");
});

test("stream filter swallows a call block split across chunks", () => {
  const f = new MistralStreamFilter();
  expect(f.feed("I’ll check the tone function\n[TOOL_CAL")).toBe("I’ll check the tone function\n");
  expect(f.feed("LS]read_file[ARGS]{\"path\": \"a.ts\"")).toBe("");
  expect(f.feed(", \"limit\": 36}\ndone")).toBe("done");
  const out = f.flush();
  expect(out.text).toBe("I’ll check the tone function\ndone");
  expect(out.tags).toBe(1);
});

test("stream filter swallows an unclosed block at flush", () => {
  const f = new MistralStreamFilter();
  expect(f.feed('answer. [TOOL_CALLS]shell[ARGS]{"command": "x')).toBe("answer. ");
  const out = f.flush();
  expect(out.text).toBe("answer. ");
  expect(out.tags).toBe(1);
});

test("stream filter keeps prose that opens the marker but never calls", () => {
  const f = new MistralStreamFilter();
  expect(f.feed("note: [TOOL_CALLS] marks\n")).toBe("note: [TOOL_CALLS] marks\n");
  expect(f.feed("plain text")).toBe("plain text");
  expect(f.flush().tags).toBe(0);
});

test("stream filter counts a block whose closer arrives whole in one chunk", () => {
  const f = new MistralStreamFilter();
  expect(f.feed('x [TOOL_CALLS]shell[ARGS]{"command": "ls"}[/TOOL_CALLS] y')).toBe("x  y");
  expect(f.flush().tags).toBe(1);
});

test("extractor recovers a valid call after a non-JSON draft", () => {
  const r = extractMistralToolCalls(
    '[TOOL_CALLS]broken[ARGS]not json[TOOL_CALLS]read_file[ARGS]{"path": "a.ts"}',
  );
  expect(r.toolCalls.map((c) => c.name)).toEqual(["broken", "read_file"]);
  expect(r.toolCalls[0].arguments).toBe("not json");
  expect(JSON.parse(r.toolCalls[1].arguments)).toEqual({ path: "a.ts" });
  expect(r.tags).toBe(2);
});

test("extractor stops a non-JSON draft at a line break", () => {
  const r = extractMistralToolCalls(
    '[TOOL_CALLS]broken[ARGS]not json\n[TOOL_CALLS]read_file[ARGS]{"path": "a.ts"}\n',
  );
  expect(r.toolCalls.map((c) => c.name)).toEqual(["broken", "read_file"]);
  expect(r.toolCalls[0].arguments).toBe("not json");
  expect(JSON.parse(r.toolCalls[1].arguments)).toEqual({ path: "a.ts" });
  expect(r.text).toBe("");
});

test("stream filter recovers a valid call after a non-JSON draft", () => {
  const f = new MistralStreamFilter();
  expect(f.feed('[TOOL_CALLS]broken[ARGS]not json')).toBe("");
  expect(f.feed('[TOOL_CALLS]read_file[ARGS]{"path": "a.ts"}')).toBe("");
  expect(f.flush().tags).toBe(2);
});

test("extracts the XML-style NemoChonk calls seen in a live session", () => {
  const r = extractMistralToolCalls(
    'plan.<tool_call><tool_call><function=read_file>\n<arguments>{"path":"a.ts"}</arguments>\n</function>\n</tool_call>\n' +
      '<tool_call><function=shell><arguments>{"command":"pwd"}</arguments></function></tool_call>',
  );
  expect(r.toolCalls.map((c) => c.name)).toEqual(["read_file", "shell"]);
  expect(JSON.parse(r.toolCalls[0].arguments)).toEqual({ path: "a.ts" });
  expect(JSON.parse(r.toolCalls[1].arguments)).toEqual({ command: "pwd" });
  expect(r.text).toBe("plan.");
});

test("stream filter handles XML calls split across chunks", () => {
  const f = new MistralStreamFilter();
  expect(f.feed('answer.<tool_call><tool_call><function=read_file>')).toBe("answer.");
  expect(f.feed('<arguments>{"path":"a.ts"')).toBe("");
  expect(f.feed('}</arguments></function></tool_call>tail')).toBe("tail");
  expect(f.flush().tags).toBe(1);
});

test("stream filter holds a call across a newline before its arguments", () => {
  const f = new MistralStreamFilter();
  expect(f.feed("answer.<tool_call><function=read_file>\n")).toBe("answer.");
  expect(f.feed('<arguments>{"path":"a.ts"}</arguments></function></tool_call>')).toBe("");
  expect(f.flush().tags).toBe(1);
});

test("truncated XML arguments remain a recoverable tool error", () => {
  const r = extractMistralToolCalls('<tool_call><function=read_file><arguments>{"path":');
  expect(r.toolCalls).toHaveLength(1);
  expect(r.toolCalls[0].name).toBe("read_file");
  expect(r.toolCalls[0].arguments).toContain('{"path":');
});
