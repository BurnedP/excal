import { describe, expect, it } from "vitest";
import { compareElementsFidelity, deepEqual } from "./fidelity";

describe("deepEqual", () => {
  it("compares primitives, arrays, and objects regardless of key order", () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual(null, null)).toBe(true);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual([1, [2, 3]], [1, [2, 3]])).toBe(true);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(deepEqual({ a: 1, b: [2] }, { b: [2], a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe("compareElementsFidelity", () => {
  it("detects dropped, changed, added keys and missing elements", () => {
    const input = [
      { id: "r1", type: "rectangle", x: 10, legacy: true, isDeleted: false },
      { id: "a1", type: "arrow", elbowed: true, x: 5, isDeleted: false },
      { id: "d1", type: "text", x: 0, isDeleted: true },
    ];
    const output = [
      { id: "r1", type: "rectangle", x: 20, extra: "ok", isDeleted: false },
    ];

    const report = compareElementsFidelity(input, output);
    expect(report.droppedElementIds).toEqual(["a1"]);
    expect(report.droppedDeletedElementIds).toEqual(["d1"]);
    expect(report.droppedKeysByType).toEqual({ rectangle: { legacy: 1 } });
    expect(report.changedKeysByType).toEqual({ rectangle: { x: 1 } });
    expect(report.addedKeysByType).toEqual({ rectangle: { extra: 1 } });
    expect(report.totalDroppedKeys).toBe(1);
    expect(report.totalChangedKeys).toBe(1);
    expect(report.totalAddedKeys).toBe(1);
  });

  it("handles duplicate input IDs via positional fallback without cross-type collision", () => {
    const input = [
      { id: "dup", type: "rectangle", x: 1, isDeleted: false },
      { id: "dup", type: "text", x: 2, isDeleted: false },
    ];
    const output = [
      { id: "dup", type: "rectangle", x: 1, isDeleted: false },
      { id: "new-rand", type: "text", x: 2, isDeleted: false },
    ];

    const report = compareElementsFidelity(input, output);
    expect(report.duplicateInputIds).toBe(1);
    expect(report.droppedElementIds).toEqual([]);
    expect(report.droppedKeysByType).toEqual({});
    expect(report.changedKeysByType).toEqual({ text: { id: 1 } });
  });
});
