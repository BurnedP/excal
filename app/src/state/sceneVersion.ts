export interface PersistedAppStateFields {
  readonly viewBackgroundColor?: string | null;
  readonly gridSize?: number | null;
  readonly gridStep?: number | null;
  readonly gridModeEnabled?: boolean | null;
}

function hashString32(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function hashPersistedAppState(
  appState?: PersistedAppStateFields | null,
): number {
  const bg = appState?.viewBackgroundColor ?? "";
  const gridSize = appState?.gridSize ?? null;
  const gridStep = appState?.gridStep ?? null;
  const gridModeEnabled = Boolean(appState?.gridModeEnabled);
  const canonical = `${bg}|${gridSize === null ? "" : gridSize}|${gridStep === null ? "" : gridStep}|${gridModeEnabled ? 1 : 0}`;
  return hashString32(canonical);
}

export function combineSceneVersion(
  elementsVersion: number,
  appState?: PersistedAppStateFields | null,
): number {
  const stateHash = hashPersistedAppState(appState);
  let combined = (elementsVersion >>> 0) ^ 0x9e3779b9;
  combined = Math.imul(combined ^ stateHash, 0x85ebca6b) >>> 0;
  combined = Math.imul(combined ^ (combined >>> 13), 0xc2b2ae35) >>> 0;
  return (combined ^ (combined >>> 16)) >>> 0;
}
