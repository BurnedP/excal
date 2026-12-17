import { describe, expect, it } from "vitest";
import { isScratchPath, suggestSaveFileName, windowTitle } from "./title";

describe("isScratchPath", () => {
  it("recognizes only exact scratch filenames under /excal/scratch/ or web /scratch/", () => {
    expect(
      isScratchPath("/scratch/untitled-20261213-160500-1-a1b2.excalidraw"),
    ).toBe(true);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-4211-a1b2.excalidraw",
      ),
    ).toBe(true);
    expect(
      isScratchPath(
        "C:\\Users\\u\\AppData\\Local\\excal\\scratch\\untitled-20261213-160500-99-0f9e.excalidraw",
      ),
    ).toBe(true);
  });

  it("rejects non-scratch paths, arbitrary /scratch/ folders, and files not matching the exact scratch filename format", () => {
    expect(isScratchPath(null)).toBe(false);
    expect(isScratchPath("")).toBe(false);
    expect(isScratchPath("/home/user/docs/arch.excalidraw")).toBe(false);
    expect(isScratchPath("/home/user/scratchpad/arch.excalidraw")).toBe(false);
    expect(isScratchPath("/home/user/my-scratch.excalidraw")).toBe(false);
    expect(isScratchPath("/home/user/excal/scratch.excalidraw")).toBe(false);
    expect(isScratchPath("/tmp/scratch/draft.excalidraw")).toBe(false);
    expect(
      isScratchPath(
        "/home/user/scratch/untitled-20261213-160500-4211-a1b2.excalidraw",
      ),
    ).toBe(false);
    expect(
      isScratchPath("/home/user/.local/share/excal/scratch/draft.excalidraw"),
    ).toBe(false);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-notes.excalidraw",
      ),
    ).toBe(false);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500.excalidraw",
      ),
    ).toBe(false);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-4211-zzzz.excalidraw",
      ),
    ).toBe(false);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-4211-a1b2c.excalidraw",
      ),
    ).toBe(false);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-abc-a1b2.excalidraw",
      ),
    ).toBe(false);
    expect(
      isScratchPath(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-4211-a1b2.json",
      ),
    ).toBe(false);
    expect(isScratchPath("/scratch/draft.excalidraw")).toBe(false);
    expect(isScratchPath("/scratch/untitled-notes.excalidraw")).toBe(false);
    expect(isScratchPath("/scratch/untitled-20261213-160500.excalidraw")).toBe(
      false,
    );
    expect(isScratchPath("/scratch/untitled-dir/file.excalidraw")).toBe(false);
  });
});

describe("windowTitle", () => {
  it("formats untitled window titles", () => {
    expect(windowTitle(null, false)).toBe("Untitled · excal");
    expect(windowTitle(null, true)).toBe("● Untitled · excal");
  });

  it("keeps Untitled title while path is inside a scratch directory", () => {
    expect(
      windowTitle("/scratch/untitled-20261213-160500-1-a1b2.excalidraw", false),
    ).toBe("Untitled · excal");
    expect(
      windowTitle(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-4211-a1b2.excalidraw",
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

  it("extracts basename from Windows paths", () => {
    expect(windowTitle("C:\\Users\\ana\\arch.excalidraw", false)).toBe(
      "arch.excalidraw · excal",
    );
    expect(windowTitle("\\\\server\\share\\arch.excalidraw", true)).toBe(
      "● arch.excalidraw · excal",
    );
    expect(suggestSaveFileName("C:\\Users\\ana\\arch.excalidraw")).toBe(
      "arch.excalidraw",
    );
  });

  it("treats Windows scratch paths as untitled", () => {
    const scratch =
      "C:\\Users\\ana\\AppData\\Local\\excal\\scratch\\untitled-20261217-090000-42-beef.excalidraw";
    expect(isScratchPath(scratch)).toBe(true);
    expect(windowTitle(scratch, false)).toBe("Untitled · excal");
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
      suggestSaveFileName("/scratch/untitled-20261213-160500-1-a1b2.excalidraw"),
    ).toBe("untitled.excalidraw");
    expect(
      suggestSaveFileName(
        "/home/user/.local/share/excal/scratch/untitled-20261213-160500-4211-a1b2.excalidraw",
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
