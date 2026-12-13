import type { DocState } from "./doc";

const EXCALIDRAW_EXT = ".excalidraw";

export type CloseAction =
  | { readonly kind: "noop" }
  | {
      readonly kind: "save";
      readonly targetPath: string;
      readonly expectedHash: string | null;
    }
  | { readonly kind: "saveToScratch" }
  | {
      readonly kind: "saveConflictCopy";
      readonly targetPath: string;
      readonly expectedHash: null;
    };

export interface CloseSaveResult {
  readonly ok: boolean;
  readonly conflict: boolean;
  readonly reason: string | null;
  readonly state: DocState;
}

export interface ExecuteCloseDeps {
  readonly getState: () => DocState;
  readonly cancelAutosave: () => void;
  readonly waitForInFlightSave: () => Promise<void>;
  readonly saveDoc: (
    targetPath: string,
    expectedHash: string | null,
  ) => Promise<CloseSaveResult>;
  readonly freshScratchPath: () => Promise<string>;
  readonly saveConflictCopy: (targetPath: string) => Promise<void>;
  readonly onCloseFailed: (reason: string) => void;
  readonly now?: () => Date;
  readonly suffix?: () => string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function randomHex4(): string {
  const bytes = new Uint8Array(2);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function formatTimestamp(date: Date = new Date()): string {
  const yyyy = String(date.getFullYear()).padStart(4, "0");
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const min = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${yyyy}${mm}${dd}-${hh}${min}${ss}`;
}

export function conflictCopyPath(
  path: string,
  now: Date = new Date(),
  suffix: string = randomHex4(),
): string {
  const trimmed = path.replace(/\/+$/, "");
  const slashIndex = trimmed.lastIndexOf("/");
  const dir = slashIndex === -1 ? "" : trimmed.slice(0, slashIndex + 1);
  const base = slashIndex === -1 ? trimmed : trimmed.slice(slashIndex + 1);
  const stem = base.endsWith(EXCALIDRAW_EXT)
    ? base.slice(0, -EXCALIDRAW_EXT.length)
    : base;
  const safeStem = stem.length > 0 ? stem : "untitled";
  return `${dir}${safeStem}.conflict-${formatTimestamp(now)}-${suffix}${EXCALIDRAW_EXT}`;
}

export function planCloseAction(
  state: DocState,
  now: Date = new Date(),
  suffix: string = randomHex4(),
): CloseAction {
  if (state.status === "clean") {
    return { kind: "noop" };
  }

  if (state.status === "conflict") {
    if (state.path !== null) {
      return {
        kind: "saveConflictCopy",
        targetPath: conflictCopyPath(state.path, now, suffix),
        expectedHash: null,
      };
    }
    return { kind: "saveToScratch" };
  }

  if (state.path !== null) {
    return {
      kind: "save",
      targetPath: state.path,
      expectedHash: state.lastKnownHash,
    };
  }

  return { kind: "saveToScratch" };
}

async function tryScratchFallback(
  deps: ExecuteCloseDeps,
  fallbackReason: string,
): Promise<boolean> {
  try {
    const scratchPath = await deps.freshScratchPath();
    const res = await deps.saveDoc(scratchPath, null);
    if (res.ok) {
      return true;
    }
    deps.onCloseFailed(res.reason ?? fallbackReason);
    return false;
  } catch (err) {
    deps.onCloseFailed(formatError(err));
    return false;
  }
}

async function tryConflictCopy(
  deps: ExecuteCloseDeps,
  targetPath: string,
): Promise<boolean> {
  try {
    await deps.saveConflictCopy(targetPath);
    return true;
  } catch (err) {
    deps.onCloseFailed(formatError(err));
    return false;
  }
}

export async function executeCloseFlow(
  deps: ExecuteCloseDeps,
): Promise<boolean> {
  deps.cancelAutosave();
  await deps.waitForInFlightSave();

  const now = deps.now ? deps.now() : new Date();
  const suffix = deps.suffix ? deps.suffix() : randomHex4();
  const action = planCloseAction(deps.getState(), now, suffix);

  if (action.kind === "noop") {
    return true;
  }

  if (action.kind === "saveConflictCopy") {
    return tryConflictCopy(deps, action.targetPath);
  }

  if (action.kind === "saveToScratch") {
    return tryScratchFallback(deps, "Failed to save scratch file");
  }

  const res = await deps.saveDoc(action.targetPath, action.expectedHash);
  if (res.ok) {
    return true;
  }

  if (res.conflict) {
    const basePath = res.state.path ?? action.targetPath;
    return tryConflictCopy(deps, conflictCopyPath(basePath, now, suffix));
  }

  return tryScratchFallback(deps, res.reason ?? "Unknown save error");
}
