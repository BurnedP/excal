export interface ChangedKey {
  readonly key: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface ElementDiff {
  readonly id: string;
  readonly type: string;
  readonly isDeleted: boolean;
  readonly missingElement: boolean;
  readonly droppedKeys: readonly string[];
  readonly changedKeys: readonly ChangedKey[];
  readonly addedKeys: readonly string[];
}

export type KeyCountsByType = Readonly<
  Record<string, Readonly<Record<string, number>>>
>;

export interface FidelityReport {
  readonly inputCount: number;
  readonly outputCount: number;
  readonly duplicateInputIds: number;
  readonly droppedElementIds: readonly string[];
  readonly droppedDeletedElementIds: readonly string[];
  readonly droppedKeysByType: KeyCountsByType;
  readonly changedKeysByType: KeyCountsByType;
  readonly addedKeysByType: KeyCountsByType;
  readonly totalDroppedKeys: number;
  readonly totalChangedKeys: number;
  readonly totalAddedKeys: number;
  readonly diffs: readonly ElementDiff[];
}

type RawElement = Readonly<Record<string, unknown>>;

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  if (typeof a === "object") {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA);
    const keysB = Object.keys(objB);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
      if (!deepEqual(objA[key], objB[key])) return false;
    }
    return true;
  }

  return false;
}

function elementTypeLabel(el: RawElement): string {
  const base = typeof el.type === "string" ? el.type : "unknown";
  if (base === "arrow") {
    return el.elbowed === true ? "arrow(elbow)" : "arrow(standard)";
  }
  return base;
}

function incrementNested(
  target: Record<string, Record<string, number>>,
  typeLabel: string,
  key: string,
): void {
  const bucket = target[typeLabel] ?? {};
  target[typeLabel] = {
    ...bucket,
    [key]: (bucket[key] ?? 0) + 1,
  };
}

export function compareElementsFidelity(
  inputElements: readonly RawElement[],
  outputElements: readonly RawElement[],
): FidelityReport {
  const outputById = new Map<string, RawElement>();
  for (const el of outputElements) {
    if (typeof el.id === "string" && !outputById.has(el.id)) {
      outputById.set(el.id, el);
    }
  }

  const seenInputIds = new Set<string>();
  const droppedElementIds: string[] = [];
  const droppedDeletedElementIds: string[] = [];
  const droppedKeysByType: Record<string, Record<string, number>> = {};
  const changedKeysByType: Record<string, Record<string, number>> = {};
  const addedKeysByType: Record<string, Record<string, number>> = {};
  const diffs: ElementDiff[] = [];

  let duplicateInputIds = 0;
  let totalDroppedKeys = 0;
  let totalChangedKeys = 0;
  let totalAddedKeys = 0;

  for (let i = 0; i < inputElements.length; i++) {
    const inEl = inputElements[i];
    const id = typeof inEl.id === "string" ? inEl.id : "<missing-id>";
    const typeLabel = elementTypeLabel(inEl);
    const isDeleted = inEl.isDeleted === true;

    let outEl: RawElement | undefined;
    if (seenInputIds.has(id)) {
      duplicateInputIds += 1;
      const positional = outputElements[i];
      if (positional && positional.type === inEl.type) {
        outEl = positional;
      }
    } else {
      seenInputIds.add(id);
      outEl = outputById.get(id);
    }

    if (!outEl) {
      if (isDeleted) {
        droppedDeletedElementIds.push(id);
      } else {
        droppedElementIds.push(id);
      }
      diffs.push({
        id,
        type: typeLabel,
        isDeleted,
        missingElement: true,
        droppedKeys: [],
        changedKeys: [],
        addedKeys: [],
      });
      continue;
    }

    const droppedKeys: string[] = [];
    const changedKeys: ChangedKey[] = [];
    const addedKeys: string[] = [];

    for (const key of Object.keys(inEl)) {
      if (!Object.prototype.hasOwnProperty.call(outEl, key)) {
        droppedKeys.push(key);
        incrementNested(droppedKeysByType, typeLabel, key);
        totalDroppedKeys += 1;
      } else if (!deepEqual(inEl[key], outEl[key])) {
        changedKeys.push({ key, before: inEl[key], after: outEl[key] });
        incrementNested(changedKeysByType, typeLabel, key);
        totalChangedKeys += 1;
      }
    }

    for (const key of Object.keys(outEl)) {
      if (!Object.prototype.hasOwnProperty.call(inEl, key)) {
        addedKeys.push(key);
        incrementNested(addedKeysByType, typeLabel, key);
        totalAddedKeys += 1;
      }
    }

    if (
      droppedKeys.length > 0 ||
      changedKeys.length > 0 ||
      addedKeys.length > 0
    ) {
      diffs.push({
        id,
        type: typeLabel,
        isDeleted,
        missingElement: false,
        droppedKeys,
        changedKeys,
        addedKeys,
      });
    }
  }

  return {
    inputCount: inputElements.length,
    outputCount: outputElements.length,
    duplicateInputIds,
    droppedElementIds,
    droppedDeletedElementIds,
    droppedKeysByType,
    changedKeysByType,
    addedKeysByType,
    totalDroppedKeys,
    totalChangedKeys,
    totalAddedKeys,
    diffs,
  };
}
