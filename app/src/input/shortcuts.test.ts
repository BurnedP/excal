import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatShortcut,
  getFileShortcutLabels,
  isMacPlatform,
} from "./shortcuts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isMacPlatform", () => {
  it("detects macOS from userAgentData.platform", () => {
    expect(isMacPlatform({ userAgentData: { platform: "macOS" } })).toBe(true);
    expect(isMacPlatform({ userAgentData: { platform: "Linux" } })).toBe(false);
    expect(isMacPlatform({ userAgentData: { platform: "Windows" } })).toBe(
      false,
    );
  });

  it("prefers userAgentData.platform over navigator.platform", () => {
    expect(
      isMacPlatform({
        userAgentData: { platform: "Linux" },
        platform: "MacIntel",
      }),
    ).toBe(false);
  });

  it("falls back to navigator.platform when userAgentData.platform is absent or empty", () => {
    expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isMacPlatform({ platform: "MacARM64" })).toBe(true);
    expect(
      isMacPlatform({ userAgentData: { platform: "" }, platform: "MacIntel" }),
    ).toBe(true);
    expect(isMacPlatform({ platform: "Linux x86_64" })).toBe(false);
    expect(isMacPlatform({ platform: "Win32" })).toBe(false);
  });

  it("falls back to userAgent when platform fields are absent", () => {
    expect(
      isMacPlatform({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      }),
    ).toBe(true);
    expect(
      isMacPlatform({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      }),
    ).toBe(false);
  });

  it("returns false when navigator is empty, null, or missing globally", () => {
    expect(isMacPlatform({})).toBe(false);
    expect(isMacPlatform(null)).toBe(false);
    vi.stubGlobal("navigator", undefined);
    expect(isMacPlatform()).toBe(false);
  });
});

describe("formatShortcut", () => {
  it("formats Ctrl shortcuts on non-macOS", () => {
    expect(formatShortcut({ key: "n" }, false)).toBe("Ctrl+N");
    expect(formatShortcut({ key: "o" }, false)).toBe("Ctrl+O");
    expect(formatShortcut({ key: "s" }, false)).toBe("Ctrl+S");
    expect(formatShortcut({ key: "s", shift: true }, false)).toBe(
      "Ctrl+Shift+S",
    );
  });

  it("formats Command shortcuts on macOS", () => {
    expect(formatShortcut({ key: "n" }, true)).toBe("⌘N");
    expect(formatShortcut({ key: "o" }, true)).toBe("⌘O");
    expect(formatShortcut({ key: "s" }, true)).toBe("⌘S");
    expect(formatShortcut({ key: "s", shift: true }, true)).toBe("⇧⌘S");
  });
});

describe("getFileShortcutLabels", () => {
  it("returns full set of non-macOS labels", () => {
    expect(getFileShortcutLabels(false)).toEqual({
      newBoard: "Ctrl+N",
      open: "Ctrl+O",
      save: "Ctrl+S",
      saveAs: "Ctrl+Shift+S",
    });
  });

  it("returns full set of macOS labels", () => {
    expect(getFileShortcutLabels(true)).toEqual({
      newBoard: "⌘N",
      open: "⌘O",
      save: "⌘S",
      saveAs: "⇧⌘S",
    });
  });

  it("uses runtime platform detection by default", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    expect(getFileShortcutLabels().newBoard).toBe("⌘N");

    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    expect(getFileShortcutLabels().newBoard).toBe("Ctrl+N");
  });
});
