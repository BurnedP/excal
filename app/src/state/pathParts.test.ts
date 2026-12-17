import { describe, expect, it } from "vitest";
import { isWindowsPath, splitPath } from "./pathParts";

describe("isWindowsPath", () => {
  it("recognises drive and UNC paths only", () => {
    expect(isWindowsPath("C:\\Users\\ana\\a.excalidraw")).toBe(true);
    expect(isWindowsPath("c:/work/a.excalidraw")).toBe(true);
    expect(isWindowsPath("\\\\server\\share\\a.excalidraw")).toBe(true);
    expect(isWindowsPath("/home/ana/a.excalidraw")).toBe(false);
    expect(isWindowsPath("/home/ana/C:\\x.excalidraw")).toBe(false);
    expect(isWindowsPath("a.excalidraw")).toBe(false);
  });
});

describe("splitPath", () => {
  it("splits POSIX paths on slash only", () => {
    expect(splitPath("/home/ana/a.excalidraw")).toEqual({
      dir: "/home/ana/",
      base: "a.excalidraw",
    });
    expect(splitPath("/home/ana/back\\slash.excalidraw")).toEqual({
      dir: "/home/ana/",
      base: "back\\slash.excalidraw",
    });
    expect(splitPath("/dir/")).toEqual({ dir: "/", base: "dir" });
    expect(splitPath("bare.excalidraw")).toEqual({ dir: "", base: "bare.excalidraw" });
    expect(splitPath("/")).toEqual({ dir: "", base: "" });
  });

  it("splits Windows paths on either separator", () => {
    expect(splitPath("C:\\Users\\ana\\a.excalidraw")).toEqual({
      dir: "C:\\Users\\ana\\",
      base: "a.excalidraw",
    });
    expect(splitPath("C:\\Users/ana\\a.excalidraw")).toEqual({
      dir: "C:\\Users/ana\\",
      base: "a.excalidraw",
    });
    expect(splitPath("C:\\Users\\ana\\docs\\")).toEqual({
      dir: "C:\\Users\\ana\\",
      base: "docs",
    });
    expect(splitPath("\\\\server\\share\\a.excalidraw")).toEqual({
      dir: "\\\\server\\share\\",
      base: "a.excalidraw",
    });
  });
});
