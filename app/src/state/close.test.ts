import { describe, expect, it } from "vitest";
import type { FileDoc } from "../host/types";
import {
  assignScratchPath,
  createInitialDocState,
  edited,
  externalChange,
  loaded,
  saveStarted,
} from "./doc";
import { conflictCopyPath, formatTimestamp, planCloseAction } from "./close";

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

  it("places conflict copy next to a .excalidraw file", () => {
    expect(conflictCopyPath("/home/user/docs/arch.excalidraw", fixed)).toBe(
      "/home/user/docs/arch.conflict-20261213-160509.excalidraw",
    );
  });

  it("handles dotted names, root paths, bare names, and non-.excalidraw names", () => {
    expect(conflictCopyPath("/dir/my.v2.excalidraw", fixed)).toBe(
      "/dir/my.v2.conflict-20261213-160509.excalidraw",
    );
    expect(conflictCopyPath("/arch.excalidraw", fixed)).toBe(
      "/arch.conflict-20261213-160509.excalidraw",
    );
    expect(conflictCopyPath("arch.excalidraw", fixed)).toBe(
      "arch.conflict-20261213-160509.excalidraw",
    );
    expect(conflictCopyPath("/dir/diagram.json", fixed)).toBe(
      "/dir/diagram.json.conflict-20261213-160509.excalidraw",
    );
    expect(conflictCopyPath("/dir/.excalidraw", fixed)).toBe(
      "/dir/untitled.conflict-20261213-160509.excalidraw",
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
    expect(planCloseAction(conflicted, fixed)).toEqual({
      kind: "saveConflictCopy",
      targetPath: "/home/user/docs/arch.conflict-20261213-160509.excalidraw",
      expectedHash: null,
    });
  });

  it("falls back to saveToScratch if somehow in conflict without a path", () => {
    const malformed = {
      ...createInitialDocState(0),
      status: "conflict" as const,
    };
    expect(planCloseAction(malformed, fixed)).toEqual({
      kind: "saveToScratch",
    });
  });
});
