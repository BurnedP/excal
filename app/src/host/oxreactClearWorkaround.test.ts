import { describe, expect, it } from "vitest";
import {
  type ClearingContext,
  type ClearTarget,
  coversBitmap,
  installScaledClearWorkaround,
  needsScaledClearWorkaround,
  isExcalidrawStaticCanvas,
  isOpaqueColor,
  type RectMethod,
  type Transform2D,
} from "./oxreactClearWorkaround";

const IDENTITY: Transform2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const scale = (s: number): Transform2D => ({ a: s, b: 0, c: 0, d: s, e: 0, f: 0 });

describe("coversBitmap", () => {
  it("accepts Excalidraw's whole-canvas clear under scale(devicePixelRatio)", () => {
    expect(coversBitmap(scale(2), [0, 0, 1440, 865], 2880, 1730)).toBe(true);
    expect(coversBitmap(scale(1.25), [0, 0, 1152, 692], 1440, 865)).toBe(true);
    expect(coversBitmap(IDENTITY, [0, 0, 1440, 865], 1440, 865)).toBe(true);
  });

  it("rejects a rectangle that leaves part of the bitmap out", () => {
    expect(coversBitmap(scale(2), [0, 0, 1440, 864], 2880, 1730)).toBe(false);
    expect(coversBitmap(scale(2), [1, 0, 1440, 865], 2880, 1730)).toBe(false);
    expect(coversBitmap(IDENTITY, [10, 10, 100, 100], 1440, 865)).toBe(false);
    // Half a device pixel short.
    expect(coversBitmap(scale(2), [0, 0, 1440, 864.75], 2880, 1730)).toBe(false);
  });

  it("covers the truncated bitmap of a fractional scale", () => {
    // Excalidraw sets canvas.width = 865 * 1.25 = 1081.25; the bitmap is 1081 px.
    expect(coversBitmap(scale(1.25), [0, 0, 865, 600], 1081, 750)).toBe(true);
  });

  it("accepts negative sizes, translations and oversized rectangles", () => {
    expect(coversBitmap(scale(2), [1440, 865, -1440, -865], 2880, 1730)).toBe(true);
    expect(coversBitmap({ ...scale(2), e: -20, f: -20 }, [0, 0, 1460, 900], 2880, 1730)).toBe(true);
    expect(coversBitmap(IDENTITY, [-5, -5, 5000, 5000], 1440, 865)).toBe(true);
  });

  it("leaves rotated transforms and bad numbers alone", () => {
    const r = Math.SQRT1_2;
    expect(coversBitmap({ a: r, b: r, c: -r, d: r, e: 0, f: 0 }, [-1e5, -1e5, 2e5, 2e5], 100, 100)).toBe(false);
    expect(coversBitmap(scale(2), [0, 0, Number.NaN, 865], 2880, 1730)).toBe(false);
    expect(coversBitmap(scale(2), [0, 0, 1440, 865], 0, 1730)).toBe(false);
    expect(coversBitmap({ ...scale(2), e: Infinity }, [0, 0, 1440, 865], 2880, 1730)).toBe(false);
  });
});

describe("isOpaqueColor", () => {
  it("knows Oxreact's serialization of opaque and translucent colours", () => {
    expect(isOpaqueColor("#121212")).toBe(true);
    expect(isOpaqueColor("#FFFFFF")).toBe(true);
    expect(isOpaqueColor("rgba(18, 18, 18, 0.5)")).toBe(false);
    expect(isOpaqueColor("#fff")).toBe(false);
    expect(isOpaqueColor({})).toBe(false);
  });
});

type Call = { op: string; args: number[]; transform: Transform2D };

/** A context that records calls with the transform in force at the time. */
const STATIC_CANVAS = {
  width: 2880,
  height: 1730,
  classList: { contains: (token: string) => ["excalidraw__canvas", "static"].includes(token) },
};

function fakeContext(transform: Transform2D, overrides: Partial<ClearingContext> = {}) {
  const calls: Call[] = [];
  const stack: Transform2D[] = [];
  let current = transform;
  const context = {
    canvas: STATIC_CANVAS,
    fillStyle: "#121212",
    globalAlpha: 1,
    filter: "none",
    ...overrides,
    calls,
    getTransform: () => current,
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      current = { a, b, c, d, e, f };
    },
    save: () => {
      stack.push(current);
    },
    restore: () => {
      current = stack.pop() ?? current;
    },
  };
  return context as ClearingContext & { calls: Call[] };
}

function fakePrototype(): ClearTarget {
  const record = (op: string): RectMethod =>
    function (this: ClearingContext, ...args: number[]) {
      (this as ClearingContext & { calls: Call[] }).calls.push({ op, args, transform: this.getTransform() });
      return op;
    };
  return { clearRect: record("clear"), fillRect: record("fill") };
}

