// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { parseExcalidrawScene } from "./scene";

function makeJson(appState: Record<string, unknown>): string {
  return JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "excal",
    elements: [],
    appState,
    files: {},
  });
}

describe("scene version includes persisted appState fields (L2)", () => {
  it("changes sceneVersion when viewBackgroundColor or grid settings change", () => {
    const base = parseExcalidrawScene(
      makeJson({
        viewBackgroundColor: "#ffffff",
        gridSize: 20,
        gridStep: 5,
        gridModeEnabled: false,
      }),
      "light",
    );
    const bgChanged = parseExcalidrawScene(
      makeJson({
        viewBackgroundColor: "#000000",
        gridSize: 20,
        gridStep: 5,
        gridModeEnabled: false,
      }),
      "light",
    );
    const gridModeChanged = parseExcalidrawScene(
      makeJson({
        viewBackgroundColor: "#ffffff",
        gridSize: 20,
        gridStep: 5,
        gridModeEnabled: true,
      }),
      "light",
    );
    const gridSizeChanged = parseExcalidrawScene(
      makeJson({
        viewBackgroundColor: "#ffffff",
        gridSize: 40,
        gridStep: 5,
        gridModeEnabled: false,
      }),
      "light",
    );
    const gridStepChanged = parseExcalidrawScene(
      makeJson({
        viewBackgroundColor: "#ffffff",
        gridSize: 20,
        gridStep: 10,
        gridModeEnabled: false,
      }),
      "light",
    );

    expect(bgChanged.sceneVersion).not.toBe(base.sceneVersion);
    expect(gridModeChanged.sceneVersion).not.toBe(base.sceneVersion);
    expect(gridSizeChanged.sceneVersion).not.toBe(base.sceneVersion);
    expect(gridStepChanged.sceneVersion).not.toBe(base.sceneVersion);
  });
});
