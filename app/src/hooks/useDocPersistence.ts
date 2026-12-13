import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { Host } from "../host";
import { hashElementsVersion, serializeScene } from "../scene";
import {
  createAutosaveScheduler,
  type AutosaveScheduler,
} from "../state/autosave";
import {
  assignScratchPath,
  saveFailed,
  saveStarted,
  saveSucceeded,
  type DocState,
} from "../state/doc";
import { isScratchPath, suggestSaveFileName } from "../state/title";

export interface UseDocPersistenceParams {
  readonly host: Host;
  readonly apiRef: MutableRefObject<ExcalidrawImperativeAPI | null>;
  readonly docStateRef: MutableRefObject<DocState>;
  readonly updateDocState: (updater: (prev: DocState) => DocState) => DocState;
}

export function useDocPersistence({
  host,
  apiRef,
  docStateRef,
  updateDocState,
}: UseDocPersistenceParams) {
  const autosaveRef = useRef<AutosaveScheduler | null>(null);
  const inFlightSaveRef = useRef<Promise<DocState> | null>(null);
  const scratchPathPromiseRef = useRef<Promise<string | null> | null>(null);

  const scheduleAutosave = useCallback(() => {
    autosaveRef.current?.schedule();
  }, []);

  const cancelAutosave = useCallback(() => {
    autosaveRef.current?.cancel();
  }, []);

  const waitForInFlightSave = useCallback(async () => {
    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
    }
  }, []);

  const performSave = useCallback(
    async (
      targetPath: string,
      expectedHash: string | null,
    ): Promise<DocState> => {
      const api = apiRef.current;
      if (!api) return docStateRef.current;

      autosaveRef.current?.cancel();
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();
      const files = api.getFiles();
      const sceneVersion = hashElementsVersion(elements);
      const serialized = serializeScene(elements, appState, files);

      updateDocState((prev) => saveStarted(prev));

      const run = (async (): Promise<DocState> => {
        try {
          const savedDoc = await host.save(
            targetPath,
            serialized,
            expectedHash,
          );
          const next = updateDocState((prev) =>
            saveSucceeded(prev, savedDoc, sceneVersion),
          );
          if (next.status === "dirty" && next.path !== null) {
            autosaveRef.current?.schedule();
          }
          return next;
        } catch (err) {
          return updateDocState((prev) => saveFailed(prev, err));
        }
      })();

      inFlightSaveRef.current = run;
      try {
        return await run;
      } finally {
        if (inFlightSaveRef.current === run) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [apiRef, docStateRef, host, updateDocState],
  );

  const saveConflictCopy = useCallback(
    async (targetPath: string): Promise<void> => {
      const api = apiRef.current;
      if (!api) return;
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();
      const files = api.getFiles();
      const serialized = serializeScene(elements, appState, files);
      await host.save(targetPath, serialized, null);
    },
    [apiRef, host],
  );

  const ensureScratchPath = useCallback(async (): Promise<string | null> => {
    if (docStateRef.current.path !== null) {
      return docStateRef.current.path;
    }
    if (scratchPathPromiseRef.current !== null) {
      return scratchPathPromiseRef.current;
    }

    const promise = host
      .scratchPath()
      .then((path) => {
        const next = updateDocState((prev) => assignScratchPath(prev, path));
        if (next.status === "dirty" && next.path !== null) {
          autosaveRef.current?.schedule();
        }
        return next.path;
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        updateDocState((prev) => ({
          ...prev,
          error: `Failed to allocate scratch file: ${message}`,
        }));
        return null;
      })
      .finally(() => {
        scratchPathPromiseRef.current = null;
      });

    scratchPathPromiseRef.current = promise;
    return promise;
  }, [docStateRef, host, updateDocState]);

  const handleSaveAs = useCallback(async () => {
    if (docStateRef.current.status === "saving") return;
    const suggested = suggestSaveFileName(docStateRef.current.path);
    const chosen = await host.pickSavePath(suggested);
    if (!chosen) return;
    await performSave(chosen, null);
  }, [docStateRef, host, performSave]);

  const handleSave = useCallback(async () => {
    const current = docStateRef.current;
    if (current.status === "saving" || current.status === "conflict") return;
    if (current.path === null || isScratchPath(current.path)) {
      await handleSaveAs();
      return;
    }
    await performSave(current.path, current.lastKnownHash);
  }, [docStateRef, handleSaveAs, performSave]);

  const handleRetrySave = useCallback(async () => {
    const current = docStateRef.current;
    if (current.status === "saving" || current.status === "conflict") return;
    if (current.path === null) {
      await handleSaveAs();
      return;
    }
    await performSave(current.path, current.lastKnownHash);
  }, [docStateRef, handleSaveAs, performSave]);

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
  }, [docStateRef, performSave]);

  return {
    scheduleAutosave,
    cancelAutosave,
    waitForInFlightSave,
    ensureScratchPath,
    performSave,
    saveConflictCopy,
    handleSave,
    handleSaveAs,
    handleRetrySave,
  };
}
