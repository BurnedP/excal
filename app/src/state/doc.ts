import { HostError, type FileDoc } from "../host/types";

export type DocStatus = "clean" | "dirty" | "saving" | "conflict";

export interface DocState {
  readonly path: string | null;
  readonly lastKnownHash: string | null;
  readonly savedSceneVersion: number;
  readonly currentSceneVersion: number;
  readonly status: DocStatus;
  readonly pendingDiskDoc: FileDoc | null;
  readonly error: string | null;
}

export type ExternalChangeAction = "apply" | "ignore" | "prompt";

export interface ExternalChangeResult {
  readonly state: DocState;
  readonly action: ExternalChangeAction;
}

export function createInitialDocState(sceneVersion = 0): DocState {
  return {
    path: null,
    lastKnownHash: null,
    savedSceneVersion: sceneVersion,
    currentSceneVersion: sceneVersion,
    status: "clean",
    pendingDiskDoc: null,
    error: null,
  };
}

export function loaded(doc: FileDoc, sceneVersion = 0): DocState {
  return {
    path: doc.path,
    lastKnownHash: doc.hash,
    savedSceneVersion: sceneVersion,
    currentSceneVersion: sceneVersion,
    status: "clean",
    pendingDiskDoc: null,
    error: null,
  };
}

export function syncSceneVersion(state: DocState, sceneVersion: number): DocState {
  return {
    ...state,
    savedSceneVersion: sceneVersion,
    currentSceneVersion: sceneVersion,
  };
}

export function edited(state: DocState, sceneVersion: number): DocState {
  if (sceneVersion === state.currentSceneVersion) {
    return state;
  }

  if (state.status === "saving" || state.status === "conflict") {
    return {
      ...state,
      currentSceneVersion: sceneVersion,
    };
  }

  const nextStatus: DocStatus =
    sceneVersion === state.savedSceneVersion ? "clean" : "dirty";

  return {
    ...state,
    currentSceneVersion: sceneVersion,
    status: nextStatus,
  };
}

export function saveStarted(state: DocState): DocState {
  return {
    ...state,
    status: "saving",
    error: null,
  };
}

export function saveSucceeded(
  state: DocState,
  doc: FileDoc,
  sceneVersion: number,
): DocState {
  if (
    state.status === "conflict" &&
    state.pendingDiskDoc !== null &&
    state.pendingDiskDoc.hash !== doc.hash
  ) {
    return {
      ...state,
      path: doc.path,
      lastKnownHash: doc.hash,
      savedSceneVersion: sceneVersion,
      error: null,
    };
  }

  const hasNewerEdits = state.currentSceneVersion !== sceneVersion;
  return {
    ...state,
    path: doc.path,
    lastKnownHash: doc.hash,
    savedSceneVersion: sceneVersion,
    status: hasNewerEdits ? "dirty" : "clean",
    pendingDiskDoc: null,
    error: null,
  };
}

function isConflictHostError(
  error: unknown,
): error is { kind: "Conflict"; disk?: FileDoc; message: string } {
  if (error instanceof HostError) {
    return error.kind === "Conflict";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    (error as { kind: unknown }).kind === "Conflict"
  );
}

export function saveFailed(state: DocState, error: unknown): DocState {
  if (isConflictHostError(error)) {
    return {
      ...state,
      status: "conflict",
      pendingDiskDoc: error.disk ?? state.pendingDiskDoc,
      error: null,
    };
  }

  const message =
    error instanceof Error ? error.message : String(error);

  return {
    ...state,
    status: "dirty",
    error: message,
  };
}

export function externalChange(
  state: DocState,
  doc: FileDoc,
): ExternalChangeResult {
  if (state.lastKnownHash !== null && doc.hash === state.lastKnownHash) {
    return { state, action: "ignore" };
  }

  if (state.status === "clean") {
    return {
      state: {
        ...state,
        path: doc.path,
        lastKnownHash: doc.hash,
        pendingDiskDoc: null,
        error: null,
      },
      action: "apply",
    };
  }

  return {
    state: {
      ...state,
      status: "conflict",
      pendingDiskDoc: doc,
    },
    action: "prompt",
  };
}

export function keepMine(state: DocState, diskDoc: FileDoc): DocState {
  return {
    ...state,
    path: diskDoc.path,
    lastKnownHash: diskDoc.hash,
    status: "dirty",
    pendingDiskDoc: null,
    error: null,
  };
}

export function loadFromDisk(
  state: DocState,
  diskDoc: FileDoc,
  sceneVersion?: number,
): DocState {
  const version = sceneVersion ?? state.savedSceneVersion;
  return {
    path: diskDoc.path,
    lastKnownHash: diskDoc.hash,
    savedSceneVersion: version,
    currentSceneVersion: version,
    status: "clean",
    pendingDiskDoc: null,
    error: null,
  };
}

export function assignScratchPath(
  state: DocState,
  scratchPath: string,
): DocState {
  if (state.path !== null) {
    return state;
  }
  return {
    ...state,
    path: scratchPath,
  };
}

export function isDocDirty(state: DocState): boolean {
  return state.status !== "clean";
}
