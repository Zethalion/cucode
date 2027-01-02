import { afterEach, describe, expect, test } from "bun:test";
import { handleMenuKey } from "../src/menu";
import { state } from "../src/sessions";

const previousMenu = state.menu;

afterEach(() => {
  state.menu = previousMenu;
});

function openMenu(): void {
  state.menu = {
    open: true,
    groups: [
      {
        name: "One",
        fields: [
          { key: "model", label: "Model", value: "a" },
          { key: "apiKey", label: "API key", value: "b" },
        ],
      },
      {
        name: "Two",
        fields: [{ key: "model", label: "Model", value: "c" }],
      },
    ],
    groupIndex: 0,
    index: 0,
    notice: "",
  } as any;
}

describe("config menu submenu name bar", () => {
  test("left and right switch submenus only after Up selects the name bar", () => {
    openMenu();

    handleMenuKey({ kind: "right" } as any);
    expect(state.menu?.groupIndex).toBe(0);
    expect(state.menu?.index).toBe(0);

    handleMenuKey({ kind: "up" } as any);
    expect(state.menu?.index).toBe(-1);

    handleMenuKey({ kind: "right" } as any);
    expect(state.menu?.groupIndex).toBe(1);
    expect(state.menu?.index).toBe(-1);

    handleMenuKey({ kind: "left" } as any);
    expect(state.menu?.groupIndex).toBe(0);
    expect(state.menu?.index).toBe(-1);

    handleMenuKey({ kind: "down" } as any);
    expect(state.menu?.index).toBe(0);
  });

  test("Up moves through fields before selecting the name bar", () => {
    openMenu();
    state.menu!.index = 1;

    handleMenuKey({ kind: "up" } as any);
    expect(state.menu?.index).toBe(0);
    handleMenuKey({ kind: "up" } as any);
    expect(state.menu?.index).toBe(-1);
    handleMenuKey({ kind: "up" } as any);
    expect(state.menu?.index).toBe(-1);
  });
});
