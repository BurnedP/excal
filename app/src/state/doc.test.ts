import { describe, expect, it } from "vitest";
import { HostError, type FileDoc } from "../host/types";
import {
  assignScratchPath,
  createInitialDocState,
  edited,
  externalChange,
  isDocDirty,
  keepMine,
  loaded,
  loadFromDisk,
  saveFailed,
  saveStarted,
  saveSucceeded,
  syncSceneVersion,
} from "./doc";

function makeDoc(overrides: Partial<FileDoc> = {}): FileDoc {
  return {
    path: "/home/user/diagram.excalidraw",
    contents: '{"type":"excalidraw","elements":[]}',
    hash: "hash-v1",
    mtimeMs: 1000,
    ...overrides,
  };
}

describe("doc state machine", () => {
  it("creates an empty clean initial state", () => {
    const state = createInitialDocState();
    expect(state).toEqual({
      path: null,
      lastKnownHash: null,
      savedSceneVersion: 0,
      currentSceneVersion: 0,
      status: "clean",
      pendingDiskDoc: null,
      error: null,
    });
    expect(isDocDirty(state)).toBe(false);
  });

  it("loads a document into clean state without mutating inputs", () => {
    const doc = makeDoc();
    const state = loaded(doc, 7);
    expect(state).toEqual({
      path: doc.path,
      lastKnownHash: "hash-v1",
      savedSceneVersion: 7,
      currentSceneVersion: 7,
      status: "clean",
      pendingDiskDoc: null,
      error: null,
    });
  });

  it("marks document dirty on edit and ignores duplicate scene versions", () => {
    const initial = loaded(makeDoc(), 10);
    const unchanged = edited(initial, 10);
    expect(unchanged).toBe(initial);

    const dirty = edited(initial, 11);
    expect(dirty).not.toBe(initial);
    expect(initial.status).toBe("clean");
    expect(dirty.status).toBe("dirty");
    expect(dirty.currentSceneVersion).toBe(11);
    expect(dirty.savedSceneVersion).toBe(10);
    expect(isDocDirty(dirty)).toBe(true);

    const backToSaved = edited(dirty, 10);
    expect(backToSaved.status).toBe("clean");
  });

  it("handles save lifecycle: clean -> dirty -> saving -> clean", () => {
    const s0 = loaded(makeDoc({ hash: "h1" }), 1);
    const s1 = edited(s0, 2);
    const s2 = saveStarted(s1);
    expect(s2.status).toBe("saving");
    expect(isDocDirty(s2)).toBe(true);

    const savedDoc = makeDoc({ hash: "h2", mtimeMs: 2000 });
    const s3 = saveSucceeded(s2, savedDoc, 2);
    expect(s3.status).toBe("clean");
    expect(s3.lastKnownHash).toBe("h2");
    expect(s3.savedSceneVersion).toBe(2);
    expect(s3.currentSceneVersion).toBe(2);
    expect(isDocDirty(s3)).toBe(false);
  });

  it("stays dirty if edited while saving", () => {
    const s0 = loaded(makeDoc({ hash: "h1" }), 1);
    const s1 = edited(s0, 2);
    const s2 = saveStarted(s1);
    const s3 = edited(s2, 3);
    expect(s3.status).toBe("saving");
    expect(s3.currentSceneVersion).toBe(3);

    const s4 = saveSucceeded(s3, makeDoc({ hash: "h2" }), 2);
    expect(s4.status).toBe("dirty");
    expect(s4.savedSceneVersion).toBe(2);
    expect(s4.currentSceneVersion).toBe(3);
    expect(s4.lastKnownHash).toBe("h2");
  });

  it("ignores externalChange when hash matches lastKnownHash (own write)", () => {
    const doc = makeDoc({ hash: "h2" });
    const s0 = loaded(doc, 5);
    const res = externalChange(s0, makeDoc({ hash: "h2", mtimeMs: 9999 }));
    expect(res.action).toBe("ignore");
    expect(res.state).toBe(s0);
  });

  it("applies externalChange when clean and hash differs", () => {
    const s0 = loaded(makeDoc({ hash: "h1" }), 5);
    const diskDoc = makeDoc({ hash: "h2", mtimeMs: 2000 });
    const res = externalChange(s0, diskDoc);
    expect(res.action).toBe("apply");
    expect(res.state.status).toBe("clean");
    expect(res.state.lastKnownHash).toBe("h2");

    const synced = syncSceneVersion(res.state, 9);
    expect(synced.savedSceneVersion).toBe(9);
    expect(synced.currentSceneVersion).toBe(9);
  });

  it("prompts on externalChange when dirty or saving", () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const diskDoc = makeDoc({ hash: "h-ext" });
    const dirtyRes = externalChange(dirty, diskDoc);
    expect(dirtyRes.action).toBe("prompt");
    expect(dirtyRes.state.status).toBe("conflict");
    expect(dirtyRes.state.pendingDiskDoc).toEqual(diskDoc);

    const saving = saveStarted(dirty);
    const savingRes = externalChange(saving, diskDoc);
    expect(savingRes.action).toBe("prompt");
    expect(savingRes.state.status).toBe("conflict");
    expect(savingRes.state.pendingDiskDoc).toEqual(diskDoc);
  });

  it("preserves conflict status when user edits during conflict", () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const { state: conflicted } = externalChange(dirty, makeDoc({ hash: "h-ext" }));
    const editedInConflict = edited(conflicted, 3);
    expect(editedInConflict.status).toBe("conflict");
    expect(editedInConflict.currentSceneVersion).toBe(3);
  });

  it("preserves conflict when saveSucceeded arrives after a newer externalChange", () => {
    const saving = saveStarted(edited(loaded(makeDoc({ hash: "h1" }), 1), 2));
    const extDoc = makeDoc({ hash: "h-ext" });
    const { state: conflicted } = externalChange(saving, extDoc);
    const afterSave = saveSucceeded(conflicted, makeDoc({ hash: "h-mine" }), 2);
    expect(afterSave.status).toBe("conflict");
    expect(afterSave.pendingDiskDoc).toEqual(extDoc);
  });

  it("handles conflict -> keepMine -> save cleanly", () => {
    const s0 = loaded(makeDoc({ hash: "h1" }), 1);
    const s1 = edited(s0, 2);
    const diskDoc = makeDoc({ hash: "h-disk", mtimeMs: 3000 });
    const { state: s2, action } = externalChange(s1, diskDoc);
    expect(action).toBe("prompt");
    expect(s2.status).toBe("conflict");

    const s3 = keepMine(s2, diskDoc);
    expect(s3.status).toBe("dirty");
    expect(s3.lastKnownHash).toBe("h-disk");
    expect(s3.pendingDiskDoc).toBeNull();
    expect(s3.currentSceneVersion).toBe(2);

    const s4 = saveStarted(s3);
    const saved = makeDoc({ hash: "h-mine-saved", mtimeMs: 4000 });
    const s5 = saveSucceeded(s4, saved, 2);
    expect(s5.status).toBe("clean");
    expect(s5.lastKnownHash).toBe("h-mine-saved");
  });

  it("handles conflict -> loadFromDisk cleanly", () => {
    const s0 = loaded(makeDoc({ hash: "h1" }), 1);
    const s1 = edited(s0, 2);
    const diskDoc = makeDoc({ hash: "h-disk", mtimeMs: 3000 });
    const { state: s2 } = externalChange(s1, diskDoc);

    const s3 = loadFromDisk(s2, diskDoc, 12);
    expect(s3.status).toBe("clean");
    expect(s3.lastKnownHash).toBe("h-disk");
    expect(s3.savedSceneVersion).toBe(12);
    expect(s3.currentSceneVersion).toBe(12);
    expect(s3.pendingDiskDoc).toBeNull();

    const s4 = loadFromDisk(s2, diskDoc);
    expect(s4.savedSceneVersion).toBe(1);
    expect(s4.currentSceneVersion).toBe(1);
  });

  it("handles saveFailed with HostError Conflict", () => {
    const s0 = saveStarted(edited(loaded(makeDoc({ hash: "h1" }), 1), 2));
    const diskDoc = makeDoc({ hash: "h-disk" });
    const err = new HostError("Conflict", "disk diverged", diskDoc);

    const s1 = saveFailed(s0, err);
    expect(s1.status).toBe("conflict");
    expect(s1.pendingDiskDoc).toEqual(diskDoc);
    expect(s1.error).toBeNull();
  });

  it("handles saveFailed with duck-typed Conflict error", () => {
    const s0 = saveStarted(edited(loaded(makeDoc({ hash: "h1" }), 1), 2));
    const s1 = saveFailed(s0, { kind: "Conflict", message: "conflict" });
    expect(s1.status).toBe("conflict");
    expect(s1.pendingDiskDoc).toBeNull();
  });

  it("handles saveFailed with non-conflict errors", () => {
    const s0 = saveStarted(edited(loaded(makeDoc({ hash: "h1" }), 1), 2));
    const s1 = saveFailed(s0, new HostError("Io", "disk full"));
    expect(s1.status).toBe("dirty");
    expect(s1.error).toBe("disk full");

    const s2 = saveFailed(s0, "plain string error");
    expect(s2.status).toBe("dirty");
    expect(s2.error).toBe("plain string error");

    const s3 = saveStarted(s1);
    expect(s3.error).toBeNull();
  });

  it("assigns scratch path only when doc has no path yet", () => {
    const s0 = edited(createInitialDocState(0), 1);
    const s1 = assignScratchPath(
      s0,
      "/scratch/untitled-20261213-160500.excalidraw",
    );
    expect(s1.path).toBe("/scratch/untitled-20261213-160500.excalidraw");
    expect(s1.lastKnownHash).toBeNull();
    expect(s1.status).toBe("dirty");

    const s2 = assignScratchPath(
      s1,
      "/scratch/untitled-20261213-160501.excalidraw",
    );
    expect(s2).toBe(s1);
  });
});
