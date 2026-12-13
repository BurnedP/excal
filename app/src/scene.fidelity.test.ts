// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compareElementsFidelity } from "./fidelity";
import { parseExcalidrawScene, serializeScene } from "./scene";

interface RawExcalidrawDoc {
  readonly type: string;
  readonly version: number;
  readonly elements: readonly Record<string, unknown>[];
  readonly appState: Record<string, unknown>;
  readonly files: Record<string, unknown>;
}

const FIXTURE_PATH = resolve(
  __dirname,
  "__fixtures__/new-format.excalidraw",
);

describe("scene round-trip fidelity (new-format fixture)", () => {
  it("preserves every input element and field without drops or mutations", () => {
    const rawText = readFileSync(FIXTURE_PATH, "utf8");
    const inputDoc = JSON.parse(rawText) as RawExcalidrawDoc;

    const parsed = parseExcalidrawScene(rawText, "light");
    const serialized = serializeScene(
      parsed.restored.elements,
      parsed.restored.appState,
      parsed.restored.files,
    );
    const outputDoc = JSON.parse(serialized) as RawExcalidrawDoc;

    const report = compareElementsFidelity(
      inputDoc.elements,
      outputDoc.elements,
    );

    if (report.totalAddedKeys > 0) {
      console.log(
        "[fidelity] Added keys on synthetic new-format fixture:",
        JSON.stringify(report.addedKeysByType),
      );
    }

    const failingDiffs = report.diffs.filter(
      (d) =>
        d.missingElement ||
        d.droppedKeys.length > 0 ||
        d.changedKeys.length > 0,
    );

    expect(
      {
        droppedElements: report.droppedElementIds,
        droppedDeletedElements: report.droppedDeletedElementIds,
        droppedKeysByType: report.droppedKeysByType,
        changedKeysByType: report.changedKeysByType,
        sampleDiffs: failingDiffs.slice(0, 5),
      },
      "Round-trip dropped or mutated element fields",
    ).toEqual({
      droppedElements: [],
      droppedDeletedElements: [],
      droppedKeysByType: {},
      changedKeysByType: {},
      sampleDiffs: [],
    });
  });

  it("retains new-format arrow bindings, elbow arrows, frames, and groups", () => {
    const rawText = readFileSync(FIXTURE_PATH, "utf8");
    const parsed = parseExcalidrawScene(rawText, "light");
    const serialized = serializeScene(
      parsed.restored.elements,
      parsed.restored.appState,
      parsed.restored.files,
    );
    const outputDoc = JSON.parse(serialized) as RawExcalidrawDoc;

    const elbowArrows = outputDoc.elements.filter(
      (el) => el.type === "arrow" && el.elbowed === true,
    );
    expect(elbowArrows.length).toBeGreaterThan(0);

    const boundArrows = outputDoc.elements.filter(
      (el) => el.type === "arrow" && el.startBinding !== null,
    );
    expect(boundArrows.length).toBeGreaterThan(0);
    for (const arrow of boundArrows) {
      const start = arrow.startBinding as Record<string, unknown>;
      const end = arrow.endBinding as Record<string, unknown>;
      expect(["orbit", "inside"]).toContain(start.mode);
      expect(Array.isArray(start.fixedPoint)).toBe(true);
      expect(["orbit", "inside"]).toContain(end.mode);
      expect(Array.isArray(end.fixedPoint)).toBe(true);
    }

    expect(outputDoc.elements.some((el) => el.type === "frame")).toBe(true);
    expect(
      outputDoc.elements.some(
        (el) => Array.isArray(el.groupIds) && el.groupIds.length > 0,
      ),
    ).toBe(true);
    expect(
      outputDoc.elements.some(
        (el) => el.type === "arrow" && Array.isArray(el.fixedSegments),
      ),
    ).toBe(true);
  });
});
