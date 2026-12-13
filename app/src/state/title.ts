const APP_SUFFIX = "excal";
const TITLE_SEPARATOR = " · ";
const DIRTY_PREFIX = "● ";
const UNTITLED_NAME = "Untitled";

function basenamePosix(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed.length === 0) {
    return "";
  }
  const slashIndex = trimmed.lastIndexOf("/");
  return slashIndex === -1 ? trimmed : trimmed.slice(slashIndex + 1);
}

export function windowTitle(path: string | null, dirty: boolean): string {
  const name = path !== null ? basenamePosix(path) || UNTITLED_NAME : UNTITLED_NAME;
  const prefix = dirty ? DIRTY_PREFIX : "";
  return `${prefix}${name}${TITLE_SEPARATOR}${APP_SUFFIX}`;
}
