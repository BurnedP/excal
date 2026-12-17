// Splitting a document path into directory and file name, on every host.
//
// POSIX paths split on `/` only: on Linux and macOS a backslash is an
// ordinary file name character. Windows paths (`C:\...`, `C:/...`, UNC
// `\\server\share\...`) split on both `\` and `/`. Hosts hand the app
// absolute paths, and no absolute POSIX path looks like a Windows one, so
// the rule never changes how a Linux or macOS path splits.

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

export function isWindowsPath(path: string): boolean {
  return WINDOWS_DRIVE.test(path) || path.startsWith("\\\\");
}

export function trimTrailingSeparators(path: string): string {
  return isWindowsPath(path)
    ? path.replace(/[\\/]+$/, "")
    : path.replace(/\/+$/, "");
}

export function lastSeparatorIndex(path: string): number {
  const slash = path.lastIndexOf("/");
  return isWindowsPath(path) ? Math.max(slash, path.lastIndexOf("\\")) : slash;
}

export interface PathParts {
  /** Everything up to and including the last separator; "" when there is none. */
  readonly dir: string;
  readonly base: string;
}

export function splitPath(path: string): PathParts {
  const trimmed = trimTrailingSeparators(path);
  const index = lastSeparatorIndex(trimmed);
  return index === -1
    ? { dir: "", base: trimmed }
    : { dir: trimmed.slice(0, index + 1), base: trimmed.slice(index + 1) };
}
