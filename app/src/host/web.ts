import { HostError, type FileDoc, type Host } from "./types";
import { formatTimestamp } from "../state/close";

const STORAGE_PREFIX = "excal:file:";
const FIXTURES_PREFIX = "/fixtures/";
const SCRATCH_PREFIX = "/scratch/";

async function sha256Hex(contents: string): Promise<string> {
  const bytes = new TextEncoder().encode(contents);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function validateExcalidrawJson(contents: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new HostError("Invalid", `Invalid JSON: ${detail}`);
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("type" in parsed) ||
    (parsed as { type: unknown }).type !== "excalidraw"
  ) {
    throw new HostError("Invalid", 'File is not an Excalidraw document (expected type "excalidraw")');
  }
}

function readLocalStorageDoc(path: string): FileDoc | null {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${path}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FileDoc>;
    if (
      typeof parsed.path === "string" &&
      typeof parsed.contents === "string" &&
      typeof parsed.hash === "string" &&
      typeof parsed.mtimeMs === "number"
    ) {
      return {
        path: parsed.path,
        contents: parsed.contents,
        hash: parsed.hash,
        mtimeMs: parsed.mtimeMs,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeLocalStorageDoc(doc: FileDoc): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${doc.path}`, JSON.stringify(doc));
  } catch {
    // Storage quota or private browsing; in-memory store still retains the doc.
  }
}

export function createWebHost(): Host {
  const memoryStore = new Map<string, FileDoc>();
  const watchers = new Map<string, Set<(doc: FileDoc) => void>>();
  let lastScratchStamp = "";
  let scratchSeq = 0;

  function getStoredDoc(path: string): FileDoc | null {
    const inMem = memoryStore.get(path);
    if (inMem) return { ...inMem };
    const fromStorage = readLocalStorageDoc(path);
    if (fromStorage) {
      memoryStore.set(path, fromStorage);
      return { ...fromStorage };
    }
    return null;
  }

  function storeDoc(doc: FileDoc, persist: boolean): FileDoc {
    const copy: FileDoc = { ...doc };
    memoryStore.set(copy.path, copy);
    if (persist) {
      writeLocalStorageDoc(copy);
    }
    return { ...copy };
  }

  async function simulateExternalChange(contents: string, targetPath?: string): Promise<void> {
    validateExcalidrawJson(contents);
    const hash = await sha256Hex(contents);
    const now = Date.now();
    const paths = targetPath !== undefined ? [targetPath] : Array.from(watchers.keys());

    for (const watchedPath of paths) {
      const doc = storeDoc({ path: watchedPath, contents, hash, mtimeMs: now }, true);
      const listeners = watchers.get(watchedPath);
      if (!listeners) continue;
      for (const listener of listeners) {
        listener({ ...doc });
      }
    }
  }

  if (typeof window !== "undefined") {
    window.__excalSimulateExternalChange = simulateExternalChange;
  }

  return {
    name: "web",

    async initialPath(): Promise<string | null> {
      const params = new URLSearchParams(window.location.search);
      const file = params.get("file");
      if (!file || !file.trim()) return null;
      const trimmed = file.trim();
      return trimmed.startsWith("/") ? trimmed : `${FIXTURES_PREFIX}${trimmed}`;
    },

    async open(path: string): Promise<FileDoc> {
      const cached = getStoredDoc(path);
      if (cached) {
        validateExcalidrawJson(cached.contents);
        return cached;
      }

      let response: Response;
      try {
        response = await fetch(path);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new HostError("Io", `Failed to fetch ${path}: ${detail}`);
      }

      if (response.status === 404) {
        throw new HostError("NotFound", `File not found: ${path}`);
      }
      if (!response.ok) {
        throw new HostError("Io", `Failed to read ${path}: HTTP ${response.status}`);
      }

      const contents = await response.text();
      validateExcalidrawJson(contents);
      const hash = await sha256Hex(contents);
      return storeDoc({ path, contents, hash, mtimeMs: Date.now() }, false);
    },

    async save(path: string, contents: string, expectedHash: string | null): Promise<FileDoc> {
      validateExcalidrawJson(contents);

      if (expectedHash !== null) {
        const current = getStoredDoc(path);
        if (current && current.hash !== expectedHash) {
          throw new HostError("Conflict", `File changed on disk: ${path}`, current);
        }
      }

      const hash = await sha256Hex(contents);
      return storeDoc({ path, contents, hash, mtimeMs: Date.now() }, true);
    },

    async watch(
      path: string,
      knownHash: string | null,
      onChange: (doc: FileDoc) => void,
    ): Promise<() => void> {
      let listeners = watchers.get(path);
      if (!listeners) {
        listeners = new Set();
        watchers.set(path, listeners);
      }
      listeners.add(onChange);

      if (typeof window !== "undefined") {
        window.__excalSimulateExternalChange = simulateExternalChange;
      }

      let stopped = false;
      if (knownHash !== null) {
        const current = getStoredDoc(path);
        if (current && current.hash !== knownHash) {
          queueMicrotask(() => {
            if (!stopped) {
              onChange({ ...current });
            }
          });
        }
      }

      return () => {
        if (stopped) return;
        stopped = true;
        const current = watchers.get(path);
        if (!current) return;
        current.delete(onChange);
        if (current.size === 0) {
          watchers.delete(path);
        }
      };
    },

    async pickOpenPath(): Promise<string | null> {
      const value = window.prompt("Open Excalidraw file path:", "/fixtures/demo.excalidraw");
      if (!value) return null;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    },

    async pickSavePath(suggestedName: string): Promise<string | null> {
      const suggestion = suggestedName.startsWith("/")
        ? suggestedName
        : `${FIXTURES_PREFIX}${suggestedName}`;
      const value = window.prompt("Save Excalidraw file as:", suggestion);
      if (!value) return null;
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    },

    setTitle(title: string): void {
      document.title = title;
    },

    async openWindow(path: string | null): Promise<void> {
      const base = `${window.location.origin}${window.location.pathname}`;
      if (path === null) {
        window.open(base, "_blank");
        return;
      }
      const queryValue = path.startsWith(FIXTURES_PREFIX)
        ? path.slice(FIXTURES_PREFIX.length)
        : path;
      const url = `${base}?file=${encodeURIComponent(queryValue)}`;
      window.open(url, "_blank");
    },

    async scratchPath(): Promise<string> {
      const stamp = formatTimestamp(new Date());
      if (stamp === lastScratchStamp) {
        scratchSeq += 1;
        return `${SCRATCH_PREFIX}untitled-${stamp}-${scratchSeq}.excalidraw`;
      }
      lastScratchStamp = stamp;
      scratchSeq = 1;
      return `${SCRATCH_PREFIX}untitled-${stamp}.excalidraw`;
    },

    onCloseRequested(handler: () => Promise<boolean>): () => void {
      if (
        typeof window === "undefined" ||
        typeof window.addEventListener !== "function"
      ) {
        return () => {};
      }
      const listener = (event?: Event) => {
        const veto = () => {
          event?.preventDefault?.();
        };
        try {
          void Promise.resolve(handler()).then(
            (ok) => {
              if (!ok) veto();
            },
            () => {
              veto();
            },
          );
        } catch {
          veto();
        }
      };
      window.addEventListener("beforeunload", listener);
      return () => {
        window.removeEventListener("beforeunload", listener);
      };
    },

    async closeWindow(): Promise<void> {
      if (typeof window !== "undefined" && typeof window.close === "function") {
        window.close();
      }
    },
  };
}
