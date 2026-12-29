import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// End-to-end image vision: the model calls read_file on a real image; the
// follow-up request must carry the picture as an OpenAI image_url content
// part (the vision tower's input), next to the measured text summary.
// With visionLowRes on (default) that first attach is a small overview and
// the model pulls a high-res crop itself via the crop argument; with
// CUCODE_IMAGE_VISION=off no image is attached at all.

const encoder = new TextEncoder();
const PORT = 43292;

// 1200x1200 24bpp BMP, top half red / bottom half blue: big enough that the
// 512px overview and the 1000px detail crop are distinguishable by their
// JPEG headers, and trivial to encode without an image library.
function makeBmp(w: number, h: number): Buffer {
  const rowBytes = w * 3; // 1200*3 % 4 === 0: no padding needed
  const size = 54 + rowBytes * h;
  const buf = Buffer.alloc(size);
  buf.write("BM", 0);
  buf.writeUInt32LE(size, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(h, 22); // top-down
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(rowBytes * h, 34);
  for (let y = 0; y < h; y += 1) {
    const base = 54 + y * rowBytes;
    for (let x = 0; x < w; x += 1) {
      const o = base + x * 3;
      if (y < h / 2) buf[o] = 0; // red top (B,G,R)
      else buf[o + 2] = 255; // blue bottom
    }
  }
  return buf;
}

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const toolCall = (
  imgPath: string,
  opts?: { crop?: { x: number; y: number; w: number; h: number }; maxSide?: number },
) =>
  sse([
    `data: ${JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                index: 0,
                id: opts?.maxSide ? "call_small" : opts?.crop ? "call_crop" : "call_full",
                type: "function",
                function: { name: "read_file", arguments: "" },
              },
            ],
          },
        },
      ],
    })}`,
    "\n",
    `data: ${JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                function: {
                  arguments: JSON.stringify({
                    path: imgPath,
                    ...(opts?.crop ? { crop: opts.crop } : {}),
                    ...(opts?.maxSide ? { maxSide: opts.maxSide } : {}),
                  }),
                },
              },
            ],
          },
        },
      ],
    })}`,
    "\n",
    `data: ${JSON.stringify({
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
    })}`,
    "\n",
    "data: [DONE]\n",
  ]);

const plain = () =>
  sse([
    'data: {"choices":[{"index":0,"delta":{"content":"a red and blue square"}}]}',
    "\n",
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1400,"completion_tokens":5,"total_tokens":1405}}',
    "\n",
    "data: [DONE]\n",
  ]);

async function runScenario(vision: boolean, imgPath: string) {
  const profile = mkdtempSync(join(tmpdir(), "cucode-vision-"));
  const chatRequests: any[] = [];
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
      // Only real agent turns send the tool definitions; the context probe
      // (GET) must not count. The titler now rides on the full prompt (same
      // tools), so it is recognised by its tail instruction and answered as
      // a title, not fed into the tool-call chain.
      if (!Array.isArray(body.tools) || body.tools.length === 0) {
        return new Response("{}", { status: 404 });
      }
      if (tail.startsWith("You title coding-agent sessions")) {
        return plain();
      }
      chatRequests.push(body);
      const toolMsgs = (body.messages ?? []).filter((m: any) => m.role === "tool").length;
      if (toolMsgs === 0) return toolCall(imgPath); // overview read
      if (toolMsgs === 1) return toolCall(imgPath, { crop: { x: 0, y: 0, w: 1000, h: 1000 } }); // detail pull
      if (toolMsgs === 2) return toolCall(imgPath, { maxSide: 256 }); // explicit tiny read
      return plain();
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
      CUCODE_ALLOW_OUTSIDE_WORKSPACE: "1",
      CUCODE_IMAGE_VISION: vision ? "on" : "off",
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
  const waitFor = async (fn: () => boolean, ms = 6000): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (fn()) return true;
      await wait(150);
    }
    return fn();
  };
  const plainOut = () => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  await wait(1200);
  proc.terminal!.write("\r"); // dismiss the startup chooser
  await wait(300);
  proc.terminal!.write("look at the image\r");
  await waitFor(() => chatRequests.length >= 4, 12000); // overview, crop detail, 256px read, final plain

  if (vision) {
    // TUI zoom -> model: click the thumbnail box to open the popup, zoom in
    // once, then press "s" to send that view back to the model. The screen
    // is painted row by row with \x1b[<row>;1H markers (no newlines), so
    // read a row's latest content by its addressing marker.
    const lastRowText = (row: number): string => {
      const re = new RegExp(`\\x1b\\[${row};1H`, "g");
      let m: RegExpExecArray | null;
      let last = "";
      while ((m = re.exec(output))) {
        const rest = output.slice(m.index + m[0].length);
        const next = /\x1b\[\d+;1H/.exec(rest);
        last = (next ? rest.slice(0, next.index) : rest).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      }
      return last;
    };
    // The image box border carries the file name but never "read_file" (the
    // call lines do, and they sit above the boxes); scanning bottom-up lands
    // on the newest image box, which is always on screen. The border's
    // dimensions use a unicode ×, so don't search for "1200x1200".
    let boxTop = 0;
    for (let r = 30; r >= 2; r -= 1) {
      const t = lastRowText(r);
      if (t.includes("vision-test.bmp") && !t.includes("read_file")) {
        boxTop = r;
        break;
      }
    }
    if (boxTop > 0) {
      proc.terminal!.write(`\x1b[<0;10;${boxTop + 1}M\x1b[<0;10;${boxTop + 1}m`); // content row
      await waitFor(() => plainOut().includes("Esc / click to close"), 6000); // popup opens
      const beforeZoom = output.length;
      proc.terminal!.write("+"); // zoom 150%: a real crop appears
      await waitFor(() => plainOut().slice(beforeZoom).includes("arrows pan"), 6000); // crop decode
      proc.terminal!.write("s"); // send this view to the model
      await waitFor(
        () =>
          chatRequests.some((r: any) =>
            (r.messages ?? []).some((m: any) =>
              m.role === "user" &&
              Array.isArray(m.content) &&
              m.content.some((p: any) => p.type === "text" && String(p.text ?? "").includes("image detail")),
            ),
          ),
        9000,
      );
    }
  }

  // Teardown: /quit exits when idle, but the Enter handler queues it while a
  // turn is still streaming — so follow with Ctrl-C (interrupt) + /quit, then
  // fall back to kill. The profile dir must be released before rmSync, hence
  // awaiting the exit at every step.
  let exited = false;
  proc.exited.then(() => {
    exited = true;
  });
  proc.terminal!.write("/quit\r");
  await Promise.race([proc.exited, wait(2500)]);
  if (!exited) {
    proc.terminal!.write("\x03/quit\r");
    await Promise.race([proc.exited, wait(2000)]);
  }
  if (!exited) proc.kill();
  await Promise.race([proc.exited, wait(3000)]);
  server.stop();
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    // a leaked temp dir beats a crashed smoke run
  }
  return chatRequests;
}

