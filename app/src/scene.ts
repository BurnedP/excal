import {
  getSceneVersion,
  restore,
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

  const restored = restore(
    {
      elements: record.elements ?? [],
      appState: {
        ...(record.appState ?? {}),
        theme,
      },
      files: record.files ?? {},
    },
    null,
    null,
    { repairBindings: true, refreshDimensions: false },
  );

  return {
    restored,
    sceneVersion: getSceneVersion(restored.elements),
  };
}

export function serializeScene(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
): string {
  return serializeAsJSON(elements, appState, files, "local");
}

export { getSceneVersion };
