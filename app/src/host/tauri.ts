import { sendCloseVetoWithRetry } from "./closeVeto";
import { HostError, type FileDoc, type Host, type HostErrorKind } from "./types";

interface TauriEvent<T> {
  event: string;
  id: number;
  payload: T;
}

type TauriUnlistenFn = () => void;

export interface TauriGlobal {
  core: {
    invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  };
  event: {
    listen<T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void,
    ): Promise<TauriUnlistenFn>;
  };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
  }
}

const VALID_ERROR_KINDS: ReadonlySet<HostErrorKind> = new Set([
  "NotFound",
  "Invalid",
  "Conflict",
  "Io",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHostErrorKind(value: unknown): value is HostErrorKind {
  return typeof value === "string" && VALID_ERROR_KINDS.has(value as HostErrorKind);
}

function isFileDoc(value: unknown): value is FileDoc {
  if (!isRecord(value)) return false;
  return (
    typeof value.path === "string" &&
    typeof value.contents === "string" &&
    typeof value.hash === "string" &&
    typeof value.mtimeMs === "number"
  );
}

export function toHostError(err: unknown): HostError {
  if (err instanceof HostError) {
    return err;
  }
  if (isRecord(err) && isHostErrorKind(err.kind) && typeof err.message === "string") {
    const disk = isFileDoc(err.disk) ? { ...err.disk } : undefined;
    return new HostError(err.kind, err.message, disk);
  }
  if (typeof err === "string") {
    return new HostError("Io", err);
  }
  if (err instanceof Error) {
    return new HostError("Io", err.message);
  }
  return new HostError("Io", String(err));
}

export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const tauri = window.__TAURI__;
  return (
    typeof tauri?.core?.invoke === "function" &&
    typeof tauri?.event?.listen === "function"
  );
}

function getTauriGlobal(): TauriGlobal {
  if (!isTauriRuntime() || !window.__TAURI__) {
    throw new HostError("Io", "Tauri global runtime (window.__TAURI__) is not available");
  }
  return window.__TAURI__;
}

export function createTauriHost(tauriOverride?: TauriGlobal): Host {
  const tauri = tauriOverride ?? getTauriGlobal();
  interface CloseEntry {
    readonly handler: () => Promise<boolean>;
    readonly onVetoFailed?: (message: string) => void;
  }
  const closeHandlers = new Set<CloseEntry>();
  let closeInFlight = false;
  let watchGeneration = 0;

  async function invokeCommand<T>(
    cmd: string,
    args?: Record<string, unknown>,
  ): Promise<T> {
    try {
      return await tauri.core.invoke<T>(cmd, args);
    } catch (err) {
      throw toHostError(err);
    }
  }

  void tauri.event
    .listen("excal://close-requested", () => {
      if (closeInFlight) return;
      closeInFlight = true;
      const snapshot = Array.from(closeHandlers);
      void Promise.allSettled(
        snapshot.map((entry) => Promise.resolve().then(() => entry.handler())),
      ).then((results) => {
        const ok = results.every(
          (result) => result.status === "fulfilled" && result.value === true,
        );
        if (ok) {
          void tauri.core.invoke("close_ready").catch(() => {
            closeInFlight = false;
          });
        } else {
          closeInFlight = false;
          void sendCloseVetoWithRetry(
            () => tauri.core.invoke("close_veto"),
            (message) => {
              for (const entry of Array.from(closeHandlers)) {
                entry.onVetoFailed?.(message);
              }
            },
          );
        }
      });
    })
    .catch(() => {});

  return {
    name: "tauri",

    async initialPath(): Promise<string | null> {
      const path = await invokeCommand<string | null>("initial_path");
      return path ?? null;
    },

    async open(path: string): Promise<FileDoc> {
      return invokeCommand<FileDoc>("open", { path });
    },

    async save(
      path: string,
      contents: string,
      expectedHash: string | null,
    ): Promise<FileDoc> {
      return invokeCommand<FileDoc>("save", { path, contents, expectedHash });
    },

    async watch(
      path: string,
      knownHash: string | null,
      onChange: (doc: FileDoc) => void,
    ): Promise<() => void> {
      const generation = ++watchGeneration;
      let unlisten: TauriUnlistenFn;
      try {
        unlisten = await tauri.event.listen<FileDoc>("excal://changed", (event) => {
          onChange({ ...event.payload });
        });
      } catch (err) {
        throw toHostError(err);
      }

      try {
        await invokeCommand<void>("watch", { path, knownHash });
      } catch (err) {
        unlisten();
        throw err;
      }

      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        unlisten();
        if (generation === watchGeneration) {
          void tauri.core.invoke("unwatch").catch(() => {});
        }
      };
    },

    async pickOpenPath(): Promise<string | null> {
      const picked = await invokeCommand<string | null>("pick_open_path");
      return picked ?? null;
    },

    async pickSavePath(suggestedName: string): Promise<string | null> {
      const picked = await invokeCommand<string | null>("pick_save_path", {
        suggested: suggestedName,
      });
      return picked ?? null;
    },

    setTitle(title: string): void {
      if (typeof document !== "undefined") {
        document.title = title;
      }
      void tauri.core.invoke("set_title", { title }).catch(() => {});
    },

    async openWindow(path: string | null): Promise<void> {
      await invokeCommand<void>("open_window", { path });
    },

    async scratchPath(): Promise<string> {
      return invokeCommand<string>("scratch_path");
    },

    onCloseRequested(
      handler: () => Promise<boolean>,
      onVetoFailed?: (message: string) => void,
    ): () => void {
      const entry: CloseEntry = { handler, onVetoFailed };
      closeHandlers.add(entry);
      return () => {
        closeHandlers.delete(entry);
      };
    },

    async closeWindow(): Promise<void> {
      await invokeCommand<void>("close_force");
    },
  };
}