// Read the pixel size out of a JPEG's SOF marker (C0..CF, skipping the
// DHT/DAC/DRI family) — proves which resolution tier was encoded.
function jpegSize(dataUrl: string): { w: number; h: number } | null {
  const buf = Buffer.from(dataUrl.split(",")[1] ?? "", "base64");
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < buf.length; ) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

const partText = (msg: any) =>
  Array.isArray(msg?.content)
    ? msg.content.find((p: any) => p.type === "text")?.text
    : msg?.content;
const partImage = (msg: any) =>
  Array.isArray(msg?.content) ? msg.content.find((p: any) => p.type === "image_url") : undefined;

const profile0 = mkdtempSync(join(tmpdir(), "cucode-vision-img-"));
const imgPath = join(profile0, "vision-test.bmp");
writeFileSync(imgPath, makeBmp(1200, 1200));

const on = await runScenario(true, imgPath);
const off = await runScenario(false, imgPath);
rmSync(profile0, { recursive: true, force: true });

const overviewMsg = on[1]?.messages?.find((m: any) => m.role === "tool");
// Request 4 carries all three tool results; the crop read is second-to-last
// and the 256px read last.
const detailMsg = on[2]?.messages?.filter((m: any) => m.role === "tool").at(-1);
const smallMsg = on[3]?.messages?.filter((m: any) => m.role === "tool").at(-1);
const offMsg = off.at(-1)?.messages?.find((m: any) => m.role === "tool");
// Teardown may add extra drained-turn requests, so scan every request.
const sentMsg = on
  .flatMap((r) => r.messages ?? [])
  .find(
    (m: any) =>
      m.role === "user" &&
      Array.isArray(m.content) &&
      m.content.some((p: any) => p.type === "text" && p.text.includes("image detail")),
  );
const overviewSize = partImage(overviewMsg) ? jpegSize(partImage(overviewMsg).image_url.url) : null;
const detailSize = partImage(detailMsg) ? jpegSize(partImage(detailMsg).image_url.url) : null;
const smallSize = partImage(smallMsg) ? jpegSize(partImage(smallMsg).image_url.url) : null;

console.log("--- checks ---");
console.log("four chat requests:", on.length >= 4);
console.log("overview: measured summary:", String(partText(overviewMsg) ?? "").includes("1200x1200 BMP"));
console.log("overview: low-res strategy explained:", String(partText(overviewMsg) ?? "").includes("low-resolution overview"));
console.log("overview: image attached at 512px:", overviewSize?.w === 512 && overviewSize?.h === 512);
console.log("detail: crop summary:", String(partText(detailMsg) ?? "").includes("crop 1000x1000 at (0,0)"));
console.log("detail: crop attached at 1000px:", detailSize?.w === 1000 && detailSize?.h === 1000);
console.log("small: maxSide 256 attached at 256px:", smallSize?.w === 256 && smallSize?.h === 256);
console.log("off: summary still present:", String(offMsg?.content ?? "").includes("1200x1200 BMP"));
console.log("off: no image attached:", !!offMsg && !Array.isArray(offMsg.content));
console.log("popup send: crop view attached as image_url:", !!partImage(sentMsg)?.image_url?.url?.startsWith("data:image/jpeg;base64,"));
