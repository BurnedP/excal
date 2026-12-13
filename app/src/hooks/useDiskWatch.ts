import { useEffect, type MutableRefObject } from "react";
import type { FileDoc, Host } from "../host";
import { parseExcalidrawScene, type ParsedScene } from "../scene";
import {
  externalChange,
  syncSceneVersion,
  type DocState,
} from "../state/doc";
import type { ThemeMode } from "../theme";

export interface UseDiskWatchParams {
  readonly host: Host;
  readonly watchedPath: string | null;
  readonly docStateRef: MutableRefObject<DocState>;
  readonly themeRef: MutableRefObject<ThemeMode>;
  readonly updateDocState: (updater: (prev: DocState) => DocState) => DocState;
  readonly cancelAutosave: () => void;
  readonly applySceneToEditor: (parsed: ParsedScene) => void;
}

export function useDiskWatch({
  host,
  watchedPath,
  docStateRef,
  themeRef,
  updateDocState,
  cancelAutosave,
  applySceneToEditor,
}: UseDiskWatchParams) {
  useEffect(() => {
    if (watchedPath === null) return;

    let cancelled = false;
    let unwatch: (() => void) | null = null;

    const handleDiskChange = (diskDoc: FileDoc) => {
      if (cancelled) return;
      const result = externalChange(docStateRef.current, diskDoc);
      if (result.action === "ignore") return;

      updateDocState(() => result.state);
      cancelAutosave();

      if (result.action !== "apply") return;

      try {
        const parsed = parseExcalidrawScene(diskDoc.contents, themeRef.current);
        updateDocState((prev) => syncSceneVersion(prev, parsed.sceneVersion));
        applySceneToEditor(parsed);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        updateDocState((prev) => ({
          ...prev,
          error: `Failed to reload ${diskDoc.path}: ${message}`,
        }));
      }
    };

    host
      .watch(watchedPath, handleDiskChange)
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
    themeRef,
    updateDocState,
    watchedPath,
  ]);
}
