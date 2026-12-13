import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import { getHost } from "../host";
import {
  computeSceneVersion,
  EMPTY_SCENE_VERSION,
  parseExcalidrawScene,
  type ParsedScene,
} from "../scene";
import {
  activeError,
  createInitialDocState,
  edited,
  isDocDirty,
  keepMine,
  loadFromDisk,
  retryTarget,
  shouldAutosave,
  syncSceneVersion,
  type DocState,
} from "../state/doc";
import { windowTitle } from "../state/title";
import { loadSavedTheme, saveTheme, type ThemeMode } from "../theme";
import { useCloseGuard } from "./useCloseGuard";
import { useDiskWatch } from "./useDiskWatch";
import { useDocBoot } from "./useDocBoot";
import { useDocPersistence } from "./useDocPersistence";

export function useExcalDoc() {
  const host = useMemo(() => getHost(), []);
  const initialTheme = useMemo(() => loadSavedTheme(), []);

  const [docState, setDocState] = useState<DocState>(() =>
    createInitialDocState(EMPTY_SCENE_VERSION),
  );

  const docStateRef = useRef<DocState>(docState);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const themeRef = useRef<ThemeMode>(initialTheme);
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

  const boot = useDocBoot({
    host,
    apiRef,
    themeRef,
    updateDocState,
    applySceneToEditor,
  });

  const persistence = useDocPersistence({
    host,
    apiRef,
    docStateRef,
    updateDocState,
  });

  const watchedPath = docState.lastKnownHash !== null ? docState.path : null;

  useDiskWatch({
    host,
    watchedPath,
    docStateRef,
    themeRef,
    updateDocState,
    scheduleAutosave: persistence.scheduleAutosave,
    cancelAutosave: persistence.cancelAutosave,
    applySceneToEditor,
  });

  useCloseGuard({
    host,
    docStateRef,
    updateDocState,
    cancelAutosave: persistence.cancelAutosave,
    waitForInFlightSave: persistence.waitForInFlightSave,
    performSave: persistence.performSave,
    saveConflictCopy: persistence.saveConflictCopy,
  });

  useEffect(() => {
    host.setTitle(windowTitle(docState.path, isDocDirty(docState)));
  }, [host, docState.path, docState.status]);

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

      const version = computeSceneVersion(elements, appState);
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
        if (next.status === "dirty") {
          if (next.path === null) {
            void persistence.ensureScratchPath();
          } else if (shouldAutosave(next)) {
            persistence.scheduleAutosave();
          }
        }
      }
    },
    [persistence, updateDocState],
  );

  const handleOpenWindow = useCallback(async () => {
    const chosen = await host.pickOpenPath();
    if (!chosen) return;
    await host.openWindow(chosen);
  }, [host]);

  const handleNewWindow = useCallback(async () => {
    await host.openWindow(null);
  }, [host]);

  const handleLoadFromDisk = useCallback(() => {
    const diskDoc = docStateRef.current.pendingDiskDoc;
    if (!diskDoc) return;
    persistence.cancelAutosave();
    try {
      const parsed = parseExcalidrawScene(diskDoc.contents, themeRef.current);
      updateDocState((prev) =>
        loadFromDisk(prev, diskDoc, parsed.sceneVersion),
      );
      applySceneToEditor(parsed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      updateDocState((prev) => ({
        ...prev,
        error: `Failed to load from disk: ${message}`,
        errorKind: "Generic",
      }));
    }
  }, [applySceneToEditor, persistence, updateDocState]);

  const handleKeepMine = useCallback(() => {
    const diskDoc = docStateRef.current.pendingDiskDoc;
    if (!diskDoc) return;
    updateDocState((prev) => keepMine(prev, diskDoc));
    persistence.scheduleAutosave();
  }, [persistence, updateDocState]);

  const handleRetry = useCallback(() => {
    const target = retryTarget(docStateRef.current);
    if (target.kind === "reloadInitial") {
      void boot.loadInitialPath(target.path);
      return;
    }
    void persistence.handleRetrySave();
  }, [boot, persistence]);

  const handleDiscardAndClose = useCallback(() => {
    void host.closeWindow();
  }, [host]);

  const setApi = useCallback((api: ExcalidrawImperativeAPI | null) => {
    apiRef.current = api;
  }, []);

  return {
    booted: boot.booted,
    initialData: boot.initialData,
    docState,
    activeError: activeError(docState),
    setApi,
    handleExcalidrawChange,
    handleSave: persistence.handleSave,
    handleSaveAs: persistence.handleSaveAs,
    handleSaveHereAgain: persistence.handleSaveHereAgain,
    handleOpenWindow,
    handleNewWindow,
    handleLoadFromDisk,
    handleKeepMine,
    handleRetry,
    handleDiscardAndClose,
  };
}
