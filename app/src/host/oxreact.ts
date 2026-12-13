import { sendCloseVetoWithRetry } from "./closeVeto";
import { toHostError } from "./tauri";
import type { FileDoc, Host } from "./types";

// Host for the Oxreact runtime (hosts/oxreact). One process, many windows:
// every window runs its own copy of this page, and the native module `excal`
// (hosts/oxreact/native) answers each call with the calling window in scope.

export const OXREACT_NATIVE_KEY = Symbol.for("oxreact.native");
export const EXCAL_MODULE = "excal";
export const FILE_CHANGED_EVENT = "excal:file-changed";
export const CLOSE_REQUESTED_EVENT = "excal:close-requested";
export const CLOSE_GRACE_MS = 10_000;
const CLOSE_TIMEOUT = Symbol("close-timeout");

export interface OxreactActivation {
  readonly source: "initial" | "secondLaunch" | "desktop";
  readonly cwd: string | null;
  readonly argv: readonly string[];
  readonly targets: readonly (
    | { readonly kind: "file"; readonly path: string }
    | { readonly kind: "url"; readonly url: string }
  )[];
}

/** The subset of `globalThis[Symbol.for("oxreact.native")]` this host uses. */
export interface OxreactNative {
  readonly modules: readonly string[];
  invoke(module: string, command: string, args?: Record<string, unknown>): Promise<unknown>;
  listen(event: string, callback: (payload: unknown) => void): () => void;
  readonly window: {
    setTitle(title: string): Promise<unknown>;
    close(): Promise<unknown>;
  };
  readonly activation?: { getInitial(): Promise<OxreactActivation> };
}

interface FileChanged {
  readonly watchId: string;
  readonly doc: FileDoc;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFileChanged(value: unknown): value is FileChanged {
  return (
    isRecord(value) &&
    typeof value.watchId === "string" &&
    isRecord(value.doc) &&
    typeof value.doc.path === "string" &&
    typeof value.doc.contents === "string" &&
    typeof value.doc.hash === "string" &&
    typeof value.doc.mtimeMs === "number"
  );
}

export function getOxreactNative(): OxreactNative | undefined {
  const candidate = (globalThis as Record<symbol, unknown>)[OXREACT_NATIVE_KEY];
  if (!isRecord(candidate)) return undefined;
  const native = candidate as Partial<OxreactNative>;
  if (typeof native.invoke !== "function" || typeof native.listen !== "function") {
    return undefined;
  }
  return candidate as unknown as OxreactNative;
}

/** True inside an Oxreact build that links the `excal` native module. */
export function isOxreactRuntime(): boolean {
  const native = getOxreactNative();
  return native !== undefined && Array.isArray(native.modules) && native.modules.includes(EXCAL_MODULE);
}

/**
 * Windows opened by the host carry `?path=` (a file) or `?w=1` (empty).
 * Returns undefined for the primary window, which reads the launch argv.
 */
export function initialPathFromSearch(search: string): string | null | undefined {
  const params = new URLSearchParams(search);
  if (params.has("path")) return params.get("path") || null;
  if (params.has("w")) return null;
  return undefined;
}

function firstFileTarget(launch: OxreactActivation | undefined): string | null {
  const target = launch?.targets.find((t) => t.kind === "file");
  return target && target.kind === "file" ? target.path : null;
}

function withTimeout<T>(
  work: Promise<T>,
  ms: number,
): Promise<T | typeof CLOSE_TIMEOUT> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(CLOSE_TIMEOUT), ms);
    void work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(CLOSE_TIMEOUT);
      },
    );
  });
}

