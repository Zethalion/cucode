export type Key =
  | { kind: "char"; ch: string }
  | { kind: "esc" }
  | { kind: "enter" }
  | { kind: "shift-enter" }
  | { kind: "shift-up" }
  | { kind: "tab" }
  | { kind: "backspace" }
  | { kind: "delete" }
  | { kind: "insert" }
  | { kind: "ctrl-c" }
  | { kind: "ctrl-d" }
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "left" }
  | { kind: "right" }
  | { kind: "ctrl-left" }
  | { kind: "ctrl-right" }
  | { kind: "pageup" }
  | { kind: "pagedown" }
  | { kind: "home" }
  | { kind: "end" }
  | { kind: "ctrl-home" }
  | { kind: "ctrl-end" }
  | { kind: "ctrl-r" }
  | { kind: "ctrl-a" }
  | { kind: "ctrl-s" }
  | { kind: "ctrl-v" }
  | { kind: "paste"; text: string }
  | {
      kind: "mouse";
      button: number;
      x: number;
      y: number;
      press: boolean;
      motion: boolean;
    };

/**
 * True when `text` ends inside an escape sequence that may continue in the next
 * stdin chunk: a bare ESC, an ESC[ whose final byte has not arrived, or a
 * bracketed-paste opener without its terminator. decodeKeys cannot tell these
 * from a real lone Esc, and guessing wrong closes the config menu mid-arrow.
 * A short grace timer (see main.ts) distinguishes a split sequence (next chunk
 * arrives within milliseconds) from a genuine lone Esc press.
 */
export function endsInPartialEscape(text: string): string | null {
  if (!text) return null;
  // Bracketed paste opener without its close: already handled by pasteFrag.
  const esc = text.lastIndexOf("\x1b");
  if (esc === -1) return null;
  const tail = text.slice(esc);
  if (tail === "\x1b") return tail;
  if (tail === "\x1b[") return tail;
  if (tail === "\x1bO") return tail; // SS3 designator alone; final byte still pending
  if (tail.startsWith("\x1b[")) {
    // CSI is complete once a final byte (a letter, or ~ for the paste marks) lands.
    if (/[A-Za-z~]$/.test(tail)) return null;
    return tail;
  }
  // ESC O <final> is a complete SS3 sequence; other two-byte ESC pairs (Alt+key)
  // are complete too.
  return null;
}

