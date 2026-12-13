import { useEffect, type MutableRefObject } from "react";
import type { Host } from "../host";
import { executeCloseFlow, type CloseSaveResult } from "../state/close";
import { closeSaveFailed, closeVetoFailed, type DocState } from "../state/doc";

export interface UseCloseGuardParams {
  readonly host: Host;
  readonly docStateRef: MutableRefObject<DocState>;
  readonly updateDocState: (updater: (prev: DocState) => DocState) => DocState;
  readonly cancelAutosave: () => void;
  readonly waitForInFlightSave: () => Promise<void>;
  readonly performSave: (
    targetPath: string,
    expectedHash: string | null,
  ) => Promise<CloseSaveResult>;
  readonly saveConflictCopy: (targetPath: string) => Promise<void>;
}

export function useCloseGuard({
  host,
  docStateRef,
  updateDocState,
  cancelAutosave,
  waitForInFlightSave,
  performSave,
  saveConflictCopy,
}: UseCloseGuardParams) {
  useEffect(() => {
    return host.onCloseRequested(
      () =>
        executeCloseFlow({
          getState: () => docStateRef.current,
          cancelAutosave,
          waitForInFlightSave,
          saveDoc: performSave,
          freshScratchPath: () => host.scratchPath(),
          saveConflictCopy,
          onCloseFailed: (reason) => {
            updateDocState((prev) => closeSaveFailed(prev, reason));
          },
        }),
      (message) => {
        updateDocState((prev) => closeVetoFailed(prev, message));
      },
    );
  }, [
    cancelAutosave,
    docStateRef,
    host,
    performSave,
    saveConflictCopy,
    updateDocState,
    waitForInFlightSave,
  ]);
}
