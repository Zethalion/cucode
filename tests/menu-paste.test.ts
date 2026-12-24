import { describe, expect, test } from "bun:test";
import { config } from "../src/main";
import { handleMemoryKey, handleMenuKey, openMcpForm } from "../src/menu";
import { state } from "../src/sessions";

const paste = (text: string) => ({ kind: "paste", text }) as any;

describe("config menu paste", () => {
  test("pastes into an inline config field", () => {
    const saved = state.menu;
    try {
      state.menu = {
        open: true,
        groups: [{
          name: "Connection",
          fields: [{ key: "providerUrl", label: "Provider URL", value: "", hint: "" }],
        }],
        groupIndex: 0,
        index: 0,
        notice: "",
      };
      handleMenuKey(paste("https://example.com/v1\r\n"));
      expect(state.menu.groups[0].fields[0].value).toBe("https://example.com/v1");
    } finally {
      state.menu = saved;
    }
  });

  test("pastes a URL into the MCP add/edit form", () => {
    const savedMenu = state.menu;
    const savedForm = state.mcpForm;
    const savedManage = state.mcpManageFor;
    const savedTools = state.mcpToolsFor;
    const savedServers = config.mcpServers;
    try {
      config.mcpServers = [{ name: "demo", transport: "http", url: "", enabled: true }];
      state.mcpForm = null;
      state.mcpManageFor = null;
      state.mcpToolsFor = null;
      state.menu = {
        open: true,
        groups: [{ name: "MCP", fields: [] }],
        groupIndex: 0,
        index: 0,
        notice: "",
      };
      openMcpForm("demo");
      state.menu.index = state.menu.groups[0].fields.findIndex((field) => field.label === "url");
      handleMenuKey(paste("https://example.com/mcp\n"));
      expect((state.mcpForm as any)?.rows.find((row: any) => row.label === "url")?.value).toBe("https://example.com/mcp");
    } finally {
      config.mcpServers = savedServers;
      state.menu = savedMenu;
      state.mcpForm = savedForm;
      state.mcpManageFor = savedManage;
      state.mcpToolsFor = savedTools;
    }
  });

  test("paste replaces the system prompt in its editor", () => {
    const savedMenu = state.menu;
    const savedEditor = state.promptEdit;
    try {
      state.menu = {
        open: true,
        groups: [{
          name: "Context",
          fields: [{ key: "systemPrompt", label: "System prompt", value: "old", hint: "" }],
        }],
        groupIndex: 0,
        index: 0,
        notice: "",
      };
      handleMenuKey(paste("first line\r\nsecond line"));
      expect(state.promptEdit?.text).toBe("first line\nsecond line");
      expect(state.promptEdit?.anchor).toBeNull();
    } finally {
      state.menu = savedMenu;
      state.promptEdit = savedEditor;
    }
  });

  test("pastes into the memory edit form", () => {
    const saved = state.memoryPopup;
    try {
      state.memoryPopup = {
        mode: "edit",
        records: [],
        index: 0,
        notice: "",
        editId: null,
        editKind: "note",
        editTitle: "",
        editContent: "",
        editTags: "",
        editPinned: false,
        editField: 2,
      } as any;
      handleMemoryKey(paste("a pasted memory"));
      expect(state.memoryPopup!.editContent).toBe("a pasted memory");
    } finally {
      state.memoryPopup = saved;
    }
  });
});
