import { describe, expect, test } from "bun:test";
import { config } from "../src/main";
import { state } from "../src/sessions";
import { McpConnection } from "../src/mcp";
import { renderScreen } from "../src/ui";
import { MCP_ADD_TEMPLATE, handleMcpMenuKey, mcpConns, mcpMenuFields, mcpToolDefs, parseMcpEntry } from "../src/menu";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

/** The minimum the menu renderer reads from the app state. */
const menuShell = () => ({
  cols: 140,
  rows: 30,
  config,
  entries: [{ kind: "assistant", text: "hi" }],
  input: "",
  cursor: 0,
  speed: null,
  usedTokens: 10,
  streaming: false,
  activeJobs: 0,
  scrollOffset: 0,
  queueCount: 0,
  queued: null,
  confirm: null,
  filePopup: null,
  suggestions: null,
  transcript: null,
  statusNote: "",
  imagePopup: null,
  tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  memoryPopup: null,
  promptEdit: null,
});

const fakeConn = (name: string, tools: [string, string][]): McpConnection => ({
  config: { name, transport: "stdio", command: "true", enabled: true },
  status: "connected",
  error: "",
  tools: tools.map(([tool, description]) => ({
    name: `mcp_${name}_${tool}`,
    server: name,
    tool,
    description,
    inputSchema: {},
  })),
  nextId: 1,
  pending: new Map(),
});

// The menu and the tool list read the live singletons, so tests set them and
// put them back rather than passing config around.
const withConfig = <T>(patch: Partial<typeof config>, run: () => T): T => {
  const saved = new Map(Object.entries(patch).map(([k, v]) => [k, (config as any)[k]]));
  for (const [k, v] of Object.entries(patch)) (config as any)[k] = v;
  try {
    return run();
  } finally {
    for (const [k, v] of saved) (config as any)[k] = v;
  }
};

describe("mcp per-tool switches", () => {
  test("a switched-off tool is never offered to the model", () => {
    mcpConns.set("demo", fakeConn("demo", [["read", "Read a file"], ["write", "Write a file"]]));
    try {
      const offered = () => mcpToolDefs().map((t) => t.function.name);
      expect(withConfig({ mcpToolStates: {} }, offered)).toContain("mcp_demo_read");
      expect(withConfig({ mcpToolStates: { mcp_demo_write: false } }, offered)).toEqual(["mcp_demo_read"]);
      expect(withConfig({ mcpToolStates: { mcp_demo_read: false, mcp_demo_write: false } }, offered)).toEqual([]);
    } finally {
      mcpConns.delete("demo");
    }
  });

  test("the tools view lists one switch per tool and the way back", () => {
    mcpConns.set("demo", fakeConn("demo", [["read", "Read a file"], ["write", "Write a file"]]));
    const savedView = state.mcpToolsFor;
    state.mcpToolsFor = "demo";
    try {
      const rows = withConfig(
        {
          mcpServers: [{ name: "demo", transport: "stdio" as const, command: "true", enabled: true }],
          mcpToolStates: { mcp_demo_write: false },
        },
        mcpMenuFields,
      );
      expect(rows.map((r) => [r.label, r.value])).toEqual([
        ["read", "on"],
        ["write", "off"],
        ["← servers", ""],
      ]);
      expect(rows[0].payload).toBe("mcp_demo_read");
      expect(rows[0].cycle).toEqual(["on", "off"]);
      expect(rows[2].action).toBe("mcpBack");
    } finally {
      state.mcpToolsFor = savedView;
      mcpConns.delete("demo");
    }
  });

  test("an unconnected server says so instead of listing nothing", () => {
    const savedView = state.mcpToolsFor;
    state.mcpToolsFor = "ghost";
    try {
      const rows = withConfig(
        { mcpServers: [{ name: "ghost", transport: "http" as const, url: "http://x/mcp", enabled: true }] },
        mcpMenuFields,
      );
      expect(rows[0].value).toBe("not connected");
      expect(rows[0].hint).toContain("reconnect");
    } finally {
      state.mcpToolsFor = savedView;
    }
  });

  test("the server list offers the keys that manage it", () => {
    mcpConns.set("demo", fakeConn("demo", [["read", "Read a file"], ["write", "Write a file"]]));
    const savedView = state.mcpToolsFor;
    state.mcpToolsFor = null;
    try {
      const rows = withConfig(
        {
          mcpServers: [{ name: "demo", transport: "stdio" as const, command: "true", enabled: true }],
          mcpToolStates: { mcp_demo_write: false },
        },
        mcpMenuFields,
      );
      const server = rows.find((r) => r.label === "demo")!;
      expect(server.cycle).toEqual(["on", "off"]);
      expect(server.hint).toContain("2 tool(s), 1 switched off");
      for (const key of ["Space", "e edits", "d deletes", "r reconnects", "t lists"]) {
        expect(server.hint).toContain(key);
      }
      expect(rows.some((r) => r.action === "mcpAdd")).toBe(true);
    } finally {
      state.mcpToolsFor = savedView;
      mcpConns.delete("demo");
    }
  });
});