export function decodeKeys(text: string): Key[] {
  const keys: Key[] = [];

  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i);
    if (codePoint === undefined) break;
    const ch = String.fromCodePoint(codePoint);
    const charLength = ch.length;

    if (ch === "\x1b") {
      const next = text[i + 1];
      if (next === "[" && text.startsWith("[200~", i + 1)) {
        // Bracketed paste: everything up to ESC[201~ is literal text.
        const end = text.indexOf("\x1b[201~", i + 6);
        if (end !== -1) {
          keys.push({ kind: "paste", text: text.slice(i + 6, end) });
          i = end + 6;
          continue;
        }
      }
      if (next === "M" && i + 4 < text.length) {
        const raw = text.charCodeAt(i + 2) - 32;
        const button = raw & ~32;
        const x = text.charCodeAt(i + 3) - 32;
        const y = text.charCodeAt(i + 4) - 32;
        keys.push({
          kind: "mouse",
          button,
          x,
          y,
          press: (button & 3) !== 3,
          motion: (raw & 32) !== 0,
        });
        i += 5;
        continue;
      }
      if (next === "[" || next === "O") {
        let j = i + 2;
        while (j < text.length && !/[A-Za-z~]/.test(text[j])) j += 1;
        if (j < text.length) {
          const final = text[j];
          const params = text.slice(i + 2, j);
          const modifier = params.split(";").pop() ?? "";
          const ctrl = modifier === "5";
          const shift = modifier === "2";

          if (final === "A") keys.push({ kind: shift ? "shift-up" : "up" });
          else if (final === "B") keys.push({ kind: "down" });
          else if (final === "C") keys.push({ kind: ctrl ? "ctrl-right" : "right" });
          else if (final === "D") keys.push({ kind: ctrl ? "ctrl-left" : "left" });
          else if (final === "~" && (params === "2" || params.startsWith("2;"))) {
            keys.push({ kind: "insert" });
          }
          else if (final === "~" && params === "3") keys.push({ kind: "delete" });
          else if (final === "~" && params === "5") keys.push({ kind: "pageup" });
          else if (final === "~" && params === "6") keys.push({ kind: "pagedown" });
          else if (final === "~" && params === "1") keys.push({ kind: "home" });
          else if (final === "~" && params === "4") keys.push({ kind: "end" });
          else if (final === "u") {
            // CSI-u encoding (kitty keyboard protocol, which startup enables
            // on terminals that answer the ?u probe): ESC [ codepoint [;
            // modifier] u, where the modifier is 1 + a bitmask (shift 1,
            // alt 2, ctrl 4, super 8) and an event flag may ride after a
            // colon ("2:3"). This is how Shift+Enter (13;2u) arrives
            // distinguishable from a plain Enter — without the protocol the
            // terminal sends bare CR for both and nothing can tell them
            // apart. Escape disambiguates to 27u as well. Every other
            // CSI-u code is consumed silently so it never leaks as text.
            const [code, modRaw] = params.split(";");
            const mask = (Number(modRaw?.split(":")[0]) || 1) - 1;
            if (code === "13") {
              keys.push(mask & 1 ? { kind: "shift-enter" } : { kind: "enter" });
            } else if (code === "27") keys.push({ kind: "esc" });
            else if (code === "9") keys.push({ kind: "tab" });
            else if (code === "127") keys.push({ kind: "backspace" });
            else if (code === "2") keys.push({ kind: "insert" });
            else if (code === "3") keys.push({ kind: "delete" });
            // Disambiguation also stops the terminal sending raw ^C/^D/^R
            // bytes, so the bound chords arrive as letter + ctrl bit.
            else if (code === "99" && mask & 4) keys.push({ kind: "ctrl-c" });
            else if (code === "100" && mask & 4) keys.push({ kind: "ctrl-d" });
            else if (code === "114" && mask & 4) keys.push({ kind: "ctrl-r" });
            else if (code === "118" && mask & 4) keys.push({ kind: "ctrl-v" });
          }
          // Ctrl variants (xterm sends CSI 1;5~/4;5~, Windows Terminal sends
          // CSI 1;5H/1;5F): scroll the chat instead of moving the input caret.
          else if (final === "~" && params.startsWith("1;")) keys.push({ kind: "ctrl-home" });
          else if (final === "~" && params.startsWith("4;")) keys.push({ kind: "ctrl-end" });
          else if (final === "H") keys.push({ kind: ctrl ? "ctrl-home" : "home" });
          else if (final === "F") keys.push({ kind: ctrl ? "ctrl-end" : "end" });
          else if (final === "M" || final === "m") {
            const parts = params.replace(/^</, "").split(";").map((value) => Number(value));
            const raw = Number.isFinite(parts[0]) ? parts[0] : -1;
            keys.push({
              kind: "mouse",
              button: raw & ~32,
              x: Number.isFinite(parts[1]) ? parts[1] : 0,
              y: Number.isFinite(parts[2]) ? parts[2] : 0,
              press: final === "M",
              motion: (raw & 32) !== 0,
            });
          }
          i = j + 1;
          continue;
        }
      }
      keys.push({ kind: "esc" });
      i += 1;
      continue;
    }

    // A CR,LF pair is one Enter: Windows consoles and PTMs put the line
    // ending on the wire, and decoding it as shift-enter meant Enter
    // inserted a newline there and could never submit. With the kitty
    // protocol answer, Shift+Enter still arrives distinctly as CSI 13;2u;
    // plain terminals submit on both keys, as the docs promise.
    if (ch === "\r" && text[i + 1] === "\n") {
      keys.push({ kind: "enter" });
      i += 2;
      continue;
    }
    if (ch === "\r") {
      keys.push({ kind: "enter" });
      i += 1;
      continue;
    }
    // A lone LF is the newline key proper: Ctrl+J, and Shift+Enter on
    // terminals (mintty et al.) that report the shifted key as LF.
    if (ch === "\n") {
      keys.push({ kind: "shift-enter" });
      i += 1;
      continue;
    }
    if (ch === "\t") {
      keys.push({ kind: "tab" });
      i += 1;
      continue;
    }
    if (ch === "\x7f" || ch === "\b") {
      keys.push({ kind: "backspace" });
      i += 1;
      continue;
    }
    if (ch === "\x03") {
      keys.push({ kind: "ctrl-c" });
      i += 1;
      continue;
    }
    if (ch === "\x04") {
      keys.push({ kind: "ctrl-d" });
      i += 1;
      continue;
    }
    if (ch === "\x12") {
      keys.push({ kind: "ctrl-r" });
      i += 1;
      continue;
    }
    if (ch === "\x01") {
      keys.push({ kind: "ctrl-a" });
      i += 1;
      continue;
    }
    if (ch === "\x13") {
      keys.push({ kind: "ctrl-s" });
      i += 1;
      continue;
    }
    if (ch === "\x16") {
      keys.push({ kind: "ctrl-v" });
      i += 1;
      continue;
    }

    if (codePoint >= 32) {
      keys.push({ kind: "char", ch });
    }
    i += charLength;
  }

  return keys;
}
