import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// End-to-end guard for the tool-call display: a streamed write_file call whose
// JSON arguments escape newlines as \n must render across real lines (never as
// the literal two-character escape), and a call whose arguments span more than
// the preview budget must collapse into a click-to-expand box so the
// transcript stays scannable.
const encoder = new TextEncoder();
const PORT = 43227;

const contentLines = Array.from({ length: 10 }, (_, i) => `l${i + 1}`);
// The JSON arguments string the model streams, with \n escapes inside values.
const argsJson = `{"path":"note.txt","content":"${contentLines.join("\\n")}\\n"}`;
const expectedFile = `${contentLines.join("\n")}\n`;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse(['data: {"choices":[{"index":0,"delta":{"content":"multiline"}}]}', "data: [DONE]\n"]);
    }
    const hasTool = (body.messages ?? []).some((message: any) => message.role === "tool");

    if (!hasTool) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_wf","type":"function","function":{"name":"write_file","arguments":""}}]}}]}',
        "\n",
        `data: ${JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, function: { arguments: argsJson } },
                ],
              },
            },
          ],
        })}`,
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Wrote it."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":180,"completion_tokens":5,"total_tokens":185}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-multiline-args-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-multiline-args-profile-"));

let output = "";
const main = join(process.cwd(), "src", "main.ts");

const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("write the note\r");
await wait(2500);

const cleanScreen = stripAnsi(output);

// The long call must render as a collapsed box labelled with the tool name.
// The box's line count is computed from the entry text's real newlines, so
// "11 lines" proves the arguments broke across rows (a literal-\n blob would
// report a single line). The header carries the stamped clock between the
// tool name and the count.
const callBoxShown =
  cleanScreen.includes("write_file ·") &&
  cleanScreen.includes("11 lines") &&
  cleanScreen.includes("LMB expand");

// Arguments must break across real rows, never keep the literal \n escape.
// Scoped to the call box span: the result box legitimately shows the absolute
// Windows path (...\note.txt), whose "\n" is a path separator, not an escape.
const callBoxStart = cleanScreen.indexOf("write_file ·");
// The band's last line is the hint; text boxes no longer draw a └ border.
const callBoxEnd = cleanScreen.indexOf("LMB expand", callBoxStart);
const callBoxSpan = callBoxStart >= 0 && callBoxEnd > callBoxStart
  ? cleanScreen.slice(callBoxStart, callBoxEnd)
  : "";
const noLiteralEscape = callBoxSpan !== "" && !callBoxSpan.includes("\\n");

function screenRow(stream: string, needle: string, cols = 100): number {
  const at = stream.lastIndexOf(needle);
  if (at < 0) return -1;
  let row = 1;
  let col = 1;
  for (let i = 0; i < at; ) {
    if (stream.startsWith("\x1b", i)) {
      const move = /^\x1b\[(\d+)?(?:;(\d+)?)?H/.exec(stream.slice(i));
      if (move) {
        row = move[1] ? Number(move[1]) : 1;
        col = move[2] ? Number(move[2]) : 1;
        i += move[0].length;
        continue;
      }
      const skip = /^\x1b(\[[0-9;?]*[A-Za-z~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[=>()#78MZ])/.exec(stream.slice(i));
      i += skip ? skip[0].length : 1;
      continue;
    }
    if (stream[i] === "\n") { row += 1; col = 1; i += 1; continue; }
    if (stream[i] === "\r") { col = 1; i += 1; continue; }
    col += 1;
    if (col > cols) { row += 1; col = 1; }
    i += 1;
  }
  return row;
}

// Click the box footer row by its actual screen coordinate (the header/tab
// layout moved transcript rows), then click the expanded footer to collapse.
const expandRow = screenRow(output, "LMB expand");
const baseline = output.length;
proc.terminal!.write(`\x1b[<0;50;${expandRow}M\x1b[<0;50;${expandRow}m`);
await wait(300);
const expandedShown = stripAnsi(output.slice(baseline)).includes("LMB collapse");

const collapseRow = screenRow(output, "LMB collapse");
const baseline2 = output.length;
proc.terminal!.write(`\x1b[<0;50;${collapseRow}M\x1b[<0;50;${collapseRow}m`);
await wait(300);
const collapsedAgain = stripAnsi(output.slice(baseline2)).includes("LMB expand");

// The tool itself must have received the real newlines (display-only fix).
const fileOk = readFileSync(join(workspace, "note.txt"), "utf8") === expectedFile;

proc.terminal!.write("\x03");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("collapsed call box shown:", callBoxShown);
console.log("no literal backslash-n in box:", noLiteralEscape);
console.log("LMB expanded:", expandedShown);
console.log("LMB collapsed again:", collapsedAgain);
console.log("file written with real newlines:", fileOk);

rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
process.exit(
  callBoxShown &&
    noLiteralEscape &&
    expandedShown &&
    collapsedAgain &&
    fileOk
    ? 0
    : 1,
);