describe("mcp tab keys", () => {
  const fakeMenu = (fields: any[]) => {
    const saved = state.menu;
    state.menu = { open: true, groups: [{ name: "MCP", fields }], groupIndex: 0, index: 0, notice: "" };
    return saved;
  };
  const char = (ch: string) => ({ kind: "char", ch }) as any;

  test("t opens the tool switches, Space on the back row closes them", () => {
    const savedMenu = fakeMenu([
      { key: "mcpState", label: "demo", value: "on", cycle: ["on", "off"], payload: "demo", hint: "" },
      { key: "mcpTool", label: "read", payload: "mcp_demo_read", value: "on", cycle: ["on", "off"], hint: "" },
      { key: "mcpTool", label: "← servers", value: "", readonly: true, action: "mcpBack", hint: "" },
    ]);
    const savedView = state.mcpToolsFor;
    withConfig(
      { mcpServers: [{ name: "demo", transport: "stdio" as const, command: "true", enabled: true }] },
      () => {
        try {
          const server = state.menu!.groups[0].fields[0];
          const back = state.menu!.groups[0].fields[2];
          expect(handleMcpMenuKey(char("t"), server)).toBe(true);
          expect(state.mcpToolsFor).toBe("demo");
          // In the tools view the same keys act on the viewed server, and Space
          // on the back row returns.
          expect(handleMcpMenuKey(char(" "), back)).toBe(true);
          expect(state.mcpToolsFor).toBeNull();
          // An unrelated key is left to the generic menu handler.
          expect(handleMcpMenuKey(char("x"), server)).toBe(false);
        } finally {
          state.mcpToolsFor = savedView;
          state.menu = savedMenu;
        }
      },
    );
  });

  test("a and e open the JSON window instead of typing into the row", () => {
    const savedMenu = fakeMenu([
      { key: "mcpState", label: "demo", value: "on", cycle: ["on", "off"], payload: "demo", hint: "" },
    ]);
    const savedEdit = state.promptEdit;
    withConfig(
      { mcpServers: [{ name: "demo", transport: "stdio" as const, command: "true", enabled: true }] },
      () => {
        try {
          const server = state.menu!.groups[0].fields[0];
          expect(handleMcpMenuKey(char("a"), server)).toBe(true);
          expect(state.promptEdit?.purpose).toBe("mcpAdd");
          expect(state.promptEdit?.text).toContain('"transport"');
          expect(handleMcpMenuKey(char("e"), server)).toBe(true);
          expect(state.promptEdit?.purpose).toBe("mcpEdit");
          expect(state.promptEdit?.server).toBe("demo");
          expect(state.promptEdit?.text).toContain('"command": "true"');
        } finally {
          state.promptEdit = savedEdit;
          state.menu = savedMenu;
        }
      },
    );
  });
});

describe("mcp tab on screen", () => {
  test("server rows, the add row and the tool switches fit the box", () => {
    mcpConns.set("demo", fakeConn("demo", [["read_file", "Read a file"], ["write_file", "Write a file"]]));
    const savedMenu = state.menu;
    const savedView = state.mcpToolsFor;
    const savedStates = config.mcpToolStates;
    const savedServers = config.mcpServers;
    config.mcpServers = [{ name: "demo", transport: "stdio", command: "npx", enabled: true }];
    config.mcpToolStates = { mcp_demo_write_file: false };
    try {
      const render = (view: string | null) => {
        state.mcpToolsFor = view;
        const groups = [{ name: "MCP", fields: mcpMenuFields() }];
        const screen = renderScreen({
          ...menuShell(),
          menu: { open: true, groups, groupIndex: 0, index: 0, notice: "" },
        } as any);
        return strip(screen.lines.join("\n"));
      };
      const servers = render(null);
      expect(servers).toContain("demo");
      expect(servers).toContain("add a server");
      // The hint strip names the keys for the row under the cursor.
      expect(servers).toContain("t lists");
      const tools = render("demo");
      expect(tools).toContain("read_file");
      expect(tools).toContain("write_file");
      expect(tools).toContain("servers");
      // Nothing spills past the box on either view.
      for (const screen of [servers, tools]) {
        for (const line of screen.split("\n")) {
          expect(line.replace(/\s+$/, "").length).toBeLessThanOrEqual(140);
        }
      }
    } finally {
      state.menu = savedMenu;
      state.mcpToolsFor = savedView;
      config.mcpToolStates = savedStates;
      config.mcpServers = savedServers;
      mcpConns.delete("demo");
    }
  });
});

describe("mcp entry editor", () => {
  test("the add template is itself a valid entry", () => {
    const { entry, error } = parseMcpEntry(MCP_ADD_TEMPLATE);
    expect(error).toBeUndefined();
    expect(entry?.transport).toBe("stdio");
  });

  test("stdio needs a command, http needs a url", () => {
    expect(parseMcpEntry('{"name":"a","transport":"stdio"}').error).toContain("command");
    expect(parseMcpEntry('{"name":"a","transport":"http"}').error).toContain("url");
    expect(parseMcpEntry('{"name":"a","transport":"http","url":"http://x"}').entry?.url).toBe("http://x");
  });

  test("a name collision is refused, a rename of the same server is not", () => {
    const saved = config.mcpServers;
    config.mcpServers = [{ name: "taken", transport: "stdio", command: "x", enabled: true }];
    try {
      expect(parseMcpEntry('{"name":"taken","transport":"stdio","command":"y"}').error).toContain("already exists");
      expect(parseMcpEntry('{"name":"taken","transport":"stdio","command":"y"}', "taken").error).toBeUndefined();
    } finally {
      config.mcpServers = saved;
    }
  });

  test("bad JSON says what is wrong and keeps the window's text", () => {
    expect(parseMcpEntry("{name:").error).toContain("not valid JSON");
    expect(parseMcpEntry("[]").error).toContain("JSON object");
    expect(parseMcpEntry('{"transport":"stdio","command":"x"}').error).toContain("name");
  });
});
