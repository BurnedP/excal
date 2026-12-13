import { describe, expect, it } from "vitest";
import { HostError, type FileDoc } from "../host/types";
import {
  activeError,
  assignScratchPath,
  bootFailed,
  canSaveHereAgain,
  closeSaveFailed,
  closeVetoFailed,
  createInitialDocState,
  edited,
  externalChange,
  isDocDirty,
  keepMine,
  loaded,
  loadFromDisk,
  resolveExternalReload,
  retryTarget,
  saveAsExpectedHash,
  saveFailed,
  saveStarted,
  saveSucceeded,
  shouldAutosave,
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
      errorKind: null,
      bootError: null,
      failedInitialPath: null,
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
      errorKind: null,
      bootError: null,
      failedInitialPath: null,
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

  // #5: Save as during conflict resolves conflict for the new path; keepMine preserves state.path
  it("resolves conflict when saveSucceeded targets a different path (Save as)", () => {
    const dirty = edited(loaded(makeDoc({ path: "/old.excalidraw", hash: "h1" }), 1), 2);
    const extDoc = makeDoc({ path: "/old.excalidraw", hash: "h-ext" });
    const { state: conflicted } = externalChange(dirty, extDoc);
    expect(conflicted.status).toBe("conflict");

    const savedNew = makeDoc({ path: "/new.excalidraw", hash: "h-new" });
    const resolvedClean = saveSucceeded(conflicted, savedNew, 2);
    expect(resolvedClean.path).toBe("/new.excalidraw");
    expect(resolvedClean.lastKnownHash).toBe("h-new");
    expect(resolvedClean.status).toBe("clean");
    expect(resolvedClean.pendingDiskDoc).toBeNull();

    const editedAgain = edited(conflicted, 3);
    const resolvedDirty = saveSucceeded(editedAgain, savedNew, 2);
    expect(resolvedDirty.path).toBe("/new.excalidraw");
    expect(resolvedDirty.status).toBe("dirty");
    expect(resolvedDirty.pendingDiskDoc).toBeNull();
  });

  it("keepMine never changes state.path", () => {
    const dirty = edited(loaded(makeDoc({ path: "/current.excalidraw", hash: "h1" }), 1), 2);
    const otherPathDisk = makeDoc({ path: "/other.excalidraw", hash: "h-disk" });
    const conflicted = { ...dirty, status: "conflict" as const, pendingDiskDoc: otherPathDisk };

    const kept = keepMine(conflicted, otherPathDisk);
    expect(kept.path).toBe("/current.excalidraw");
    expect(kept.lastKnownHash).toBe("h-disk");
    expect(kept.status).toBe("dirty");
    expect(kept.pendingDiskDoc).toBeNull();
  });

  // #9: Ignored watch event (hash === lastKnownHash) while in conflict clears pending and returns dirty
  it("clears conflict and returns dirty when disk reverts to lastKnownHash", () => {
    const dirty = edited(loaded(makeDoc({ hash: "h1" }), 1), 2);
    const { state: conflicted } = externalChange(dirty, makeDoc({ hash: "h-ext" }));
    expect(conflicted.status).toBe("conflict");
    expect(conflicted.pendingDiskDoc?.hash).toBe("h-ext");

    const reverted = externalChange(conflicted, makeDoc({ hash: "h1", mtimeMs: 5000 }));
    expect(reverted.action).toBe("ignore");
    expect(reverted.state.status).toBe("dirty");
    expect(reverted.state.pendingDiskDoc).toBeNull();
    expect(reverted.state.error).toBeNull();
  });

  // #6: NotFound save error sets friendly message and pauses autosave
  it("handles saveFailed with HostError NotFound by setting moved/deleted message and pausing autosave", () => {
    const s0 = saveStarted(edited(loaded(makeDoc({ hash: "h1" }), 1), 2));
    const s1 = saveFailed(s0, new HostError("NotFound", "file gone"));
    expect(s1.status).toBe("dirty");
    expect(s1.error).toBe("This file was moved or deleted.");
    expect(s1.errorKind).toBe("NotFound");
    expect(shouldAutosave(s1)).toBe(false);

    // Further edits while NotFound keep autosave paused until user picks an action
    const s2 = edited(s1, 3);
    expect(s2.errorKind).toBe("NotFound");
    expect(shouldAutosave(s2)).toBe(false);

    // Duck-typed NotFound error works too
    const s3 = saveFailed(s0, { kind: "NotFound", message: "missing" });
    expect(s3.error).toBe("This file was moved or deleted.");
    expect(s3.errorKind).toBe("NotFound");
    expect(shouldAutosave(s3)).toBe(false);

    // Starting a new save clears NotFound state
    const s4 = saveStarted(s1);
    expect(s4.error).toBeNull();
    expect(s4.errorKind).toBeNull();
  });

  // #4: Disk-watch reload parses before adopting new hash; parse failure moves to conflict without adopting hash
  it("parses before adopting hash in resolveExternalReload and enters conflict on parse failure", () => {
    const clean = loaded(makeDoc({ hash: "h1" }), 5);
    const corruptDisk = makeDoc({
      hash: "h-corrupt",
      contents: "{bad json",
      mtimeMs: 2000,
    });

    const failed = resolveExternalReload(clean, corruptDisk, () => {
      throw new HostError("Invalid", "Invalid Excalidraw JSON");
    });
    expect(failed.action).toBe("prompt");
    expect(failed.state.status).toBe("conflict");
    expect(failed.state.lastKnownHash).toBe("h1");
    expect(failed.state.pendingDiskDoc).toEqual(corruptDisk);
    expect(failed.state.error).toContain("Failed to reload");
    expect(failed.state.error).toContain("Invalid Excalidraw JSON");

    const goodDisk = makeDoc({ hash: "h2", mtimeMs: 3000 });
    const applied = resolveExternalReload(clean, goodDisk, () => ({
      sceneVersion: 99,
      payload: "parsed",
    }));
    expect(applied.action).toBe("apply");
    expect(applied.state.status).toBe("clean");
    expect(applied.state.lastKnownHash).toBe("h2");
    expect(applied.state.savedSceneVersion).toBe(99);
    expect(applied.state.currentSceneVersion).toBe(99);
    if (applied.action === "apply") {
      expect(applied.parsed.payload).toBe("parsed");
    }

    // Ignored own write does not invoke parse
    const ignored = resolveExternalReload(clean, makeDoc({ hash: "h1" }), () => {
      throw new Error("should not parse ignored event");
    });
    expect(ignored.action).toBe("ignore");
    expect(ignored.state).toBe(clean);

    // Dirty doc prompts without invoking parse
    const dirty = edited(clean, 6);
    const prompted = resolveExternalReload(dirty, goodDisk, () => {
      throw new Error("should not parse dirty prompt");
    });
    expect(prompted.action).toBe("prompt");
    expect(prompted.state.status).toBe("conflict");
    expect(prompted.state.pendingDiskDoc).toEqual(goodDisk);
  });

  // #8: bootError and failedInitialPath clear as soon as doc is loaded or scratch path assigned
  it("clears bootError and failedInitialPath when a doc loads or scratch path is assigned", () => {
    const initPathFailed = bootFailed(
      createInitialDocState(0),
      null,
      "argv unreadable",
    );
    expect(initPathFailed.bootError).toBe(
      "Failed to read initial path: argv unreadable",
    );
    expect(initPathFailed.failedInitialPath).toBeNull();
    expect(retryTarget(initPathFailed)).toEqual({ kind: "retrySave" });

    const s0 = bootFailed(
      createInitialDocState(0),
      "/missing/start.excalidraw",
      new HostError("NotFound", "missing"),
    );
    expect(s0.bootError).toContain("/missing/start.excalidraw");
    expect(s0.failedInitialPath).toBe("/missing/start.excalidraw");
    expect(activeError(s0)).toBe(s0.bootError);
    expect(retryTarget(s0)).toEqual({
      kind: "reloadInitial",
      path: "/missing/start.excalidraw",
    });

    // User draws -> scratch path assigned -> bootError & failedInitialPath cleared
    const editedState = edited(s0, 1);
    const withScratch = assignScratchPath(
      editedState,
      "/home/u/.local/share/excal/scratch/untitled-20261213-160500-1-a1b2.excalidraw",
    );
    expect(withScratch.bootError).toBeNull();
    expect(withScratch.failedInitialPath).toBeNull();

    // Subsequent save failure retries saving, never reloads /missing/start.excalidraw
    const afterSaveFail = saveFailed(
      saveStarted(withScratch),
      new HostError("Io", "disk full"),
    );
    expect(activeError(afterSaveFail)).toBe("disk full");
    expect(retryTarget(afterSaveFail)).toEqual({ kind: "retrySave" });

    // Loading a document also clears bootError and failedInitialPath
    const afterLoad = loaded(makeDoc({ hash: "h1" }), 2);
    expect(afterLoad.bootError).toBeNull();
    expect(afterLoad.failedInitialPath).toBeNull();
    expect(retryTarget(afterLoad)).toEqual({ kind: "retrySave" });

    // closeSaveFailed sets the close bar state
    const closeFailed = closeSaveFailed(withScratch, "disk full");
    expect(closeFailed.error).toBe("Couldn't save: disk full");
    expect(closeFailed.errorKind).toBe("CloseFailed");

    // closeVetoFailed sets the close bar state with the exact warning message
    const vetoFailed = closeVetoFailed(
      withScratch,
      "Window may close in 10 s: could not cancel the close",
    );
    expect(vetoFailed.error).toBe(
      "Window may close in 10 s: could not cancel the close",
    );
    expect(vetoFailed.errorKind).toBe("CloseFailed");
  });

  // N1: NotFound followed by externalChange clears NotFound and gates Save here again
  it("clears NotFound errorKind and error when externalChange transitions into conflict", () => {
    const opened = loaded(makeDoc({ path: "/repo/arch.excalidraw", hash: "H0" }), 1);
    const dirty = edited(opened, 2);
    const notFound = saveFailed(
      saveStarted(dirty),
      new HostError("NotFound", "file gone"),
    );
    expect(notFound.errorKind).toBe("NotFound");
    expect(notFound.error).toBe("This file was moved or deleted.");

    const restored = makeDoc({ path: "/repo/arch.excalidraw", hash: "H1", mtimeMs: 3000 });
    const res = externalChange(notFound, restored);
    expect(res.action).toBe("prompt");
    expect(res.state.status).toBe("conflict");
    expect(res.state.pendingDiskDoc).toEqual(restored);
    expect(res.state.errorKind).toBeNull();
    expect(res.state.error).toBeNull();
  });

  it("canSaveHereAgain allows saving only when errorKind is NotFound and status is not conflict", () => {
    const opened = loaded(makeDoc({ path: "/repo/arch.excalidraw", hash: "H0" }), 1);
    const dirty = edited(opened, 2);
    const notFound = saveFailed(
      saveStarted(dirty),
      new HostError("NotFound", "file gone"),
    );
    expect(canSaveHereAgain(notFound)).toBe(true);
    expect(canSaveHereAgain(opened)).toBe(false);
    expect(canSaveHereAgain(dirty)).toBe(false);
    expect(canSaveHereAgain({ ...notFound, status: "conflict" })).toBe(false);
    expect(canSaveHereAgain({ ...notFound, status: "saving" })).toBe(false);
    expect(canSaveHereAgain(saveFailed(saveStarted(dirty), new HostError("Io", "disk full")))).toBe(
      false,
    );
    expect(canSaveHereAgain(closeSaveFailed(dirty, "disk full"))).toBe(false);
  });

  // N3: Save as onto same path keeps conflict check; saveSucceeded preserves same-path conflict across saveStarted
  it("saveAsExpectedHash returns lastKnownHash for same path and null for a different path", () => {
    const untitled = createInitialDocState(0);
    expect(saveAsExpectedHash(untitled, "/repo/a.excalidraw")).toBeNull();

    const opened = loaded(makeDoc({ path: "/repo/a.excalidraw", hash: "h1" }), 1);
    const dirty = edited(opened, 2);
    const { state: conflicted } = externalChange(
      dirty,
      makeDoc({ path: "/repo/a.excalidraw", hash: "h-ext" }),
    );
    expect(saveAsExpectedHash(conflicted, "/repo/a.excalidraw")).toBe("h1");
    expect(saveAsExpectedHash(conflicted, "/repo/b.excalidraw")).toBeNull();
  });

  it("preserves conflict across saveStarted -> saveSucceeded on the same path and resolves on a different path", () => {
    const dirty = edited(loaded(makeDoc({ path: "/repo/a.excalidraw", hash: "h1" }), 1), 2);
    const extDoc = makeDoc({ path: "/repo/a.excalidraw", hash: "h-ext" });
    const { state: conflicted } = externalChange(dirty, extDoc);
    const saving = saveStarted(conflicted);
    expect(saving.status).toBe("saving");
    expect(saving.pendingDiskDoc).toEqual(extDoc);

    const afterSamePath = saveSucceeded(
      saving,
      makeDoc({ path: "/repo/a.excalidraw", hash: "h-mine" }),
      2,
    );
    expect(afterSamePath.status).toBe("conflict");
    expect(afterSamePath.pendingDiskDoc).toEqual(extDoc);
    expect(afterSamePath.lastKnownHash).toBe("h-mine");

    const afterOtherPath = saveSucceeded(
      saving,
      makeDoc({ path: "/repo/b.excalidraw", hash: "h-new" }),
      2,
    );
    expect(afterOtherPath.status).toBe("clean");
    expect(afterOtherPath.path).toBe("/repo/b.excalidraw");
    expect(afterOtherPath.pendingDiskDoc).toBeNull();
    expect(afterOtherPath.lastKnownHash).toBe("h-new");
  });

  // N5: Late watch events for a different path are ignored
  it("ignores externalChange whose path differs from the current document path", () => {
    const clean = loaded(makeDoc({ path: "/new.excalidraw", hash: "h-new" }), 1);
    const lateOldDoc = makeDoc({ path: "/old.excalidraw", hash: "h-old-2", mtimeMs: 9000 });

    const cleanRes = externalChange(clean, lateOldDoc);
    expect(cleanRes.action).toBe("ignore");
    expect(cleanRes.state).toBe(clean);

    const dirty = edited(clean, 2);
    const dirtyRes = externalChange(dirty, lateOldDoc);
    expect(dirtyRes.action).toBe("ignore");
    expect(dirtyRes.state).toBe(dirty);

    const untitled = createInitialDocState(0);
    const untitledRes = externalChange(untitled, lateOldDoc);
    expect(untitledRes.action).toBe("ignore");
    expect(untitledRes.state).toBe(untitled);

    const reloadRes = resolveExternalReload(clean, lateOldDoc, () => {
      throw new Error("should not parse other-path event");
    });
    expect(reloadRes.action).toBe("ignore");
    expect(reloadRes.state).toBe(clean);
  });
});
