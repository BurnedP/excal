import { describe, expect, it } from "vitest";
import { combineSceneVersion, hashPersistedAppState } from "./sceneVersion";

describe("sceneVersion (L2)", () => {
  it("hashes persisted appState fields stably and ignores non-persisted fields", () => {
    const base = {
      viewBackgroundColor: "#ffffff",
      gridSize: 20,
      gridStep: 5,
      gridModeEnabled: false,
    };
    expect(hashPersistedAppState(base)).toBe(
      hashPersistedAppState({
        ...base,
        scrollX: 100,
        zoom: 2,
      } as typeof base),
    );
    expect(hashPersistedAppState(undefined)).toBe(hashPersistedAppState(null));
    expect(hashPersistedAppState({})).toBe(
      hashPersistedAppState({
        viewBackgroundColor: "",
        gridSize: null,
        gridStep: null,
        gridModeEnabled: false,
      }),
    );
  });

  it("changes combined version when elementsVersion or any persisted appState field changes", () => {
    const baseState = {
      viewBackgroundColor: "#ffffff",
      gridSize: 20,
      gridStep: 5,
      gridModeEnabled: false,
    };
    const v0 = combineSceneVersion(42, baseState);

    expect(combineSceneVersion(43, baseState)).not.toBe(v0);
    expect(
      combineSceneVersion(42, { ...baseState, viewBackgroundColor: "#111111" }),
    ).not.toBe(v0);
    expect(combineSceneVersion(42, { ...baseState, gridSize: 40 })).not.toBe(v0);
    expect(combineSceneVersion(42, { ...baseState, gridStep: 10 })).not.toBe(v0);
    expect(
      combineSceneVersion(42, { ...baseState, gridModeEnabled: true }),
    ).not.toBe(v0);

    // Reverting returns exact same version
    expect(combineSceneVersion(42, { ...baseState })).toBe(v0);
  });
});
