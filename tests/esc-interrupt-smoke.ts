const encoder = new TextEncoder();
const PORT = 43230;

const server = Bun.serve({
  port: PORT,
  fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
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
const clean = (slice: string) => slice.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

proc.terminal!.write("Stream something long.\r");
await wait(600);

// First ESC while streaming: arms the interrupt, must not open the menu.
const b1 = output.length;
proc.terminal!.write("\x1b");
await wait(250);
const s1 = clean(output.slice(b1));
const hintShown = s1.includes("Press ESC again to interrupt");
const menuNotOpen = !s1.includes("Provider URL");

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
const menuOpensWhileStreaming = s4.includes("Provider URL");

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

// Third ESC once idle: opens the config menu.
const b3 = output.length;
proc.terminal!.write("\x1b");
await wait(250);
const s3 = clean(output.slice(b3));
const menuOpensWhenIdle = s3.includes("Provider URL");

proc.terminal!.write("\x1b"); // close menu
await wait(200);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

console.log("--- checks ---");
console.log("first ESC shows interrupt hint:", hintShown);
console.log("first ESC does not open menu:", menuNotOpen);
console.log("second ESC interrupts stream:", interrupted);
console.log("wordmark click opens menu while streaming:", menuOpensWhileStreaming);
console.log("ESC closes config menu while streaming:", escClosedMenu);
console.log("that ESC did not arm the interrupt:", escDidNotArm);
console.log("stream kept running behind the menu:", streamSurvived);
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
    menuOpensWhenIdle &&
    streamStopped
    ? 0
    : 1,
);
