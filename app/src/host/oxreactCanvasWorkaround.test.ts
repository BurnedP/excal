import { describe, expect, it } from "vitest";
import {
  HAIRLINE_ESCAPE_DEVICE_WIDTH,
  hairlineEscapeWidth,
  installHairlineWorkaround,
  isExcalidrawInteractiveCanvas,
  type Matrix2D,
  type StrokeMethod,
  type StrokeTarget,
  type StrokingContext,
} from "./oxreactCanvasWorkaround";

const scale = (s: number): Matrix2D => ({ a: s, b: 0, c: 0, d: s });

describe("hairlineEscapeWidth", () => {
  it("widens a 1 device pixel stroke to just over 1", () => {
    expect(hairlineEscapeWidth(1, scale(1))).toBeCloseTo(HAIRLINE_ESCAPE_DEVICE_WIDTH);
  });

  it("keeps strokes already wider than 1 device pixel", () => {
    expect(hairlineEscapeWidth(2, scale(1))).toBe(2);
    expect(hairlineEscapeWidth(1, scale(2))).toBe(1);
  });

  it("works in scene units under a zoom transform", () => {
    // Excalidraw strokes 1 / zoom under scale(zoom): 1 device pixel.
    expect(hairlineEscapeWidth(1 / 0.25, scale(0.25)) * 0.25).toBeCloseTo(HAIRLINE_ESCAPE_DEVICE_WIDTH);
    expect(hairlineEscapeWidth(0.5, scale(1))).toBeCloseTo(HAIRLINE_ESCAPE_DEVICE_WIDTH);
  });

  it("uses the larger axis of a non-uniform or rotated transform", () => {
    expect(hairlineEscapeWidth(0.6, { a: 2, b: 0, c: 0, d: 0.5 })).toBe(0.6);
    const r = Math.SQRT1_2;
    expect(hairlineEscapeWidth(1, { a: r, b: r, c: -r, d: r })).toBeCloseTo(HAIRLINE_ESCAPE_DEVICE_WIDTH);
  });

  it("leaves degenerate widths and transforms alone", () => {
    expect(hairlineEscapeWidth(0, scale(1))).toBe(0);
    expect(hairlineEscapeWidth(Number.NaN, scale(1))).toBeNaN();
    expect(hairlineEscapeWidth(1, scale(0))).toBe(1);
    expect(hairlineEscapeWidth(1, { a: Infinity, b: 0, c: 0, d: 1 })).toBe(1);
  });
});

function fakeContext(classes: string[], transform: Matrix2D = scale(1)) {
  const seen: number[] = [];
  const context: StrokingContext & { seen: number[] } = {
    lineWidth: 1,
    canvas: { classList: { contains: (token: string) => classes.includes(token) } },
    getTransform: () => transform,
    seen,
  };
  return context;
}

function fakePrototype(): StrokeTarget {
  const record: StrokeMethod = function (this: StrokingContext) {
    (this as StrokingContext & { seen: number[] }).seen.push(this.lineWidth);
    return "drawn";
  };
  return { stroke: record, strokeRect: record };
}

describe("installHairlineWorkaround", () => {
  it("widens strokes on the interactive canvas only during the call", () => {
    const proto = fakePrototype();
    const uninstall = installHairlineWorkaround(proto);
    const interactive = fakeContext(["excalidraw__canvas", "interactive"]);
    expect(proto.stroke.call(interactive)).toBe("drawn");
    proto.strokeRect.call(interactive, 0, 0, 10, 10);
    expect(interactive.seen).toEqual([HAIRLINE_ESCAPE_DEVICE_WIDTH, HAIRLINE_ESCAPE_DEVICE_WIDTH]);
    expect(interactive.lineWidth).toBe(1);
    uninstall();
  });

  it("leaves other canvases untouched", () => {
    const proto = fakePrototype();
    const uninstall = installHairlineWorkaround(proto);
    const staticCanvas = fakeContext(["excalidraw__canvas", "static"]);
    const element = fakeContext([]);
    proto.stroke.call(staticCanvas);
    proto.strokeRect.call(element);
    expect(staticCanvas.seen).toEqual([1]);
    expect(element.seen).toEqual([1]);
    uninstall();
  });

  it("restores the line width when the stroke throws", () => {
    const proto: StrokeTarget = {
      stroke: () => {
        throw new Error("boom");
      },
      strokeRect: () => undefined,
    };
    const uninstall = installHairlineWorkaround(proto);
    const interactive = fakeContext(["excalidraw__canvas", "interactive"]);
    expect(() => proto.stroke.call(interactive)).toThrow("boom");
    expect(interactive.lineWidth).toBe(1);
    uninstall();
  });

  it("puts the original methods back on uninstall", () => {
    const proto = fakePrototype();
    const { stroke, strokeRect } = proto;
    const uninstall = installHairlineWorkaround(proto);
    expect(proto.stroke).not.toBe(stroke);
    uninstall();
    expect(proto.stroke).toBe(stroke);
    expect(proto.strokeRect).toBe(strokeRect);
  });
});

describe("isExcalidrawInteractiveCanvas", () => {
  it("needs both classes and tolerates a missing canvas", () => {
    expect(isExcalidrawInteractiveCanvas(fakeContext(["excalidraw__canvas", "interactive"]))).toBe(true);
    expect(isExcalidrawInteractiveCanvas(fakeContext(["interactive"]))).toBe(false);
    expect(isExcalidrawInteractiveCanvas({ lineWidth: 1, canvas: null, getTransform: () => scale(1) })).toBe(false);
  });
});
