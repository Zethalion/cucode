import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43230;
// Isolated profile: this smoke runs in the repo folder, and without it its
// mock sessions would land in the real ~/.cucode and be auto-restored as
// tabs on the next run (and by real cucode sessions started here).
const profile = mkdtempSync(join(tmpdir(), "cucode-esc-"));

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
        return new Response(
          encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"esc test"}}]}\ndata: [DONE]\n\n'),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const stream = new ReadableStream({
      async start(controller) {
        for (let i = 0; i < 20; i += 1) {
          controller.enqueue(
            encoder.encode(
              `data: {"choices":[{"index":0,"delta":{"content":"chunk${i} "}}]}\n\n`,
            ),
          );
          await new Promise((resolve) => setTimeout(resolve, 120));
        }
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":20,"total_tokens":70}}\n\n',
          ),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  },
});

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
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
const clean = (slice: string) => slice.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const menuMark = "[About]";

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("Stream something long.\r");
await wait(600);

// First ESC while streaming: arms the interrupt, must not open the menu.
const b1 = output.length;
proc.terminal!.write("\x1b");
await wait(250);
const s1 = clean(output.slice(b1));
const hintShown = s1.includes("Press ESC again to interrupt");
const menuNotOpen = !s1.includes(menuMark);

// A stray wheel notch between the presses must not disarm the arm: mouse
// traffic is not keyboard input.
proc.terminal!.write("\x1b[<65;5;10M");
await wait(150);

// Second ESC: interrupts the reply.
const b2 = output.length;
proc.terminal!.write("\x1b");
await wait(400);
const s2 = clean(output.slice(b2));
const interrupted = s2.includes("Interrupting generation") || s2.includes("Generation interrupted");

// The abort must actually cancel the stream: the mock keeps streaming for
// ~2.4s, so past that the final chunk must never have rendered.
await wait(2300);
const streamStopped = !clean(output).includes("chunk19");

// --- config screen open mid-generation: ESC closes it, not the stream ---
proc.terminal!.write("Stream something else.\r");
await wait(600);

// Click the "cucode" wordmark (row 1) to open the config screen while the
// reply is still streaming.
const b4 = output.length;
proc.terminal!.write("\x1b[<0;2;1M");
await wait(250);
const s4 = clean(output.slice(b4));
const menuOpensWhileStreaming = s4.includes(menuMark);

// ESC must close the config screen, not arm the interrupt.
const b5 = output.length;
proc.terminal!.write("\x1b");
await wait(250);
const s5 = clean(output.slice(b5));
const escClosedMenu = s5.includes("Config menu closed");
const escDidNotArm = !s5.includes("Press ESC again");

// Inference survived the detour: the mock streams for ~2.4s from submit, so
// the final chunk must still arrive after the config screen closed.
await wait(2200);
const streamSurvived = clean(output.slice(b4)).includes("chunk19");

// --- @-file popup open mid-generation: ESC closes it, not the stream ---
proc.terminal!.write("Stream once more.\r");
await wait(600);

// Typing "@" during the reply opens the file popup over the input line.
const b6 = output.length;
proc.terminal!.write("@");
await wait(250);
const s6 = clean(output.slice(b6));
const filePopupOpensWhileStreaming = s6.includes("@ files");

// ESC closes the popup; the stream keeps running and no interrupt is armed.
const b7 = output.length;
proc.terminal!.write("\x1b");
await wait(250);
const s7 = clean(output.slice(b7));
const escClosedFilePopup = !s7.includes("@ files");
const fileEscDidNotArm = !s7.includes("Press ESC again");

// With focus back on the conversation the next ESC arms, the one after stops.
proc.terminal!.write("\x1b");
await wait(200);
const armedAfterPopup = clean(output.slice(b7)).includes("Press ESC again");
const b8 = output.length;
proc.terminal!.write("\x1b");
await wait(300);
const interruptedAgain = clean(output.slice(b8)).includes("Interrupting generation");

// ESC once idle: opens the config menu.
const b9 = output.length;
proc.terminal!.write("\x1b");
await wait(250);
const s3 = clean(output.slice(b9));
const menuOpensWhenIdle = s3.includes(menuMark);

proc.terminal!.write("\x1b"); // close menu
await wait(200);
proc.terminal!.write("\x7f"); // drop the "@" left in the input line
await wait(100);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();
rmSync(profile, { recursive: true, force: true });

console.log("--- checks ---");
console.log("first ESC shows interrupt hint:", hintShown);
console.log("first ESC does not open menu:", menuNotOpen);
console.log("second ESC interrupts stream:", interrupted);
console.log("wordmark click opens menu while streaming:", menuOpensWhileStreaming);
console.log("ESC closes config menu while streaming:", escClosedMenu);
console.log("that ESC did not arm the interrupt:", escDidNotArm);
console.log("stream kept running behind the menu:", streamSurvived);
console.log("typing @ opens the file popup while streaming:", filePopupOpensWhileStreaming);
console.log("ESC closes the file popup:", escClosedFilePopup);
console.log("that ESC did not arm the interrupt:", fileEscDidNotArm);
console.log("next ESC arms once focus is back on the chat:", armedAfterPopup);
console.log("and the one after interrupts:", interruptedAgain);
console.log("ESC opens menu when idle:", menuOpensWhenIdle);
console.log("stream actually stopped:", streamStopped);

export {};
process.exit(
  hintShown &&
    menuNotOpen &&
    interrupted &&
    menuOpensWhileStreaming &&
    escClosedMenu &&
    escDidNotArm &&
    streamSurvived &&
    filePopupOpensWhileStreaming &&
    escClosedFilePopup &&
    fileEscDidNotArm &&
    armedAfterPopup &&
    interruptedAgain &&
    menuOpensWhenIdle &&
    streamStopped
    ? 0
    : 1,
);