describe("needsScaledClearWorkaround", () => {
  it("is needed on the stock runtime and not on our fork", () => {
    expect(needsScaledClearWorkaround({})).toBe(true);
    expect(needsScaledClearWorkaround({ VITE_EXCAL_OXREACT_FORK: "" })).toBe(true);
    expect(needsScaledClearWorkaround({ VITE_EXCAL_OXREACT_FORK: "06912745da060836ac4d06209daf1a8efed3d4fc" })).toBe(false);
  });
});

describe("installScaledClearWorkaround", () => {
  it("turns a scaled whole-canvas clear into an identity clear of the bitmap", () => {
    const proto = fakePrototype();
    const uninstall = installScaledClearWorkaround(proto);
    const context = fakeContext(scale(2));
    expect(proto.clearRect.call(context, 0, 0, 1440, 865)).toBe("clear");
    expect(context.calls).toEqual([{ op: "clear", args: [0, 0, 2880, 1730], transform: IDENTITY }]);
    expect(context.getTransform()).toEqual(scale(2));
    uninstall();
  });

  it("passes partial clears through unchanged", () => {
    const proto = fakePrototype();
    const uninstall = installScaledClearWorkaround(proto);
    const context = fakeContext(scale(2));
    proto.clearRect.call(context, 10, 10, 100, 100);
    expect(context.calls).toEqual([{ op: "clear", args: [10, 10, 100, 100], transform: scale(2) }]);
    uninstall();
  });

  it("clears in identity before an opaque whole-canvas fill, then fills as asked", () => {
    const proto = fakePrototype();
    const uninstall = installScaledClearWorkaround(proto);
    const context = fakeContext(scale(2));
    expect(proto.fillRect.call(context, 0, 0, 1440, 865)).toBe("fill");
    expect(context.calls).toEqual([
      { op: "clear", args: [0, 0, 2880, 1730], transform: IDENTITY },
      { op: "fill", args: [0, 0, 1440, 865], transform: scale(2) },
    ]);
    uninstall();
  });

  it("adds the clear before a fill only on Excalidraw's static canvas", () => {
    const proto = fakePrototype();
    const uninstall = installScaledClearWorkaround(proto);
    const other = fakeContext(scale(2), { canvas: { width: 2880, height: 1730 } });
    proto.fillRect.call(other, 0, 0, 1440, 865);
    expect(other.calls.map((c) => c.op)).toEqual(["fill"]);
    expect(isExcalidrawStaticCanvas(fakeContext(scale(2)))).toBe(true);
    expect(isExcalidrawStaticCanvas(other)).toBe(false);
    uninstall();
  });

  it("never clears before a fill that lets old pixels through", () => {
    const proto = fakePrototype();
    const uninstall = installScaledClearWorkaround(proto);
    const cases: Partial<ClearingContext>[] = [
      { fillStyle: "rgba(18, 18, 18, 0.5)" },
      { globalAlpha: 0.5 },
      { globalCompositeOperation: "multiply" },
      { filter: "invert(1)" },
    ];
    for (const overrides of cases) {
      const context = fakeContext(scale(2), overrides);
      proto.fillRect.call(context, 0, 0, 1440, 865);
      expect(context.calls.map((c) => c.op)).toEqual(["fill"]);
    }
    const partial = fakeContext(scale(2));
    proto.fillRect.call(partial, 0, 0, 100, 100);
    expect(partial.calls.map((c) => c.op)).toEqual(["fill"]);
    uninstall();
  });

  it("restores the transform when the clear throws", () => {
    const proto: ClearTarget = {
      clearRect: () => {
        throw new Error("boom");
      },
      fillRect: () => "fill",
    };
    const uninstall = installScaledClearWorkaround(proto);
    const context = fakeContext(scale(2));
    expect(() => proto.clearRect.call(context, 0, 0, 1440, 865)).toThrow("boom");
    expect(context.getTransform()).toEqual(scale(2));
    uninstall();
  });

  it("passes calls through unchanged on a context without a canvas", () => {
    const proto = fakePrototype();
    const uninstall = installScaledClearWorkaround(proto);
    const detached = fakeContext(scale(2), { canvas: null });
    proto.clearRect.call(detached, 0, 0, 1440, 865);
    proto.fillRect.call(detached, 0, 0, 1440, 865);
    expect(detached.calls).toEqual([
      { op: "clear", args: [0, 0, 1440, 865], transform: scale(2) },
      { op: "fill", args: [0, 0, 1440, 865], transform: scale(2) },
    ]);
    uninstall();
  });

  it("puts the original methods back on uninstall", () => {
    const proto = fakePrototype();
    const { clearRect, fillRect } = proto;
    const uninstall = installScaledClearWorkaround(proto);
    expect(proto.clearRect).not.toBe(clearRect);
    uninstall();
    expect(proto.clearRect).toBe(clearRect);
    expect(proto.fillRect).toBe(fillRect);
    const context = fakeContext(scale(2));
    proto.clearRect.call(context, 0, 0, 1440, 865);
    expect(context.calls).toEqual([{ op: "clear", args: [0, 0, 1440, 865], transform: scale(2) }]);
  });
});
