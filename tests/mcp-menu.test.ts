import { describe, expect, test } from "bun:test";
import { config } from "../src/main";
import { state } from "../src/sessions";
import { McpConnection } from "../src/mcp";
import { renderScreen } from "../src/ui";
import { closeMcpForm, handleMcpMenuKey, handleMenuKey, mcpConns, MCP_ADD_TEMPLATE, mcpMenuFields, mcpToolDefs, openMcpForm, openMcpManage, parseMcpEntry, saveMcpForm, syncMcpForm } from "../src/menu";
import { handleMouse } from "../src/input";
import { clickRegions } from "../src/render";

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
    const savedManage = state.mcpManageFor;
    state.mcpToolsFor = null;
    state.mcpManageFor = null;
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
      // The name opens the manage submenu; only the pill (or Space) flips.
      for (const key of ["manage submenu", "pill", "Space"]) {
        expect(server.hint).toContain(key);
      }
      expect(rows.some((r) => r.action === "mcpAdd")).toBe(true);
    } finally {
      state.mcpToolsFor = savedView;
      state.mcpManageFor = savedManage;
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

  test("a and e open the settings form instead of typing into the row", () => {
    const savedMenu = fakeMenu([
      { key: "mcpState", label: "demo", value: "on", cycle: ["on", "off"], payload: "demo", hint: "" },
    ]);
    const savedForm = state.mcpForm;
    withConfig(
      { mcpServers: [{ name: "demo", transport: "stdio" as const, command: "true", enabled: true }] },
      () => {
        try {
          const server = state.menu!.groups[0].fields[0];
          expect(handleMcpMenuKey(char("a"), server)).toBe(true);
          const added: any = state.mcpForm;
          expect(added?.editing).toBeNull();
          expect(added?.rows.map((r: any) => r.label)).toEqual([
            "name", "transport", "command", "args", "enabled", "save server", "← servers",
          ]);
          // Back to the list, then 'e' on a server row opens its prefilled form.
          state.mcpForm = null;
          expect(handleMcpMenuKey(char("e"), server)).toBe(true);
          const edited: any = state.mcpForm;
          expect(edited?.editing).toBe("demo");
          const byLabel = Object.fromEntries(edited.rows.map((r: any) => [r.label, r.value]));
          expect(byLabel.name).toBe("demo");
          expect(byLabel.command).toBe("true");
          expect(byLabel.transport).toBe("stdio");
        } finally {
          state.mcpForm = savedForm;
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
    const savedManage = state.mcpManageFor;
    const savedForm = state.mcpForm;
    const savedStates = config.mcpToolStates;
    const savedServers = config.mcpServers;
    config.mcpServers = [{ name: "demo", transport: "stdio", command: "npx", enabled: true }];
    config.mcpToolStates = { mcp_demo_write_file: false };
    try {
      const render = (view: string | null, manage: string | null = null, form = false) => {
        state.mcpToolsFor = view;
        state.mcpManageFor = manage;
        if (!form) state.mcpForm = null;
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
      expect(servers).toContain("manage submenu");
      const tools = render("demo");
      expect(tools).toContain("read_file");
      expect(tools).toContain("write_file");
      expect(tools).toContain("servers");
      const manage = render(null, "demo");
      expect(manage).toContain("Connection");
      expect(manage).toContain("edit settings");
      expect(manage).toContain("reconnect");
      expect(manage).toContain("delete server");
      expect(manage).toContain("← servers");
      // The stdio form: command + args rows, no url/headers rows.
      openMcpForm("demo");
      const form = render(null, null, true);
      expect(form).toContain("save server");
      expect(form).toContain("command");
      expect(form).toContain("transport");
      // The http form swaps in url + headers.
      const transportRow = state.mcpForm!.rows.find((r) => r.label === "transport")!;
      transportRow.value = "http";
      syncMcpForm();
      const httpForm = render(null, null, true);
      expect(httpForm).toContain("url");
      expect(httpForm).toContain("headers");
      state.mcpForm = null;
      // Nothing spills past the box on any view.
      for (const screen of [servers, tools, manage, form, httpForm]) {
        for (const line of screen.split("\n")) {
          expect(line.replace(/\s+$/, "").length).toBeLessThanOrEqual(140);
        }
      }
    } finally {
      state.menu = savedMenu;
      state.mcpToolsFor = savedView;
      state.mcpManageFor = savedManage;
      state.mcpForm = savedForm;
      config.mcpToolStates = savedStates;
      config.mcpServers = savedServers;
      mcpConns.delete("demo");
    }
  });
});

describe("mcp management submenu", () => {
  const fakeMenu = (fields: any[]) => {
    const saved = state.menu;
    state.menu = { open: true, groups: [{ name: "MCP", fields }], groupIndex: 0, index: 0, notice: "" };
    return saved;
  };
  const char = (ch: string) => ({ kind: "char", ch }) as any;
  const demoServers = [
    { name: "demo", transport: "stdio" as const, command: "true", enabled: false },
  ];

  test("Enter on a server row opens its manage submenu instead of saving", () => {
    const savedMenu = fakeMenu([
      { key: "mcpState", label: "demo", value: "off", cycle: ["on", "off"], payload: "demo", hint: "" },
    ]);
    const savedView = state.mcpToolsFor;
    const savedManage = state.mcpManageFor;
    const savedForm = state.mcpForm;
    state.mcpForm = null;
    withConfig({ mcpServers: demoServers }, () => {
      try {
        handleMenuKey({ kind: "enter" } as any);
        expect(state.mcpManageFor).toBe("demo");
        // The tab's rows are now the management buttons for that server.
        const labels = state.menu!.groups[0].fields.map((f: any) => f.label);
        expect(labels).toEqual(["Connection", "edit settings", "reconnect", "tools", "delete server", "← servers"]);
      } finally {
        state.mcpToolsFor = savedView;
        state.mcpManageFor = savedManage;
        state.mcpForm = savedForm;
        state.menu = savedMenu;
      }
    });
  });

  test("Space on the manage rows runs them; the back row returns to the list", () => {
    const savedView = state.mcpToolsFor;
    const savedForm = state.mcpForm;
    withConfig({ mcpServers: demoServers }, () => {
      state.mcpManageFor = "demo";
      try {
        const rows = mcpMenuFields();
        const byLabel = Object.fromEntries(rows.map((r) => [r.label, r]));
        // "edit settings" opens the field form prefilled from the server.
        expect(handleMcpMenuKey(char(" "), byLabel["edit settings"] as any)).toBe(true);
        expect(state.mcpForm?.editing).toBe("demo");
        expect(state.mcpForm?.rows.map((r) => r.label)).toContain("command");
        closeMcpForm();
        expect(state.mcpManageFor).toBe("demo");
        expect(handleMcpMenuKey(char(" "), byLabel.tools as any)).toBe(true);
        expect(state.mcpToolsFor).toBe("demo");
        expect(handleMcpMenuKey(char(" "), byLabel["← servers"] as any)).toBe(true);
        expect(state.mcpManageFor).toBeNull();
        expect(state.mcpToolsFor).toBeNull();
        // Reconnect on a switched-off server reports instead of dialing.
        state.mcpManageFor = "demo";
        const offRows = mcpMenuFields();
        const reconnect = offRows.find((r) => r.label === "reconnect")!;
        const savedMenu = fakeMenu(offRows);
        try {
          expect(handleMcpMenuKey(char(" "), reconnect as any)).toBe(true);
          expect(state.menu!.notice).toContain("switched off");
        } finally {
          state.menu = savedMenu;
        }
      } finally {
        state.mcpForm = savedForm;
        state.mcpToolsFor = savedView;
        state.mcpManageFor = null;
      }
    });
  });

  test("clicking edit settings opens the settings form", () => {
    const savedMenu = fakeMenu([]);
    const savedView = state.mcpToolsFor;
    const savedForm = state.mcpForm;
    const savedManage = state.mcpManageFor;
    withConfig({ mcpServers: demoServers }, () => {
      try {
        state.mcpForm = null;
        state.mcpToolsFor = null;
        state.mcpManageFor = null;
        openMcpManage("demo");
        const editIndex = state.menu!.groups[0].fields.findIndex((f) => f.action === "mcpEditOne");
        const region = clickRegions.find((r) => r.menuGroup === 0 && r.menuField === editIndex);
        expect(region).toBeTruthy();
        handleMouse({
          kind: "mouse",
          button: 0,
          x: region!.xStart ?? 1,
          y: region!.start,
          press: true,
          motion: false,
        });
        expect((state.mcpForm as any)?.editing).toBe("demo");
      } finally {
        state.mcpForm = savedForm;
        state.mcpToolsFor = savedView;
        state.mcpManageFor = savedManage;
        state.menu = savedMenu;
      }
    });
  });
});

describe("menu switch click areas", () => {
  test("a switch row exposes a name region that selects and a pill region that flips", () => {
    const screen = renderScreen({
      ...menuShell(),
      menu: {
        open: true,
        groups: [{ name: "General", fields: [{ key: "model", label: "Model", value: "on", cycle: ["on", "off"], hint: "" }] }],
        groupIndex: 0,
        index: 0,
        notice: "",
      },
    } as any);
    const regions = screen.clickRegions.filter((r: any) => r.menuField === 0);
    expect(regions.length).toBe(2);
    const name = regions.find((r: any) => !r.fieldSwitch) as any;
    const pill = regions.find((r: any) => r.fieldSwitch) as any;
    expect(pill).toBeTruthy();
    // The pill sits right after the padded label; the name covers everything
    // before it, so a click on the label selects without flipping.
    expect(pill.xStart).toBe(name.xEnd + 1);
    expect(name.xStart).toBeLessThan(pill.xStart);
    // A plain (non-switch) row keeps one full-width region.
    const plain = renderScreen({
      ...menuShell(),
      menu: {
        open: true,
        groups: [{ name: "General", fields: [{ key: "model", label: "Model", value: "m", hint: "" }] }],
        groupIndex: 0,
        index: 0,
        notice: "",
      },
    } as any);
    expect(plain.clickRegions.filter((r: any) => r.menuField === 0).length).toBe(1);
  });
});

describe("mcp settings form", () => {
  const fakeMenu = (fields: any[]) => {
    const saved = state.menu;
    state.menu = { open: true, groups: [{ name: "MCP", fields }], groupIndex: 0, index: 0, notice: "" };
    return saved;
  };
  const char = (ch: string) => ({ kind: "char", ch }) as any;
  const setRow = (rows: any[], label: string, value: string) => {
    rows.find((r) => r.label === label)!.value = value;
  };

  test("switching transport with Space swaps the rows and keeps typed values", () => {
    const savedMenu = fakeMenu([]);
    const savedForm = state.mcpForm;
    withConfig({ mcpServers: [] }, () => {
      try {
        openMcpForm(null);
        const rows = state.mcpForm!.rows;
        setRow(rows, "name", "svc");
        setRow(rows, "command", "node server.js");
        const transport = rows.find((r) => r.label === "transport")!;
        expect(handleMcpMenuKey(char(" "), transport as any)).toBe(true);
        expect(transport.value).toBe("http");
        const after = state.mcpForm!.rows.map((r) => r.label);
        expect(after).toEqual(["name", "transport", "url", "headers", "enabled", "save server", "← servers"]);
        expect(state.mcpForm!.rows.find((r) => r.label === "name")!.value).toBe("svc");
        // And back to stdio the command + args rows return with their values.
        const transport2 = state.mcpForm!.rows.find((r) => r.label === "transport")!;
        expect(handleMcpMenuKey(char(" "), transport2 as any)).toBe(true);
        expect(state.mcpForm!.rows.find((r) => r.label === "command")!.value).toBe("node server.js");
      } finally {
        state.mcpForm = savedForm;
        state.menu = savedMenu;
      }
    });
  });

  test("an incomplete form says what is missing and changes nothing", () => {
    const savedMenu = fakeMenu([]);
    const savedForm = state.mcpForm;
    const savedServers = config.mcpServers;
    withConfig({ mcpServers: [] }, () => {
      try {
        openMcpForm(null);
        const rows = state.mcpForm!.rows;
        // Only a name: a stdio server still needs a command.
        setRow(rows, "name", "half");
        expect(saveMcpForm()).toContain("command");
        expect(config.mcpServers).toEqual([]);
        expect(state.mcpForm).not.toBeNull();
        // A name collision is refused too, naming the clash.
        setRow(rows, "command", "true");
        config.mcpServers.push({ name: "half", transport: "stdio", command: "x", enabled: false });
        expect(saveMcpForm()).toContain("already exists");
      } finally {
        config.mcpServers = savedServers;
        state.mcpForm = savedForm;
        state.menu = savedMenu;
      }
    });
  });

  test("Space on the back row discards the form; editing returns to manage", () => {
    const savedMenu = fakeMenu([]);
    const savedForm = state.mcpForm;
    const savedManage = state.mcpManageFor;
    withConfig(
      { mcpServers: [{ name: "demo", transport: "http" as const, url: "http://x/mcp", enabled: true }] },
      () => {
        try {
          openMcpForm("demo");
          const back = state.mcpForm!.rows.find((r) => r.label === "← manage")!;
          expect(back).toBeTruthy();
          // The http server opens with url filled and no command rows.
          expect(state.mcpForm!.rows.find((r) => r.label === "url")!.value).toBe("http://x/mcp");
          expect(state.mcpForm!.rows.some((r) => r.label === "command")).toBe(false);
          expect(handleMcpMenuKey(char(" "), back as any)).toBe(true);
          expect(state.mcpForm).toBeNull();
          expect(state.mcpManageFor).toBe("demo");
        } finally {
          state.mcpForm = savedForm;
          state.mcpManageFor = savedManage;
          state.menu = savedMenu;
        }
      },
    );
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
