import { describe, expect, it } from "vitest";
import {
  installSelectionColorCache,
  isSelectionColorSource,
  type StyledElement,
  type StyleHost,
  type StyleLike,
  SELECTION_COLOR_PROPERTY,
  themeKey,
} from "./oxreactSelectionColorWorkaround";

interface FakeElement extends StyledElement {
  className: string;
  parent?: FakeElement;
}

function element(tagName: string, className: string, parent?: FakeElement): FakeElement {
  const node: FakeElement = {
    tagName,
    className,
    parent,
    classList: { contains: (token: string) => node.className.split(/\s+/).includes(token) },
    closest(selector: string) {
      const token = selector.replace(/^\./, "");
      let at: FakeElement | undefined = node;
      while (at) {
        if (at.className.split(/\s+/).includes(token)) return at;
        at = at.parent;
      }
      return null;
    },
  };
  return node;
}

/** A window whose getComputedStyle counts calls and reads colours by theme. */
function fakeHost() {
  const calls: { element: StyledElement; pseudo?: string | null }[] = [];
  const host: StyleHost = {
    getComputedStyle(target: StyledElement, pseudo?: string | null): StyleLike & { columnGap: string } {
      calls.push({ element: target, pseudo });
      const dark = themeKey(target)?.includes("theme--dark");
      return {
        columnGap: "8px",
        getPropertyValue(name: string) {
          if (name === SELECTION_COLOR_PROPERTY) return dark ? " #b4b0ff" : " #6965db";
          return name === "color" ? "rgb(0, 0, 0)" : "";
        },
      };
    },
  };
  return { host, calls };
}

describe("isSelectionColorSource", () => {
  it("accepts Excalidraw's container and interactive canvas only", () => {
    const container = element("DIV", "excalidraw excalidraw-container");
    expect(isSelectionColorSource(container)).toBe(true);
    expect(isSelectionColorSource(element("CANVAS", "excalidraw__canvas interactive", container))).toBe(true);
    expect(isSelectionColorSource(element("CANVAS", "excalidraw__canvas static", container))).toBe(false);
    expect(isSelectionColorSource(element("DIV", "App-toolbar", container))).toBe(false);
    expect(isSelectionColorSource(null)).toBe(false);
  });
});

describe("installSelectionColorCache", () => {
  it("reads --color-selection once per theme", () => {
    const { host, calls } = fakeHost();
    const container = element("DIV", "excalidraw excalidraw-container");
    installSelectionColorCache(host);
    for (let i = 0; i < 5; i++) {
      expect(host.getComputedStyle(container).getPropertyValue(SELECTION_COLOR_PROPERTY)).toBe(" #6965db");
    }
    expect(calls).toHaveLength(1);
    container.className = "excalidraw excalidraw-container theme--dark";
    expect(host.getComputedStyle(container).getPropertyValue(SELECTION_COLOR_PROPERTY)).toBe(" #b4b0ff");
    expect(host.getComputedStyle(container).getPropertyValue(SELECTION_COLOR_PROPERTY)).toBe(" #b4b0ff");
    expect(calls).toHaveLength(2);
  });

  it("follows the container's theme from the interactive canvas", () => {
    const { host, calls } = fakeHost();
    const container = element("DIV", "excalidraw");
    const canvas = element("CANVAS", "excalidraw__canvas interactive", container);
    installSelectionColorCache(host);
    expect(host.getComputedStyle(canvas).getPropertyValue(SELECTION_COLOR_PROPERTY)).toBe(" #6965db");
    container.className = "excalidraw theme--dark";
    expect(host.getComputedStyle(canvas).getPropertyValue(SELECTION_COLOR_PROPERTY)).toBe(" #b4b0ff");
    expect(calls).toHaveLength(2);
  });

  it("does not compute the style until something else is read, then delegates", () => {
    const { host, calls } = fakeHost();
    const container = element("DIV", "excalidraw");
    installSelectionColorCache(host);
    const style = host.getComputedStyle(container) as StyleLike & { columnGap: string };
    expect(calls).toHaveLength(0);
    expect(style.getPropertyValue("color")).toBe("rgb(0, 0, 0)");
    expect(style.columnGap).toBe("8px");
    expect(calls).toHaveLength(1);
  });

  it("passes other elements and pseudo-elements straight through", () => {
    const { host, calls } = fakeHost();
    const container = element("DIV", "excalidraw");
    const toolbar = element("DIV", "App-toolbar", container);
    installSelectionColorCache(host);
    host.getComputedStyle(toolbar).getPropertyValue(SELECTION_COLOR_PROPERTY);
    host.getComputedStyle(toolbar).getPropertyValue(SELECTION_COLOR_PROPERTY);
    host.getComputedStyle(container, "::before").getPropertyValue(SELECTION_COLOR_PROPERTY);
    expect(calls).toHaveLength(3);
    expect(calls[2].pseudo).toBe("::before");
  });

  it("restores the original function", () => {
    const { host } = fakeHost();
    const original = host.getComputedStyle;
    const restore = installSelectionColorCache(host);
    expect(host.getComputedStyle).not.toBe(original);
    restore();
    expect(host.getComputedStyle).toBe(original);
  });
});
