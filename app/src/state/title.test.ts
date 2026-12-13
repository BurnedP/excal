import { describe, expect, it } from "vitest";
import { isScratchPath, suggestSaveFileName, windowTitle } from "./title";

describe("isScratchPath", () => {
  it("recognizes /scratch/ and /excal/scratch/ path segments", () => {
    expect(isScratchPath("/scratch/untitled-20261213-160500.excalidraw")).toBe(
      true,
    );
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500.excalidraw",
      ),
    ).toBe(true);
    expect(isScratchPath("/tmp/scratch/draft.excalidraw")).toBe(true);
  });

  it("rejects non-scratch paths and partial segment names", () => {
    expect(isScratchPath(null)).toBe(false);
    expect(isScratchPath("")).toBe(false);
    expect(isScratchPath("/home/user/docs/arch.excalidraw")).toBe(false);
    expect(isScratchPath("/home/user/scratchpad/arch.excalidraw")).toBe(false);
    expect(isScratchPath("/home/user/my-scratch.excalidraw")).toBe(false);
    expect(isScratchPath("/home/user/excal/scratch.excalidraw")).toBe(false);
  });
});

describe("windowTitle", () => {
  it("formats untitled window titles", () => {
    expect(windowTitle(null, false)).toBe("Untitled · excal");
    expect(windowTitle(null, true)).toBe("● Untitled · excal");
  });

  it("keeps Untitled title while path is inside a scratch directory", () => {
    expect(
      windowTitle("/scratch/untitled-20261213-160500.excalidraw", false),
    ).toBe("Untitled · excal");
    expect(
      windowTitle(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500.excalidraw",
        true,
      ),
    ).toBe("● Untitled · excal");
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

describe("suggestSaveFileName", () => {
  it("suggests untitled.excalidraw for null and scratch paths", () => {
    expect(suggestSaveFileName(null)).toBe("untitled.excalidraw");
    expect(
      suggestSaveFileName("/scratch/untitled-20261213-160500.excalidraw"),
    ).toBe("untitled.excalidraw");
    expect(
      suggestSaveFileName(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500.excalidraw",
      ),
    ).toBe("untitled.excalidraw");
  });

  it("suggests basename for real paths", () => {
    expect(suggestSaveFileName("/home/user/docs/arch.excalidraw")).toBe(
      "arch.excalidraw",
    );
    expect(suggestSaveFileName("/")).toBe("untitled.excalidraw");
  });
});
