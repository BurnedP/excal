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

function pad2(value: number): string {
  return String(value).padStart(2, "0");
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

export function conflictCopyPath(path: string, now: Date = new Date()): string {
  const trimmed = path.replace(/\/+$/, "");
  const slashIndex = trimmed.lastIndexOf("/");
  const dir = slashIndex === -1 ? "" : trimmed.slice(0, slashIndex + 1);
  const base = slashIndex === -1 ? trimmed : trimmed.slice(slashIndex + 1);
  const stem = base.endsWith(EXCALIDRAW_EXT)
    ? base.slice(0, -EXCALIDRAW_EXT.length)
    : base;
  const safeStem = stem.length > 0 ? stem : "untitled";
  return `${dir}${safeStem}.conflict-${formatTimestamp(now)}${EXCALIDRAW_EXT}`;
}

export function planCloseAction(
  state: DocState,
  now: Date = new Date(),
): CloseAction {
  if (state.status === "clean") {
    return { kind: "noop" };
  }

  if (state.status === "conflict") {
    if (state.path !== null) {
      return {
        kind: "saveConflictCopy",
        targetPath: conflictCopyPath(state.path, now),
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
