import { describe, expect, it, vi } from "vitest";
import type { FileDoc } from "../host/types";
import {
  assignScratchPath,
  createInitialDocState,
  edited,
  externalChange,
  loaded,
  saveStarted,
  type DocState,
} from "./doc";
import {
  conflictCopyPath,
  executeCloseFlow,
  formatTimestamp,
  planCloseAction,
  type CloseSaveResult,
} from "./close";

function makeDoc(overrides: Partial<FileDoc> = {}): FileDoc {
  return {
    path: "/home/user/docs/arch.excalidraw",
    contents: '{"type":"excalidraw","elements":[]}',
    hash: "hash-v1",
    mtimeMs: 1000,
    ...overrides,
  };
}

describe("formatTimestamp", () => {
  it("formats local date as YYYYMMDD-HHMMSS", () => {
    const fixed = new Date(2026, 11, 13, 9, 5, 4);
    expect(formatTimestamp(fixed)).toBe("20261213-090504");
  });
});

describe("conflictCopyPath", () => {
  const fixed = new Date(2026, 11, 13, 16, 5, 9);

  it("places conflict copy next to a .excalidraw file with 4 random hex chars", () => {
    const p1 = conflictCopyPath("/home/user/docs/arch.excalidraw", fixed);
    const p2 = conflictCopyPath("/home/user/docs/arch.excalidraw", fixed);
    expect(p1).toMatch(
      /^\/home\/user\/docs\/arch\.conflict-20261213-160509-[0-9a-f]{4}\.excalidraw$/,
    );
    expect(p2).toMatch(
      /^\/home\/user\/docs\/arch\.conflict-20261213-160509-[0-9a-f]{4}\.excalidraw$/,
    );
    // Two calls in the same second should not collide (4 hex chars -> 1/65536 collision chance; try up to 5)
    const unique = new Set(
      Array.from({ length: 5 }, () =>
        conflictCopyPath("/home/user/docs/arch.excalidraw", fixed),
      ),
    );
    expect(unique.size).toBeGreaterThan(1);
  });

  it("handles dotted names, root paths, bare names, and non-.excalidraw names", () => {
    expect(conflictCopyPath("/dir/my.v2.excalidraw", fixed, "a1b2")).toBe(
      "/dir/my.v2.conflict-20261213-160509-a1b2.excalidraw",
    );
    expect(conflictCopyPath("/arch.excalidraw", fixed, "a1b2")).toBe(
      "/arch.conflict-20261213-160509-a1b2.excalidraw",
    );
    expect(conflictCopyPath("arch.excalidraw", fixed, "a1b2")).toBe(
      "arch.conflict-20261213-160509-a1b2.excalidraw",
    );
    expect(conflictCopyPath("/dir/diagram.json", fixed, "a1b2")).toBe(
      "/dir/diagram.json.conflict-20261213-160509-a1b2.excalidraw",
    );
    expect(conflictCopyPath("/dir/.excalidraw", fixed, "a1b2")).toBe(
      "/dir/untitled.conflict-20261213-160509-a1b2.excalidraw",
    );
  });

  it("keeps the conflict copy next to a Windows file", () => {
    const fixed = new Date(2026, 11, 13, 16, 5, 9);
    expect(
      conflictCopyPath("C:\\Users\\ana\\plan.excalidraw", fixed, "a1b2"),
    ).toBe("C:\\Users\\ana\\plan.conflict-20261213-160509-a1b2.excalidraw");
    expect(
      conflictCopyPath("\\\\server\\share\\plan.excalidraw", fixed, "a1b2"),
    ).toBe("\\\\server\\share\\plan.conflict-20261213-160509-a1b2.excalidraw");
    expect(conflictCopyPath("D:/work/plan.excalidraw", fixed, "a1b2")).toBe(
      "D:/work/plan.conflict-20261213-160509-a1b2.excalidraw",
    );
  });

  it("treats a backslash in a POSIX file name as part of the name", () => {
    const fixed = new Date(2026, 11, 13, 16, 5, 9);
    expect(conflictCopyPath("/dir/a\\b.excalidraw", fixed, "a1b2")).toBe(
      "/dir/a\\b.conflict-20261213-160509-a1b2.excalidraw",
    );
  });
});

