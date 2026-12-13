import { useEffect, type MutableRefObject } from "react";
import type { Host } from "../host";
import { conflictCopyPath, planCloseAction } from "../state/close";
import type { DocState } from "../state/doc";

export interface UseCloseGuardParams {
  readonly host: Host;
  readonly docStateRef: MutableRefObject<DocState>;
  readonly cancelAutosave: () => void;
  readonly waitForInFlightSave: () => Promise<void>;
  readonly ensureScratchPath: () => Promise<string | null>;
  readonly performSave: (
    targetPath: string,
    expectedHash: string | null,
  ) => Promise<DocState>;
  readonly saveConflictCopy: (targetPath: string) => Promise<void>;
}

export function useCloseGuard({
  host,
  docStateRef,
  cancelAutosave,
  waitForInFlightSave,
  ensureScratchPath,
  performSave,
  saveConflictCopy,
}: UseCloseGuardParams) {
  useEffect(() => {
    return host.onCloseRequested(async () => {
      cancelAutosave();
      await waitForInFlightSave();

      const action = planCloseAction(docStateRef.current);
      if (action.kind === "noop") {
        return;
      }

      if (action.kind === "saveConflictCopy") {
        await saveConflictCopy(action.targetPath);
        return;
      }

      if (action.kind === "saveToScratch") {
        const scratchPath = await ensureScratchPath();
        if (scratchPath !== null) {
          await performSave(scratchPath, null);
        }
        return;
      }

      const result = await performSave(action.targetPath, action.expectedHash);
      if (result.status === "conflict" && result.path !== null) {
        await saveConflictCopy(conflictCopyPath(result.path));
      }
    });
  }, [
    cancelAutosave,
    docStateRef,
    ensureScratchPath,
    host,
    performSave,
    saveConflictCopy,
    waitForInFlightSave,
  ]);
}
