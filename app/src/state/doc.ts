import { HostError, type FileDoc, type HostErrorKind } from "../host/types";

export type DocStatus = "clean" | "dirty" | "saving" | "conflict";
export type DocErrorKind = "NotFound" | "CloseFailed" | "Generic";

export interface DocState {
  readonly path: string | null;
  readonly lastKnownHash: string | null;
  readonly savedSceneVersion: number;
  readonly currentSceneVersion: number;
  readonly status: DocStatus;
  readonly pendingDiskDoc: FileDoc | null;
  readonly error: string | null;
  readonly errorKind: DocErrorKind | null;
  readonly bootError: string | null;
  readonly failedInitialPath: string | null;
}

export type ExternalChangeAction = "apply" | "ignore" | "prompt";

export interface ExternalChangeResult {
  readonly state: DocState;
  readonly action: ExternalChangeAction;
}

export type ExternalReloadResult<T> =
  | { readonly action: "ignore"; readonly state: DocState }
  | { readonly action: "prompt"; readonly state: DocState }
  | { readonly action: "apply"; readonly state: DocState; readonly parsed: T };

export type RetryTarget =
  | { readonly kind: "reloadInitial"; readonly path: string }
  | { readonly kind: "retrySave" };

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isHostErrorWithKind<K extends HostErrorKind>(
  error: unknown,
  kind: K,
): error is { kind: K; disk?: FileDoc; message: string } {
  if (error instanceof HostError) {
    return error.kind === kind;
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    (error as { kind: unknown }).kind === kind
  );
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
    errorKind: null,
    bootError: null,
    failedInitialPath: null,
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
    errorKind: null,
    bootError: null,
    failedInitialPath: null,
  };
}

export function bootFailed(
  state: DocState,
  failedPath: string | null,
  error: unknown,
): DocState {
  const detail = formatError(error);
  const bootError =
    failedPath !== null
      ? `Failed to open ${failedPath}: ${detail}`
      : `Failed to read initial path: ${detail}`;
  return {
    ...state,
    bootError,
    failedInitialPath: failedPath,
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
    errorKind: null,
    bootError: null,
    failedInitialPath: null,
  };
}

export function saveSucceeded(
  state: DocState,
  doc: FileDoc,
  sceneVersion: number,
): DocState {
  const samePathConflict =
    state.pendingDiskDoc !== null &&
    state.pendingDiskDoc.path === doc.path &&
    state.pendingDiskDoc.hash !== doc.hash;

  if (samePathConflict) {
    return {
      ...state,
      path: doc.path,
      lastKnownHash: doc.hash,
      savedSceneVersion: sceneVersion,
      status: "conflict",
      error: null,
      errorKind: null,
      bootError: null,
      failedInitialPath: null,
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
    errorKind: null,
    bootError: null,
    failedInitialPath: null,
  };
}

export function saveFailed(state: DocState, error: unknown): DocState {
  if (isHostErrorWithKind(error, "Conflict")) {
    return {
      ...state,
      status: "conflict",
      pendingDiskDoc: error.disk ?? state.pendingDiskDoc,
      error: null,
      errorKind: null,
    };
  }

  if (isHostErrorWithKind(error, "NotFound")) {
    return {
      ...state,
      status: "dirty",
      error: "This file was moved or deleted.",
      errorKind: "NotFound",
    };
  }

  return {
    ...state,
    status: "dirty",
    error: formatError(error),
    errorKind: "Generic",
  };
}

export function closeSaveFailed(state: DocState, reason: string): DocState {
  return {
    ...state,
    error: `Couldn't save: ${reason}`,
    errorKind: "CloseFailed",
  };
}

export function closeVetoFailed(state: DocState, message: string): DocState {
  return {
    ...state,
    error: message,
    errorKind: "CloseFailed",
  };
}

export function externalChange(
  state: DocState,
  doc: FileDoc,
): ExternalChangeResult {
  if (state.path !== doc.path) {
    return { state, action: "ignore" };
  }

  if (state.lastKnownHash !== null && doc.hash === state.lastKnownHash) {
    if (state.status === "conflict") {
      return {
        state: {
          ...state,
          status: "dirty",
          pendingDiskDoc: null,
          error: null,
          errorKind: null,
        },
        action: "ignore",
      };
    }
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
        errorKind: null,
      },
      action: "apply",
    };
  }

  return {
    state: {
      ...state,
      status: "conflict",
      pendingDiskDoc: doc,
      error: null,
      errorKind: null,
    },
    action: "prompt",
  };
}

export function reloadFailed(
  state: DocState,
  diskDoc: FileDoc,
  error: unknown,
): DocState {
  return {
    ...state,
    status: "conflict",
    pendingDiskDoc: diskDoc,
    error: `Failed to reload ${diskDoc.path}: ${formatError(error)}`,
    errorKind: "Generic",
  };
}

export function resolveExternalReload<
  T extends { readonly sceneVersion: number },
>(
  state: DocState,
  diskDoc: FileDoc,
  parse: (contents: string) => T,
): ExternalReloadResult<T> {
  const result = externalChange(state, diskDoc);
  if (result.action === "ignore") {
    return { action: "ignore", state: result.state };
  }
  if (result.action === "prompt") {
    return { action: "prompt", state: result.state };
  }

  try {
    const parsed = parse(diskDoc.contents);
    return {
      action: "apply",
      state: syncSceneVersion(result.state, parsed.sceneVersion),
      parsed,
    };
  } catch (err) {
    return {
      action: "prompt",
      state: reloadFailed(state, diskDoc, err),
    };
  }
}

export function keepMine(state: DocState, diskDoc: FileDoc): DocState {
  return {
    ...state,
    lastKnownHash: diskDoc.hash,
    status: "dirty",
    pendingDiskDoc: null,
    error: null,
    errorKind: null,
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
    errorKind: null,
    bootError: null,
    failedInitialPath: null,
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
    bootError: null,
    failedInitialPath: null,
  };
}

export function isDocDirty(state: DocState): boolean {
  return state.status !== "clean";
}

export function shouldAutosave(state: DocState): boolean {
  return (
    state.path !== null &&
    state.status === "dirty" &&
    state.errorKind !== "NotFound"
  );
}

export function canSaveHereAgain(state: DocState): boolean {
  return (
    state.status !== "conflict" &&
    state.status !== "saving" &&
    state.errorKind === "NotFound"
  );
}

export function saveAsExpectedHash(
  state: DocState,
  targetPath: string,
): string | null {
  return state.path !== null && targetPath === state.path
    ? state.lastKnownHash
    : null;
}

export function activeError(state: DocState): string | null {
  return state.error ?? state.bootError;
}

export function retryTarget(state: DocState): RetryTarget {
  if (
    state.error === null &&
    state.bootError !== null &&
    state.failedInitialPath !== null
  ) {
    return { kind: "reloadInitial", path: state.failedInitialPath };
  }
  return { kind: "retrySave" };
}