describe("planCloseAction", () => {
  const fixed = new Date(2026, 11, 13, 16, 5, 9);

  it("returns noop for clean documents", () => {
    expect(planCloseAction(createInitialDocState(), fixed)).toEqual({
      kind: "noop",
    });
    expect(planCloseAction(loaded(makeDoc(), 1), fixed)).toEqual({
      kind: "noop",
    });
  });

  it("saves directly when dirty with a real or scratch path", () => {
    const dirtyFile = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    expect(planCloseAction(dirtyFile, fixed)).toEqual({
      kind: "save",
      targetPath: "/home/user/docs/arch.excalidraw",
      expectedHash: "h1",
    });

    const dirtyScratch = assignScratchPath(
      edited(createInitialDocState(0), 1),
      "/scratch/untitled-20261213-160500.excalidraw",
    );
    expect(planCloseAction(dirtyScratch, fixed)).toEqual({
      kind: "save",
      targetPath: "/scratch/untitled-20261213-160500.excalidraw",
      expectedHash: null,
    });
  });

  it("falls back to saveToScratch if dirty before scratch path resolves", () => {
    const dirtyUntitled = edited(createInitialDocState(0), 1);
    expect(planCloseAction(dirtyUntitled, fixed)).toEqual({
      kind: "saveToScratch",
    });
  });

  it("plans save when still in saving status with a path", () => {
    const saving = saveStarted(edited(loaded(makeDoc({ hash: "h1" }), 1), 2));
    expect(planCloseAction(saving, fixed)).toEqual({
      kind: "save",
      targetPath: "/home/user/docs/arch.excalidraw",
      expectedHash: "h1",
    });
  });

  it("writes a conflict copy beside the file with expectedHash null when in conflict", () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const { state: conflicted } = externalChange(
      dirty,
      makeDoc({ hash: "h-disk" }),
    );
    expect(planCloseAction(conflicted, fixed, "c0de")).toEqual({
      kind: "saveConflictCopy",
      targetPath: "/home/user/docs/arch.conflict-20261213-160509-c0de.excalidraw",
      expectedHash: null,
    });
  });

  it("falls back to saveToScratch if somehow in conflict without a path", () => {
    const malformed = {
      ...createInitialDocState(0),
      status: "conflict" as const,
    };
    expect(planCloseAction(malformed, fixed, "ab12")).toEqual({
      kind: "saveToScratch",
    });
  });
});

