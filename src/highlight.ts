/**
 * Lightweight, dependency-free syntax highlighting for fenced code blocks.
 *
 * A single regex pass per line classifies comments, strings, numbers, shell
 * variables, decorators, and identifiers. Identifiers are then promoted to
 * keyword, constant, function, or type colors; everything else keeps the
 * green code-block base so the "this is code" signal survives.
 *
 * Line-level only: multi-line block comments are colored from their opening
 * to end of line. Comment style follows the fence language tag.
 */

import { charWidth } from "./text";

const RESET = "\x1b[0m";

/** Base color of code-block text (green, as the transcript has always used). */
export const CODE_BASE = "\x1b[32m";

const C_COMMENT = "\x1b[90m"; // dim gray
const C_STRING = "\x1b[33m"; // yellow
const C_NUMBER = "\x1b[36m"; // cyan
const C_KEYWORD = "\x1b[35m"; // magenta
const C_CONSTANT = "\x1b[95m"; // bright magenta
const C_FUNCTION = "\x1b[94m"; // bright blue
const C_TYPE = "\x1b[96m"; // bright cyan

/** Languages whose comments start with `#`. */
const HASH_LANGS = new Set([
  "py", "python", "sh", "bash", "zsh", "shell", "rb", "ruby", "yaml", "yml",
  "toml", "pl", "pm", "perl", "r", "ps", "ps1", "powershell", "make",
  "makefile", "dockerfile", "conf", "ini", "cfg", "nginx", "tf", "terraform",
]);

const KEYWORDS = new Set([
  // js / ts
  "function", "const", "let", "var", "return", "if", "else", "for", "while",
  "do", "switch", "case", "break", "continue", "new", "delete", "typeof",
  "instanceof", "in", "of", "class", "extends", "super", "static", "get",
  "set", "async", "await", "yield", "try", "catch", "finally", "throw",
  "import", "from", "export", "default", "void", "this",
  // python
  "def", "elif", "lambda", "with", "as", "pass", "global", "nonlocal",
  "raise", "except", "not", "and", "or", "is", "self",
  // shell
  "echo", "cd", "export", "local", "source", "then", "fi", "done", "esac",
  "select", "until",
  // go / rust
  "func", "fn", "package", "defer", "go", "chan", "range", "select", "type",
  "struct", "interface", "map", "make", "mut", "pub", "use", "impl", "enum",
  "match", "crate", "where", "unsafe", "mod", "move", "dyn", "ref",
  // c / cpp / java / c#
  "int", "char", "long", "short", "float", "double", "unsigned", "signed",
  "union", "typedef", "public", "private", "protected", "final", "abstract",
  "implements", "namespace", "using", "template", "typename", "auto", "bool",
  "sizeof", "nullptr",
]);

const CONSTANTS = new Set([
  "null", "true", "false", "undefined", "None", "True", "False", "nil",
  "NaN", "Infinity",
]);

// Groups: 1 comment, 2 string, 3 number, 4 shell var, 5 decorator, 6 ident.
const SLASH_TOKEN_RE =
  /(\/\/.*|\/\*.*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\\n]|\\.)*`?)|(\b0[xXbB][0-9a-fA-F_]+|\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\$[A-Za-z_][\w]*)|(@[A-Za-z_][\w.]*)|([A-Za-z_$][\w$]*)/g;

const HASH_TOKEN_RE =
  /(#.*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\\n]|\\.)*`?)|(\b0[xXbB][0-9a-fA-F_]+|\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\$[A-Za-z_][\w]*)|(@[A-Za-z_][\w.]*)|([A-Za-z_$][\w$]*)/g;

/** Map a file path to a highlight language by extension or known name. */
const EXT_LANGS: Record<string, string> = {
  ts: "ts", tsx: "tsx", mts: "ts", cts: "ts",
  js: "js", jsx: "js", mjs: "js", cjs: "js",
  json: "json", jsonc: "jsonc", json5: "json5",
  py: "python", rb: "ruby", sh: "bash", bash: "bash", zsh: "bash",
  yml: "yaml", yaml: "yaml", toml: "toml", ini: "ini", cfg: "ini", conf: "ini",
  rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cxx: "cpp",
  cs: "csharp", php: "php", lua: "lua", pl: "perl", pm: "perl", r: "r",
  sql: "sql", ps1: "powershell", psm1: "powershell",
  css: "css", scss: "scss", less: "less", html: "html", xml: "xml",
};

const NAME_LANGS: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  jenkinsfile: "groovy",
};

export function langForPath(path: string): string {
  const file = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
  if (NAME_LANGS[file]) return NAME_LANGS[file];
  const dot = file.lastIndexOf(".");
  if (dot < 0) return "";
  return EXT_LANGS[file.slice(dot + 1)] ?? "";
}

/**
 * Expand tab characters to spaces up to the next 8-column stop. Written raw,
 * a tab makes the terminal skip cells without painting them, so inside a
 * colored tool box the gap after a read_file line number showed the default
 * background instead of the box band. Real spaces carry the band color, and
 * they also keep the width math honest: displayWidth counts a tab as one
 * column, not the distance to the stop.
 */
function expandTabs(line: string, tabSize = 8): string {
  if (!line.includes("\t")) return line;
  let out = "";
  let col = 0;
  for (const ch of line) {
    if (ch === "\t") {
      const pad = tabSize - (col % tabSize);
      out += " ".repeat(pad);
      col += pad;
    } else {
      out += ch;
      col += charWidth(ch);
    }
  }
  return out;
}

/**
 * Style one plain-text code line. Tabs are expanded to spaces first; apart
 * from that the returned string carries its own colors and ends with a
 * reset, and the visible text is unchanged, so the transcript's ANSI-aware
 * wrapping and width math keep working untouched.
 */
export function highlightCodeLine(line: string, lang = ""): string {
  line = expandTabs(line);
  const re = HASH_LANGS.has(lang.trim().toLowerCase()) ? HASH_TOKEN_RE : SLASH_TOKEN_RE;
  re.lastIndex = 0;
  let out = CODE_BASE;
  let copied = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) {
    out += line.slice(copied, match.index);
    const [full, comment, str, num, shellVar, decorator, ident] = match;
    let color = "";
    if (comment !== undefined) color = C_COMMENT;
    else if (str !== undefined) color = C_STRING;
    else if (num !== undefined) color = C_NUMBER;
    else if (shellVar !== undefined) color = C_NUMBER;
    else if (decorator !== undefined) color = C_FUNCTION;
    else if (ident !== undefined) {
      if (KEYWORDS.has(ident)) color = C_KEYWORD;
      else if (CONSTANTS.has(ident)) color = C_CONSTANT;
      else if (/^[A-Z]/.test(ident)) color = C_TYPE; // checked before the call
      // rule so constructors (new Person()) read as types, not functions
      else if (line[re.lastIndex] === "(") color = C_FUNCTION;
    }
    out += color ? `${color}${full}${CODE_BASE}` : full;
    copied = re.lastIndex;
  }
  out += line.slice(copied);
  return `${out}${RESET}`;
}
