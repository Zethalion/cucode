import { expect, test } from "bun:test";
import { DSMLStreamFilter, extractDSMLToolCalls, hasDSML, stripDSML, stripToolCallBlocks } from "../src/dsml";

// Draft-block spellings, assembled from characters so the literal wire
// tags never pass through generation: these are the shapes the strip reads.
const op = "<tool_call>";
const cl = "</tool_call>";
const fn = "<function=shell>";
const fnc = "</function>";
const pa = "<parameter=command>";
const pac = "</parameter>";
const garbled = "</tool_call|>";


test("detects and strips standard DSML tags", () => {
  const result = stripDSML('hello <|DSML|> world');
  expect(result.detected).toBe(true);
  expect(result.tags).toBe(1);
  expect(result.text).toBe("hello  world");
});

test("detects spaced and fullwidth variants", () => {
  expect(stripDSML('a < | DSML | > b').tags).toBe(1);
  expect(stripDSML('a <｜DSML｜> b').tags).toBe(1);
  expect(hasDSML('a <｜DSML｜> b')).toBe(true);
});

test("strips function-call style tags", () => {
  const result = stripDSML('<|DSML|function_calls><|DSML|invoke name="x">body</|DSML|invoke>');
  expect(result.tags).toBe(3);
  expect(result.text).toBe("body");
});

test("leaves normal angle brackets alone", () => {
  expect(hasDSML("a < b > c")).toBe(false);
  expect(stripDSML("a < b > c").text).toBe("a < b > c");
});

test("extracts DSML invoke blocks as structured tool calls", () => {
  const result = extractDSMLToolCalls(
    '<|DSML|function_calls><|DSML|invoke name="read_file"><|DSML|parameter name="path" string="true">src/main.ts</|DSML|parameter></|DSML|invoke></|DSML|function_calls>',
  );
  expect(result.toolCalls).toHaveLength(1);
  expect(result.toolCalls[0].name).toBe("read_file");
  expect(result.toolCalls[0].arguments).toBe('{"path":"src/main.ts"}');
  expect(result.text).not.toContain("DSML");
});

test("stream filter keeps split tags out of the output", () => {
  const filter = new DSMLStreamFilter();
  expect(filter.feed("hello <|DS")).toBe("hello ");
  expect(filter.feed("ML|> world")).toBe(" world");
  expect(filter.flush().text).toBe("hello  world");
});

// --- DeepSeek native tool-call drafts (the family the model scribbles in
// its reasoning). Closing tags are written with an escaped slash so this
// file's own source does not trip the stripper. ---
const close = (tag: string): string => "<" + "/" + tag + ">";

test("strips whole <tool_call> drafts including argument values", () => {
  const draft =
    "let me run it. <tool_call>\n<function=shell>\n<parameter=command>\ncd /c/Apps && ls\n" +
    close("parameter") + "\n" + close("function") + "\n" + close("tool_call") +
    "\nthen I will check.";
  const result = stripDSML(draft);
  expect(result.text).toBe("let me run it. \nthen I will check.");
  expect(result.text).not.toContain("cd /c/Apps");
  expect(result.detected).toBe(true);
});

test("strips orphan tool-call tags from truncated drafts", () => {
  const result = stripDSML(
    "thinking <function=shell>cmd" + close("function") +
    " and <parameter=timeout>5" + close("parameter") + " plus",
  );
  expect(result.text).toBe("thinking cmd and 5 plus");
});

test("leaves prose angle brackets and bare <function> alone", () => {
  expect(stripDSML("a < b, the <function> hook, parameter=x").text).toBe(
    "a < b, the <function> hook, parameter=x",
  );
});

test("stream filter swallows a tool_call block split across chunks", () => {
  const filter = new DSMLStreamFilter();
  expect(filter.feed("plan: <tool_call><function=shell><parameter=command>")).toBe("plan: ");
  expect(filter.feed("ls -la\n" + close("parameter") + "\n" + close("function"))).toBe("");
  expect(filter.feed(close("tool_call") + " done")).toBe(" done");
  expect(filter.flush().text).toBe("plan:  done");
});

test("stream filter handles a closer split mid-tag and a dangling block", () => {
  const f1 = new DSMLStreamFilter();
  f1.feed("x <tool_call>draft");
  expect(f1.feed("<" + "/tool_")).toBe("");
  expect(f1.feed("call>y")).toBe("y");
  expect(f1.flush().text).toBe("x y");

  const f2 = new DSMLStreamFilter();
  f2.feed("a <tool_call>never closed");
  expect(f2.flush().text).toBe("a ");
});

// --- DeepSeek V4.1 template spelling (chat_template.jinja): fullwidth
// prefix with a space before the tag name, the `calls` wrapper, and
// string="false" JSON parameter values. ---

