import type { Host } from "./types";
import { createOxreactHost, isOxreactRuntime } from "./oxreact";
import { createTauriHost, isTauriRuntime } from "./tauri";
import { createWebHost } from "./web";

declare global {
  interface Window {
    __excalHost?: Host;
    __excalSimulateExternalChange?: (contents: string, targetPath?: string) => Promise<void>;
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

let cachedHost: Host | null = null;

export function getHost(): Host {
  if (typeof window !== "undefined" && window.__excalHost) {
    return window.__excalHost;
  }
  if (!cachedHost) {
    cachedHost = isOxreactRuntime()
      ? createOxreactHost()
      : isTauriRuntime()
        ? createTauriHost()
        : createWebHost();
  }
  return cachedHost;
}

export function resetHostForTesting(): void {
  cachedHost = null;
}

export type { FileDoc, Host, HostErrorKind } from "./types";
export { HostError } from "./types";
