import { useEffect, type MutableRefObject } from "react";
import type { FileDoc, Host } from "../host";
import { parseExcalidrawScene, type ParsedScene } from "../scene";
import {
  resolveExternalReload,
  shouldAutosave,
  type DocState,
} from "../state/doc";
import type { ThemeMode } from "../theme";

export interface UseDiskWatchParams {
  readonly host: Host;
  readonly watchedPath: string | null;
  readonly docStateRef: MutableRefObject<DocState>;
  readonly themeRef: MutableRefObject<ThemeMode>;
  readonly updateDocState: (updater: (prev: DocState) => DocState) => DocState;
  readonly scheduleAutosave: () => void;
  readonly cancelAutosave: () => void;
  readonly applySceneToEditor: (parsed: ParsedScene) => void;
}

export function useDiskWatch({
  host,
  watchedPath,
  docStateRef,
  themeRef,
  updateDocState,
  scheduleAutosave,
  cancelAutosave,
  applySceneToEditor,
}: UseDiskWatchParams) {
  useEffect(() => {
    if (watchedPath === null) return;

    let cancelled = false;
    let unwatch: (() => void) | null = null;

    const handleDiskChange = (diskDoc: FileDoc) => {
      if (cancelled) return;
      const prev = docStateRef.current;
      if (diskDoc.path !== prev.path) return;
      const result = resolveExternalReload(prev, diskDoc, (contents) =>
        parseExcalidrawScene(contents, themeRef.current),
      );

      if (result.state !== prev) {
        updateDocState(() => result.state);
      }

      if (result.action === "ignore") {
        if (result.state !== prev && shouldAutosave(result.state)) {
          scheduleAutosave();
        }
        return;
      }

      cancelAutosave();

      if (result.action === "apply") {
        applySceneToEditor(result.parsed);
      }
    };

    host
      .watch(watchedPath, docStateRef.current.lastKnownHash, handleDiskChange)
      .then((stop) => {
        if (cancelled) {
          stop();
        } else {
          unwatch = stop;
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        updateDocState((prev) => ({
          ...prev,
          error: `File watch error: ${message}`,
          errorKind: "Generic",
        }));
      });

    return () => {
      cancelled = true;
      unwatch?.();
    };
  }, [
    applySceneToEditor,
    cancelAutosave,
    docStateRef,
    host,
    scheduleAutosave,
    themeRef,
    updateDocState,
    watchedPath,
  ]);
}
