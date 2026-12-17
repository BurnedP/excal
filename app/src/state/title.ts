import { splitPath } from "./pathParts";

const APP_SUFFIX = "excal";
const TITLE_SEPARATOR = " · ";
const DIRTY_PREFIX = "● ";
const UNTITLED_NAME = "Untitled";
const DEFAULT_SAVE_NAME = "untitled.excalidraw";

function basename(path: string): string {
  return splitPath(path).base;
}

const SCRATCH_PATH_PATTERN =
  /(?:^|\/excal)\/scratch\/untitled-\d{8}-\d{6}-\d+-[0-9a-fA-F]{4}\.excalidraw$/;

export function isScratchPath(path: string | null): boolean {
  if (path === null || path.length === 0) {
    return false;
  }
  const normalized = path.replace(/\\/g, "/");
  return SCRATCH_PATH_PATTERN.test(normalized);
}

export function windowTitle(path: string | null, dirty: boolean): string {
  const name =
    path !== null && !isScratchPath(path)
      ? basename(path) || UNTITLED_NAME
      : UNTITLED_NAME;
  const prefix = dirty ? DIRTY_PREFIX : "";
  return `${prefix}${name}${TITLE_SEPARATOR}${APP_SUFFIX}`;
}

export function suggestSaveFileName(path: string | null): string {
  if (path === null || isScratchPath(path)) {
    return DEFAULT_SAVE_NAME;
  }
  return basename(path) || DEFAULT_SAVE_NAME;
}