describe("executeCloseFlow (v3 close rules, #1)", () => {
  const fixed = new Date(2026, 11, 13, 16, 5, 9);

  function okResult(state: DocState): CloseSaveResult {
    return { ok: true, conflict: false, reason: null, state };
  }

  function failResult(
    state: DocState,
    reason: string,
    conflict = false,
  ): CloseSaveResult {
    return { ok: false, conflict, reason, state };
  }

  it("cancels autosave, awaits in-flight save, and returns true for clean docs", async () => {
    const order: string[] = [];
    const clean = loaded(makeDoc(), 1);
    const allowed = await executeCloseFlow({
      getState: () => clean,
      cancelAutosave: () => order.push("cancel"),
      waitForInFlightSave: async () => {
        order.push("await");
      },
      saveDoc: vi.fn(),
      freshScratchPath: vi.fn(),
      saveConflictCopy: vi.fn(),
      onCloseFailed: vi.fn(),
    });
    expect(allowed).toBe(true);
    expect(order).toEqual(["cancel", "await"]);
  });

  it("saves dirty doc and returns true when write lands", async () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const saveDoc = vi.fn(async () => okResult(loaded(makeDoc({ hash: "h2" }), 2)));
    const onCloseFailed = vi.fn();

    const allowed = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc,
      freshScratchPath: vi.fn(),
      saveConflictCopy: vi.fn(),
      onCloseFailed,
    });
    expect(allowed).toBe(true);
    expect(saveDoc).toHaveBeenCalledWith("/home/user/docs/arch.excalidraw", "h1");
    expect(onCloseFailed).not.toHaveBeenCalled();
  });

  it("falls back to fresh scratchPath with expectedHash null on non-conflict save failure", async () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const freshScratchPath = vi.fn(
      async () => "/home/u/.local/share/excal/scratch/untitled-20261213-160509-1-f00d.excalidraw",
    );
    const saveDoc = vi
      .fn()
      .mockResolvedValueOnce(failResult(dirty, "read-only directory"))
      .mockResolvedValueOnce(okResult(dirty));
    const onCloseFailed = vi.fn();

    const allowed = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc,
      freshScratchPath,
      saveConflictCopy: vi.fn(),
      onCloseFailed,
    });
    expect(allowed).toBe(true);
    expect(freshScratchPath).toHaveBeenCalledTimes(1);
    expect(saveDoc).toHaveBeenNthCalledWith(
      2,
      "/home/u/.local/share/excal/scratch/untitled-20261213-160509-1-f00d.excalidraw",
      null,
    );
    expect(onCloseFailed).not.toHaveBeenCalled();
  });

  it("returns false and calls onCloseFailed when both primary save and scratch fallback fail", async () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const saveDoc = vi
      .fn()
      .mockResolvedValueOnce(failResult(dirty, "disk full"))
      .mockResolvedValueOnce(failResult(dirty, "no space left on device"));
    const onCloseFailed = vi.fn();

    const allowed = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc,
      freshScratchPath: async () => "/home/u/.local/share/excal/scratch/untitled-1.excalidraw",
      saveConflictCopy: vi.fn(),
      onCloseFailed,
    });
    expect(allowed).toBe(false);
    expect(onCloseFailed).toHaveBeenCalledWith("no space left on device");
  });

  it("returns false and calls onCloseFailed when freshScratchPath throws", async () => {
    const dirtyUntitled = edited(createInitialDocState(0), 1);
    const onCloseFailed = vi.fn();

    const allowed = await executeCloseFlow({
      getState: () => dirtyUntitled,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc: vi.fn(),
      freshScratchPath: async () => {
        throw new Error("cannot create scratch dir");
      },
      saveConflictCopy: vi.fn(),
      onCloseFailed,
    });
    expect(allowed).toBe(false);
    expect(onCloseFailed).toHaveBeenCalledWith("cannot create scratch dir");
  });

  it("writes conflict copy when save hits Conflict and returns false if conflict copy throws", async () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const conflicted = { ...dirty, status: "conflict" as const };
    const saveDoc = vi.fn(async () => failResult(conflicted, "conflict", true));
    const saveConflictCopy = vi.fn(async () => {});
    const onCloseFailed = vi.fn();

    const allowed = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc,
      freshScratchPath: vi.fn(),
      saveConflictCopy,
      onCloseFailed,
      now: () => fixed,
      suffix: () => "cafe",
    });
    expect(allowed).toBe(true);
    expect(saveConflictCopy).toHaveBeenCalledWith(
      "/home/user/docs/arch.conflict-20261213-160509-cafe.excalidraw",
    );

    const throwingConflict = vi.fn(async () => {
      throw new Error("permission denied");
    });
    const blocked = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc,
      freshScratchPath: vi.fn(),
      saveConflictCopy: throwingConflict,
      onCloseFailed,
      now: () => fixed,
      suffix: () => "dead",
    });
    expect(blocked).toBe(false);
    expect(onCloseFailed).toHaveBeenCalledWith("permission denied");
  });

  it("returns false when already in conflict and conflict-copy write throws", async () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const { state: conflicted } = externalChange(dirty, makeDoc({ hash: "h-ext" }));
    const onCloseFailed = vi.fn();

    const ok = await executeCloseFlow({
      getState: () => conflicted,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc: vi.fn(),
      freshScratchPath: vi.fn(),
      saveConflictCopy: async () => {},
      onCloseFailed,
      now: () => fixed,
      suffix: () => "1234",
    });
    expect(ok).toBe(true);

    const blocked = await executeCloseFlow({
      getState: () => conflicted,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc: vi.fn(),
      freshScratchPath: vi.fn(),
      saveConflictCopy: async () => {
        throw "read-only filesystem";
      },
      onCloseFailed,
      now: () => fixed,
      suffix: () => "5678",
    });
    expect(blocked).toBe(false);
    expect(onCloseFailed).toHaveBeenCalledWith("read-only filesystem");
  });

  it("handles null reasons and missing state path on fallback paths", async () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const onCloseFailed = vi.fn();
    const saveDoc = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        conflict: false,
        reason: null,
        state: dirty,
      })
      .mockResolvedValueOnce({
        ok: false,
        conflict: false,
        reason: null,
        state: dirty,
      });

    const allowed = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc,
      freshScratchPath: async () => "/scratch/untitled-fallback.excalidraw",
      saveConflictCopy: vi.fn(),
      onCloseFailed,
    });
    expect(allowed).toBe(false);
    expect(onCloseFailed).toHaveBeenCalledWith("Unknown save error");

    const saveConflictCopy = vi.fn(async () => {});
    const conflictNoPath = await executeCloseFlow({
      getState: () => dirty,
      cancelAutosave: vi.fn(),
      waitForInFlightSave: async () => {},
      saveDoc: async () => ({
        ok: false,
        conflict: true,
        reason: null,
        state: { ...dirty, path: null },
      }),
      freshScratchPath: vi.fn(),
      saveConflictCopy,
      onCloseFailed: vi.fn(),
      now: () => fixed,
      suffix: () => "abcd",
    });
    expect(conflictNoPath).toBe(true);
    expect(saveConflictCopy).toHaveBeenCalledWith(
      "/home/user/docs/arch.conflict-20261213-160509-abcd.excalidraw",
    );
  });
});