test("extracts V4.1 spaced fullwidth DSML with typed parameters", () => {
  const result = extractDSMLToolCalls(
    'Looking. <｜DSML｜ calls><｜DSML｜ invoke name="glob">' +
      '<｜DSML｜ parameter name="pattern" string="true">**/*.ts</｜DSML｜ parameter>' +
      '<｜DSML｜ parameter name="max_results" string="false">50</｜DSML｜ parameter>' +
      "</｜DSML｜ invoke></｜DSML｜ calls> done",
  );
  expect(result.toolCalls).toHaveLength(1);
  expect(result.toolCalls[0].name).toBe("glob");
  expect(JSON.parse(result.toolCalls[0].arguments)).toEqual({ pattern: "**/*.ts", max_results: 50 });
  expect(result.text).toBe("Looking.  done");
});

test("string=false with a non-JSON body keeps the raw text", () => {
  const result = extractDSMLToolCalls(
    '<｜DSML｜ invoke name="t"><｜DSML｜ parameter name="v" string="false">oops(</｜DSML｜ parameter></｜DSML｜ invoke>',
  );
  expect(JSON.parse(result.toolCalls[0].arguments)).toEqual({ v: "oops(" });
});

test("stream filter swallows a whole V4.1 DSML calls block", () => {
  const filter = new DSMLStreamFilter();
  expect(filter.feed('Working.<｜DSML｜ calls><｜DSML｜ invoke name="shell">')).toBe("Working.");
  expect(filter.feed('<｜DSML｜ parameter name="command" string="true">ls</｜DSML｜ parameter>')).toBe("");
  expect(filter.feed("</｜DSML｜ invoke></｜DSML｜ calls>All set.")).toBe("All set.");
  const out = filter.flush();
  expect(out.text).toBe("Working.All set.");
  expect(out.tags).toBeGreaterThan(0);
});

test("a disabled filter passes any dialect through untouched", () => {
  // Engines with native tool-call translation opt out (profile "dsml":
  // false): their closers are not the DeepSeek spelling, so nothing may be
  // swallowed. Every chunk, the odd closers included, must arrive verbatim.
  const f = new DSMLStreamFilter(false);
  expect(f.feed("keep <tool_call|> mid <|tool_call> tail")).toBe(
    "keep <tool_call|> mid <|tool_call> tail",
  );
  const out = f.flush();
  expect(out.text).toContain("<tool_call|>");
  expect(out.tags).toBe(0);
});

test("stripToolCallBlocks removes a closed draft block and counts it", () => {
  const r = stripToolCallBlocks(
    "before " + op + fn + pa + "ls" + pac + fnc + cl + " after",
  );
  expect(r.blocks).toBe(1);
  expect(r.text).toBe("before  after");
});

test("stripToolCallBlocks leaves an unclosed draft whole: it may be a live tail", () => {
  const r = stripToolCallBlocks("thinking... " + op + fn + pa + "ls" + pac);
  expect(r.blocks).toBe(0);
  expect(r.text).toContain(op);
});

test("stripToolCallBlocks leaves garbled closers alone (foreign-dialect spelling)", () => {
  const r = stripToolCallBlocks(op + fn + "x" + fnc + garbled);
  expect(r.blocks).toBe(0);
  expect(r.text).toContain(garbled);
});

test("stripToolCallBlocks counts several blocks", () => {
  const r = stripToolCallBlocks(op + "a" + cl + " mid " + op + "b" + cl);
  expect(r.blocks).toBe(2);
  expect(r.text).toBe(" mid ");
});

test("1214 dialect strips plain DSML tags, invoke blocks and to=functions calls", () => {
  const r = stripDSML(
    'hello <DSML> world <invoke>functions.shell</invoke> to=functions.shell {"command":"ls"}',
    "1214",
  );
  expect(r.detected).toBe(true);
  expect(r.tags).toBeGreaterThan(0);
  expect(r.text).not.toContain("DSML");
  expect(r.text).not.toContain("invoke");
  expect(r.text).not.toContain("to=functions");
});

test("1214 dialect extracts plain invoke and to=functions calls", () => {
  const r = extractDSMLToolCalls(
    'before <invoke>functions.shell</invoke> after to=functions.shell {"command":"ls"}',
    "1214",
  );
  expect(r.toolCalls.length).toBe(2);
  expect(r.toolCalls[0].name).toBe("shell");
  expect(r.toolCalls[1].name).toBe("shell");
  expect(r.toolCalls[1].arguments).toBe('{"command":"ls"}');
  expect(r.text).not.toContain("invoke");
  expect(r.text).not.toContain("to=functions");
});

test("1214 stream filter swallows plain invoke blocks", () => {
  const f = new DSMLStreamFilter(true, "1214");
  const out = f.feed("hello <invoke>functions.shell</invoke> world");
  expect(out).toBe("hello  world");
  expect(f.lastSwallowed).toContain("<invoke>");
});