export function createOxreactHost(
  nativeOverride?: OxreactNative,
  search: string = typeof location === "undefined" ? "" : location.search,
): Host {
  const native = nativeOverride ?? getOxreactNative();
  if (!native) {
    throw toHostError("Oxreact native API (Symbol.for(\"oxreact.native\")) is not available");
  }
  interface CloseEntry {
    readonly handler: () => Promise<boolean>;
    readonly onVetoFailed?: (message: string) => void;
  }
  const closeHandlers = new Set<CloseEntry>();
  let closeInFlight = false;
  // watch/unwatch reach Rust in call order, so the newest watch always wins.
  let watchQueue: Promise<unknown> = Promise.resolve();

  async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    try {
      return (await native!.invoke(EXCAL_MODULE, command, args)) as T;
    } catch (err) {
      throw toHostError(err);
    }
  }

  function inWatchOrder<T>(work: () => Promise<T>): Promise<T> {
    const run = watchQueue.then(work, work);
    watchQueue = run.catch(() => undefined);
    return run;
  }

  function sendCloseReady(): void {
    void call("close_ready").catch(() => native!.window.close().catch(() => undefined));
  }

  function sendCloseVeto(): void {
    void sendCloseVetoWithRetry(
      () => call("close_veto"),
      (message) => {
        for (const entry of Array.from(closeHandlers)) {
          entry.onVetoFailed?.(message);
        }
      },
    );
  }

  native.listen(CLOSE_REQUESTED_EVENT, () => {
    if (closeInFlight) return;
    closeInFlight = true;
    const flushes = Array.from(closeHandlers, (entry) =>
      Promise.resolve().then(entry.handler),
    );
    void withTimeout(Promise.allSettled(flushes), CLOSE_GRACE_MS).then((outcome) => {
      if (outcome === CLOSE_TIMEOUT) {
        setTimeout(sendCloseReady, 0);
        return;
      }
      const ok = outcome.every(
        (result) => result.status === "fulfilled" && result.value === true,
      );
      if (ok) {
        // One task later, so React commits what the flush changed before the
        // document goes; closing mid-commit logs "Uncaught null" on Oxreact 0.6.1.
        setTimeout(sendCloseReady, 0);
      } else {
        closeInFlight = false;
        sendCloseVeto();
      }
    });
  });

  return {
    name: "oxreact",

    async initialPath(): Promise<string | null> {
      const fromSearch = initialPathFromSearch(search);
      if (fromSearch !== undefined) return fromSearch;
      if (!native.activation) return null;
      try {
        return firstFileTarget(await native.activation.getInitial());
      } catch (err) {
        throw toHostError(err);
      }
    },

    open(path: string): Promise<FileDoc> {
      return call<FileDoc>("open", { path });
    },

    save(path: string, contents: string, expectedHash: string | null): Promise<FileDoc> {
      return call<FileDoc>("save", { path, contents, expectedHash });
    },

    async watch(
      path: string,
      knownHash: string | null,
      onChange: (doc: FileDoc) => void,
    ): Promise<() => void> {
      let watchId: string | null = null;
      const early: FileChanged[] = [];
      const deliver = (event: FileChanged) => {
        if (event.watchId === watchId) onChange({ ...event.doc });
      };
      const stopListening = native.listen(FILE_CHANGED_EVENT, (payload) => {
        if (!isFileChanged(payload)) return;
        if (watchId === null) early.push(payload);
        else deliver(payload);
      });
      try {
        watchId = await inWatchOrder(() => call<string>("watch", { path, knownHash }));
      } catch (err) {
        stopListening();
        throw err;
      }
      early.forEach(deliver);

      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        stopListening();
        void inWatchOrder(() => call("unwatch", { watchId })).catch(() => undefined);
      };
    },

    async pickOpenPath(): Promise<string | null> {
      return (await call<string | null>("pick_open")) ?? null;
    },

    async pickSavePath(suggestedName: string): Promise<string | null> {
      return (await call<string | null>("pick_save", { suggestedName })) ?? null;
    },

    setTitle(title: string): void {
      if (typeof document !== "undefined") document.title = title;
      void native.window.setTitle(title).catch(() => undefined);
    },

    async openWindow(path: string | null): Promise<void> {
      await call("open_window", { path });
    },

    scratchPath(): Promise<string> {
      return call<string>("scratch_path");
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
      try {
        await call("close_force");
      } catch {
        await native.window.close().catch(() => undefined);
      }
    },
  };
}
