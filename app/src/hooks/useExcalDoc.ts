import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import { getHost, type FileDoc } from "../host";
import {
  getSceneVersion,
  parseExcalidrawScene,
  serializeScene,
  type ParsedScene,
} from "../scene";
import {
  createAutosaveScheduler,
  type AutosaveScheduler,
} from "../state/autosave";
import {
  createInitialDocState,
  edited,
  externalChange,
  isDocDirty,
  keepMine,
  loaded,
  loadFromDisk,
  saveFailed,
  saveStarted,
  saveSucceeded,
  syncSceneVersion,
  type DocState,
} from "../state/doc";
import { windowTitle } from "../state/title";
import { loadSavedTheme, saveTheme, type ThemeMode } from "../theme";

function suggestFileName(path: string | null): string {
  if (!path) return "untitled.excalidraw";
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  const base = idx === -1 ? trimmed : trimmed.slice(idx + 1);
  return base || "untitled.excalidraw";
}

function makeEmptyInitialData(theme: ThemeMode): ExcalidrawInitialDataState {
  return {
    elements: [],
    appState: { theme },
    files: {},
  };
}

export function useExcalDoc() {
  const host = useMemo(() => getHost(), []);
  const initialTheme = useMemo(() => loadSavedTheme(), []);

  const [booted, setBooted] = useState(false);
  const [initialData, setInitialData] =
    useState<ExcalidrawInitialDataState | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [failedInitialPath, setFailedInitialPath] = useState<string | null>(
    null,
  );
  const [docState, setDocState] = useState<DocState>(() =>
    createInitialDocState(0),
  );

  const docStateRef = useRef<DocState>(docState);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const themeRef = useRef<ThemeMode>(initialTheme);
  const autosaveRef = useRef<AutosaveScheduler | null>(null);
  const applyingExternalRef = useRef(false);
  const hydratingInitialRef = useRef(true);

  const updateDocState = useCallback(
    (updater: (prev: DocState) => DocState): DocState => {
      const next = updater(docStateRef.current);
      docStateRef.current = next;
      setDocState(next);
      return next;
    },
    [],
  );

  const applySceneToEditor = useCallback((parsed: ParsedScene) => {
    const api = apiRef.current;
    if (!api) return;

    const currentAppState = api.getAppState();
    applyingExternalRef.current = true;

    const fileEntries = Object.values(parsed.restored.files);
    if (fileEntries.length > 0) {
      api.addFiles(fileEntries);
    }

    api.updateScene({
      elements: parsed.restored.elements,
      appState: {
        viewBackgroundColor: parsed.restored.appState.viewBackgroundColor,
        gridSize: parsed.restored.appState.gridSize,
        gridStep: parsed.restored.appState.gridStep,
        gridModeEnabled: parsed.restored.appState.gridModeEnabled,
        scrollX: currentAppState.scrollX,
        scrollY: currentAppState.scrollY,
        zoom: currentAppState.zoom,
        theme: currentAppState.theme,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });

    queueMicrotask(() => {
      applyingExternalRef.current = false;
    });
  }, []);

  const performSave = useCallback(
    async (targetPath: string, expectedHash: string | null) => {
      const api = apiRef.current;
      if (!api) return;

      autosaveRef.current?.cancel();
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();
      const files = api.getFiles();
      const sceneVersion = getSceneVersion(elements);
      const serialized = serializeScene(elements, appState, files);

      updateDocState((prev) => saveStarted(prev));

      try {
        const savedDoc = await host.save(targetPath, serialized, expectedHash);
        const next = updateDocState((prev) =>
          saveSucceeded(prev, savedDoc, sceneVersion),
        );
        if (next.status === "dirty" && next.path !== null) {
          autosaveRef.current?.schedule();
        }
      } catch (err) {
        updateDocState((prev) => saveFailed(prev, err));
      }
    },
    [host, updateDocState],
  );

  const handleSaveAs = useCallback(async () => {
    if (docStateRef.current.status === "saving") return;
    const suggested = suggestFileName(docStateRef.current.path);
    const chosen = await host.pickSavePath(suggested);
    if (!chosen) return;
    await performSave(chosen, null);
  }, [host, performSave]);

  const handleSave = useCallback(async () => {
    const current = docStateRef.current;
    if (current.status === "saving" || current.status === "conflict") return;
    if (current.path === null) {
      await handleSaveAs();
      return;
    }
    await performSave(current.path, current.lastKnownHash);
  }, [handleSaveAs, performSave]);

  const handleOpenWindow = useCallback(async () => {
    const chosen = await host.pickOpenPath();
    if (!chosen) return;
    await host.openWindow(chosen);
  }, [host]);

  const handleNewWindow = useCallback(async () => {
    await host.openWindow(null);
  }, [host]);

  const loadInitialPath = useCallback(
    async (pathToOpen: string | null) => {
      if (pathToOpen === null) {
        setBootError(null);
        setFailedInitialPath(null);
        setInitialData(makeEmptyInitialData(themeRef.current));
        updateDocState(() => createInitialDocState(0));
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
    [applySceneToEditor, host, updateDocState],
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
  }, [host, loadInitialPath]);

  useEffect(() => {
    const scheduler = createAutosaveScheduler(() => {
      const current = docStateRef.current;
      if (current.path !== null && current.status === "dirty") {
        void performSave(current.path, current.lastKnownHash);
      }
    });
    autosaveRef.current = scheduler;
    return () => {
      scheduler.dispose();
      autosaveRef.current = null;
    };
  }, [performSave]);

  useEffect(() => {
    host.setTitle(windowTitle(docState.path, isDocDirty(docState)));
  }, [host, docState.path, docState.status]);

  useEffect(() => {
    const watchedPath = docState.path;
    if (watchedPath === null) return;

    let cancelled = false;
    let unwatch: (() => void) | null = null;

    const handleDiskChange = (diskDoc: FileDoc) => {
      if (cancelled) return;
      const result = externalChange(docStateRef.current, diskDoc);
      if (result.action === "ignore") return;

      updateDocState(() => result.state);
      autosaveRef.current?.cancel();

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
  }, [applySceneToEditor, docState.path, host, updateDocState]);

  const handleExcalidrawChange = useCallback(
    (
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      _files: BinaryFiles,
    ) => {
      if (appState.theme !== themeRef.current) {
        themeRef.current = appState.theme;
        saveTheme(appState.theme);
      }

      const version = getSceneVersion(elements);
      if (hydratingInitialRef.current || applyingExternalRef.current) {
        hydratingInitialRef.current = false;
        applyingExternalRef.current = false;
        updateDocState((prev) => syncSceneVersion(prev, version));
        return;
      }

      const prev = docStateRef.current;
      const next = edited(prev, version);
      if (next !== prev) {
        docStateRef.current = next;
        setDocState(next);
        if (next.status === "dirty" && next.path !== null) {
          autosaveRef.current?.schedule();
        }
      }
    },
    [updateDocState],
  );

  const handleLoadFromDisk = useCallback(() => {
    const diskDoc = docStateRef.current.pendingDiskDoc;
    if (!diskDoc) return;
    autosaveRef.current?.cancel();
    try {
      const parsed = parseExcalidrawScene(diskDoc.contents, themeRef.current);
      updateDocState((prev) => loadFromDisk(prev, diskDoc, parsed.sceneVersion));
      applySceneToEditor(parsed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      updateDocState((prev) => ({
        ...prev,
        error: `Failed to load from disk: ${message}`,
      }));
    }
  }, [applySceneToEditor, updateDocState]);

  const handleKeepMine = useCallback(() => {
    const diskDoc = docStateRef.current.pendingDiskDoc;
    if (!diskDoc) return;
    updateDocState((prev) => keepMine(prev, diskDoc));
    autosaveRef.current?.schedule();
  }, [updateDocState]);

  const handleRetry = useCallback(() => {
    if (bootError !== null && failedInitialPath !== null) {
      void loadInitialPath(failedInitialPath);
      return;
    }
    void handleSave();
  }, [bootError, failedInitialPath, handleSave, loadInitialPath]);

  const setApi = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
  }, []);

  return {
    booted,
    initialData,
    docState,
    activeError: docState.error ?? bootError,
    setApi,
    handleExcalidrawChange,
    handleSave,
    handleSaveAs,
    handleOpenWindow,
    handleNewWindow,
    handleLoadFromDisk,
    handleKeepMine,
    handleRetry,
  };
}
