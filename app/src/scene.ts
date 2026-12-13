import {
  hashElementsVersion,
  restoreAppState,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { RestoredDataState } from "@excalidraw/excalidraw/data/restore";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import { HostError } from "./host/types";
import type { ThemeMode } from "./theme";

export interface ParsedScene {
  readonly restored: RestoredDataState;
  readonly sceneVersion: number;
}

export const EMPTY_SCENE_VERSION = hashElementsVersion([]);

export function parseExcalidrawScene(
  contents: string,
  theme: ThemeMode,
): ParsedScene {
  let raw: unknown;
  try {
    raw = JSON.parse(contents);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new HostError("Invalid", `Invalid Excalidraw JSON: ${detail}`);
  }

  if (
    typeof raw !== "object" ||
    raw === null ||
    (raw as { type?: unknown }).type !== "excalidraw"
  ) {
    throw new HostError(
      "Invalid",
      'Invalid Excalidraw file: expected "type": "excalidraw"',
    );
  }

  const record = raw as {
    elements?: readonly ExcalidrawElement[] | null;
    appState?: Partial<AppState> | null;
    files?: BinaryFiles;
  };

  const elements = restoreElements(record.elements ?? [], null, {
    repairBindings: true,
    refreshDimensions: false,
  });
  const appState = restoreAppState(
    {
      ...(record.appState ?? {}),
      theme,
    },
    null,
  );
  const restored: RestoredDataState = {
    elements,
    appState,
    files: record.files ?? {},
  };

  return {
    restored,
    sceneVersion: hashElementsVersion(restored.elements),
  };
}

export function serializeScene(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
): string {
  return serializeAsJSON(elements, appState, files, "local");
}

export { hashElementsVersion };
