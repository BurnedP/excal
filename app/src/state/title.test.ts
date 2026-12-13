import { describe, expect, it } from "vitest";
import { windowTitle } from "./title";

describe("windowTitle", () => {
  it("formats untitled window titles", () => {
    expect(windowTitle(null, false)).toBe("Untitled · excal");
    expect(windowTitle(null, true)).toBe("● Untitled · excal");
  });

  it("extracts basename from POSIX paths", () => {
    expect(windowTitle("/home/user/docs/arch.excalidraw", false)).toBe(
      "arch.excalidraw · excal",
    );
    expect(windowTitle("/home/user/docs/arch.excalidraw", true)).toBe(
      "● arch.excalidraw · excal",
    );
  });

  it("handles bare filenames and edge-case paths", () => {
    expect(windowTitle("demo.excalidraw", false)).toBe("demo.excalidraw · excal");
    expect(windowTitle("/fixtures/demo.excalidraw/", false)).toBe(
      "demo.excalidraw · excal",
    );
    expect(windowTitle("/", false)).toBe("Untitled · excal");
    expect(windowTitle("", true)).toBe("● Untitled · excal");
  });
});
