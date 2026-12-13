import { useCallback, useEffect, useState, type MutableRefObject } from "react";
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import type { Host } from "../host";
import {
  EMPTY_SCENE_VERSION,
  parseExcalidrawScene,
  type ParsedScene,
} from "../scene";
import { createInitialDocState, loaded, type DocState } from "../state/doc";
import type { ThemeMode } from "../theme";

function makeEmptyInitialData(theme: ThemeMode): ExcalidrawInitialDataState {
  return {
    elements: [],
    appState: { theme },
    files: {},
  };
}

export interface UseDocBootParams {
  readonly host: Host;
  readonly apiRef: MutableRefObject<ExcalidrawImperativeAPI | null>;
  readonly themeRef: MutableRefObject<ThemeMode>;
  readonly updateDocState: (updater: (prev: DocState) => DocState) => DocState;
  readonly applySceneToEditor: (parsed: ParsedScene) => void;
}

export function useDocBoot({
  host,
  apiRef,
  themeRef,
  updateDocState,
  applySceneToEditor,
}: UseDocBootParams) {
  const [booted, setBooted] = useState(false);
  const [initialData, setInitialData] =
    useState<ExcalidrawInitialDataState | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [failedInitialPath, setFailedInitialPath] = useState<string | null>(
    null,
  );

  const loadInitialPath = useCallback(
    async (pathToOpen: string | null) => {
      if (pathToOpen === null) {
        setBootError(null);
        setFailedInitialPath(null);
        setInitialData(makeEmptyInitialData(themeRef.current));
        updateDocState(() => createInitialDocState(EMPTY_SCENE_VERSION));
        setBooted(true);
        return;
      }

      try {
        const doc = await host.open(pathToOpen);
        const parsed = parseExcalidrawScene(doc.contents, themeRef.current);
        setBootError(null);
        setFailedInitialPath(null);
        updateDocState(() => loaded(doc, parsed.sceneVersion));

        if (apiRef.current) {
          applySceneToEditor(parsed);
        } else {
          setInitialData({
            elements: parsed.restored.elements,
            appState: {
              ...parsed.restored.appState,
              theme: themeRef.current,
            },
            files: parsed.restored.files,
            scrollToContent: true,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setBootError(`Failed to open ${pathToOpen}: ${message}`);
        setFailedInitialPath(pathToOpen);
        if (!apiRef.current) {
          setInitialData(makeEmptyInitialData(themeRef.current));
        }
      } finally {
        setBooted(true);
      }
    },
    [apiRef, applySceneToEditor, host, themeRef, updateDocState],
  );

  useEffect(() => {
    let active = true;
    host
      .initialPath()
      .then((path) => {
        if (!active) return;
        return loadInitialPath(path);
      })
      .catch((err) => {
        if (!active) return;
        const message = err instanceof Error ? err.message : String(err);
        setBootError(`Failed to read initial path: ${message}`);
        setInitialData(makeEmptyInitialData(themeRef.current));
        setBooted(true);
      });
    return () => {
      active = false;
    };
  }, [host, loadInitialPath, themeRef]);

  return {
    booted,
    initialData,
    bootError,
    failedInitialPath,
    loadInitialPath,
  };
}
