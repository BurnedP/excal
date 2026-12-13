import { CaptureUpdateAction, Excalidraw, getSceneVersion } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { baseName, initialPath, openDoc, parseScene, saveDoc, serialize, type Scene } from "./doc";
import { excal, log, native, type FileDoc } from "./native";
import { runArgvProbes, runProbes } from "./probes";

interface DocState {
  path: string | null;
  hash: string | null;
  version: number;
}

const START = performance.now();

// Startup markers for bench/measure.mjs: the first onChange of all, and the
// first one that carries the loaded scene. Same measure as the Tauri host.
const seen = { any: false, scene: false };
function markOnChange(count: number): void {
  if (!seen.any) {
    seen.any = true;
    log("onchange-first", { ms: Math.round(performance.now() - START), elements: count });
  }
  if (!seen.scene && count > 0) {
    seen.scene = true;
    log("onchange-scene", { ms: Math.round(performance.now() - START), elements: count });
  }
}

function setTitle(path: string | null, dirty: boolean): void {
  const title = `${dirty ? "● " : ""}${baseName(path)} · excal`;
  if (native) native.window.setTitle(title);
  else document.title = title;
}

function afterTwoFrames(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

async function loadInitial(): Promise<{ path: string | null; doc: FileDoc | null; scene: Scene | null }> {
  const path = await initialPath();
  log("argv", { path, launch: await native?.activation?.getInitial().catch((e) => String(e)) });
  if (!path) return { path: null, doc: null, scene: null };
  const { doc, scene } = await openDoc(path);
  return { path, doc, scene };
}

export function App() {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [initial] = useState(() => loadInitial());
  const docRef = useRef<DocState>({ path: null, hash: null, version: 0 });
  const dirtyRef = useRef(false);

  // First load, READY marker, file watcher.
  useEffect(() => {
    if (!api) return;
    runProbes();
    let stopListen: (() => void) | undefined;
    initial
      .then(async ({ path, doc, scene }) => {
        if (scene) api.updateScene({ elements: scene.elements, appState: { ...scene.appState }, captureUpdate: CaptureUpdateAction.NEVER });
        if (scene?.files) api.addFiles(Object.values(scene.files));
        const version = getSceneVersion(api.getSceneElements());
        docRef.current = { path, hash: doc?.hash ?? null, version };
        setTitle(path, false);
        const launch = await native?.activation?.getInitial().catch(() => undefined);
        if (launch) void runArgvProbes(launch.argv, () => excal<string | null>("pick_open"));
        afterTwoFrames(() => log("ready", { ms: Math.round(performance.now() - START), sinceOrigin: Math.round(performance.now()), elements: api.getSceneElements().length }));
        if (!path || !native) return;
        const watchId = await excal<string>("watch", { path });
        stopListen = native.listen<{ watchId: string; doc: FileDoc }>("excal:file-changed", (event) => {
          if (event.watchId !== watchId) return;
          void applyExternal(api, event.doc);
        });
        log("watching", { watchId });
      })
      .catch((error) => log("load-error", serializeError(error)));
    return () => stopListen?.();
  }, [api, initial]);

  async function applyExternal(target: ExcalidrawImperativeAPI, doc: FileDoc): Promise<void> {
    if (doc.hash === docRef.current.hash) return log("watch-own-write", { hash: doc.hash });
    if (dirtyRef.current) return log("watch-conflict", { hash: doc.hash });
    const scene = await parseScene(doc.contents);
    target.updateScene({ elements: scene.elements, captureUpdate: CaptureUpdateAction.NEVER });
    docRef.current = { ...docRef.current, hash: doc.hash, version: getSceneVersion(target.getSceneElements()) };
    log("watch-applied", { hash: doc.hash, elements: scene.elements.length });
  }

  async function save(saveAs: boolean): Promise<void> {
    if (!api) return;
    try {
      let { path, hash } = docRef.current;
      if (saveAs || !path) {
        path = await excal<string | null>("pick_save", { suggestedName: baseName(path).replace(/^Untitled$/, "drawing.excalidraw") });
        hash = null;
        if (!path) return log("save-cancelled", {});
      }
      const doc = await saveDoc(path, serialize(api), hash);
      docRef.current = { path, hash: doc.hash, version: getSceneVersion(api.getSceneElements()) };
      dirtyRef.current = false;
      setTitle(path, false);
      log("saved", { path, hash: doc.hash });
    } catch (error) {
      log("save-error", serializeError(error));
    }
  }

  async function openViaDialog(): Promise<void> {
    const path = await excal<string | null>("pick_open");
    log("pick-open", { path });
    if (path) await excal("open_window", { path });
  }

  // Shortcuts. Capture phase so Excalidraw's own Ctrl+S / Ctrl+O never run.
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (!["s", "o", "n"].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      log("key", { key, shift: event.shiftKey });
      if (key === "s") void save(event.shiftKey);
      else if (key === "o") void openViaDialog().catch((e) => log("open-error", serializeError(e)));
      else void excal("open_window", { path: null }).catch((e) => log("window-error", serializeError(e)));
    }
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  });

  // Close: Rust keeps the window open and asks us to flush (3 s grace).
  useEffect(() => {
    if (!native) return;
    return native.listen("excal:close-requested", () => {
      const flush = dirtyRef.current && docRef.current.path ? save(false) : Promise.resolve();
      void flush.finally(() => {
        log("close-flushed", { dirty: dirtyRef.current });
        native?.window.close();
      });
    });
  });

  // Handles for test-control dom.eval.
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__excal = {
      api,
      save,
      openViaDialog,
      openWindowJs: (path: string | null) => window.open(path ? `/?path=${encodeURIComponent(path)}` : "/?w=1", "_blank"),
      openWindowRust: (path: string | null) => excal("open_window", { path }),
      setTitleRust: (title: string) => excal("set_title", { title }),
      argv: () => excal("argv"),
      dirty: () => dirtyRef.current,
    };
  });

  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <Excalidraw
        onExcalidrawAPI={setApi}
        handleKeyboardGlobally
        initialData={null}
        onChange={(elements) => {
          markOnChange(elements.length);
          const dirty = getSceneVersion(elements) !== docRef.current.version;
          if (dirty !== dirtyRef.current) {
            dirtyRef.current = dirty;
            setTitle(docRef.current.path, dirty);
          }
        }}
        renderTopRightUI={() => (
          <div style={{ display: "flex", gap: 4 }}>
            <button onClick={() => void openViaDialog()}>Open…</button>
            <button onClick={() => void save(true)}>Save as…</button>
            <button onClick={() => void excal("open_window", { path: null })}>New window</button>
          </div>
        )}
      />
    </div>
  );
}

function serializeError(error: unknown): unknown {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return error;
}
