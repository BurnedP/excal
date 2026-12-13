import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { Host } from "../host";
import { computeSceneVersion, serializeScene } from "../scene";
import {
  createAutosaveScheduler,
  type AutosaveScheduler,
} from "../state/autosave";
import type { CloseSaveResult } from "../state/close";
import {
  assignScratchPath,
  canSaveHereAgain,
  saveAsExpectedHash,
  saveFailed,
  saveStarted,
  saveSucceeded,
  shouldAutosave,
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
  const inFlightSaveRef = useRef<Promise<CloseSaveResult> | null>(null);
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
    ): Promise<CloseSaveResult> => {
      const api = apiRef.current;
      if (!api) {
        return {
          ok: false,
          conflict: false,
          reason: "Editor is not ready",
          state: docStateRef.current,
        };
      }

      autosaveRef.current?.cancel();
      const elements = api.getSceneElementsIncludingDeleted();
      const appState = api.getAppState();
      const files = api.getFiles();
      const sceneVersion = computeSceneVersion(elements, appState);
      const serialized = serializeScene(elements, appState, files);

      updateDocState((prev) => saveStarted(prev));

      const run = (async (): Promise<CloseSaveResult> => {
        try {
          const savedDoc = await host.save(
            targetPath,
            serialized,
            expectedHash,
          );
          const next = updateDocState((prev) =>
            saveSucceeded(prev, savedDoc, sceneVersion),
          );
          if (shouldAutosave(next)) {
            autosaveRef.current?.schedule();
          }
          return { ok: true, conflict: false, reason: null, state: next };
        } catch (err) {
          const next = updateDocState((prev) => saveFailed(prev, err));
          const reason = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            conflict: next.status === "conflict",
            reason,
            state: next,
          };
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
      if (!api) {
        throw new Error("Editor is not ready");
      }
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
        if (shouldAutosave(next)) {
          autosaveRef.current?.schedule();
        }
        return next.path;
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        updateDocState((prev) => ({
          ...prev,
          error: `Failed to allocate scratch file: ${message}`,
          errorKind: "Generic",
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
    const expectedHash = saveAsExpectedHash(docStateRef.current, chosen);
    await performSave(chosen, expectedHash);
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

  const handleSaveHereAgain = useCallback(async () => {
    const current = docStateRef.current;
    if (!canSaveHereAgain(current)) return;
    if (current.path === null) {
      await handleSaveAs();
      return;
    }
    await performSave(current.path, null);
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
      if (shouldAutosave(current) && current.path !== null) {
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
    handleSaveHereAgain,
    handleRetrySave,
  };
}
