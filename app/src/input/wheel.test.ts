// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installWheelNormalizer,
  toPixelDeltas,
  WHEEL_LINE_PX,
} from "./wheel";

describe("toPixelDeltas", () => {
  const pagePx = { x: 1280, y: 720 };

  it("exports WHEEL_LINE_PX as 100", () => {
    expect(WHEEL_LINE_PX).toBe(100);
  });

  it("leaves mode 0 (pixel) deltas unchanged", () => {
    const input = { deltaX: 12.5, deltaY: -48, deltaZ: 0, deltaMode: 0 };
    const result = toPixelDeltas(input, WHEEL_LINE_PX, pagePx);
    expect(result).toEqual({ deltaX: 12.5, deltaY: -48, deltaZ: 0 });
    expect(result).not.toBe(input);
  });

  it("multiplies mode 1 (line) deltas by linePx", () => {
    expect(
      toPixelDeltas(
        { deltaX: 2, deltaY: -1, deltaZ: 0.5, deltaMode: 1 },
        WHEEL_LINE_PX,
        pagePx,
      ),
    ).toEqual({ deltaX: 200, deltaY: -100, deltaZ: 50 });
  });

  it("multiplies mode 2 (page) deltas by pagePx", () => {
    expect(
      toPixelDeltas(
        { deltaX: -1, deltaY: 2, deltaZ: -0.5, deltaMode: 2 },
        WHEEL_LINE_PX,
        pagePx,
      ),
    ).toEqual({ deltaX: -1280, deltaY: 1440, deltaZ: -360 });
  });

  it("handles zero deltas across all modes", () => {
    for (const deltaMode of [0, 1, 2]) {
      expect(
        toPixelDeltas(
          { deltaX: 0, deltaY: 0, deltaZ: 0, deltaMode },
          WHEEL_LINE_PX,
          pagePx,
        ),
      ).toEqual({ deltaX: 0, deltaY: 0, deltaZ: 0 });
    }
  });

  it("leaves unknown deltaMode unchanged", () => {
    expect(
      toPixelDeltas(
        { deltaX: 3, deltaY: -4, deltaZ: 5, deltaMode: 99 },
        WHEEL_LINE_PX,
        pagePx,
      ),
    ).toEqual({ deltaX: 3, deltaY: -4, deltaZ: 5 });
  });
});

describe("installWheelNormalizer", () => {
  let uninstall: (() => void) | null = null;

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("normalizes mode-1 events before a child capture listener runs", () => {
    uninstall = installWheelNormalizer(window);

    const container = document.createElement("div");
    document.body.appendChild(container);

    const seen: Array<{
      deltaX: number;
      deltaY: number;
      deltaZ: number;
      deltaMode: number;
    }> = [];
    container.addEventListener(
      "wheel",
      (event) => {
        seen.push({
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaZ: event.deltaZ,
          deltaMode: event.deltaMode,
        });
      },
      { capture: true },
    );

    const event = new WheelEvent("wheel", {
      deltaX: 0.5,
      deltaY: -1,
      deltaZ: 2,
      deltaMode: WheelEvent.DOM_DELTA_LINE,
      bubbles: true,
      cancelable: true,
    });
    container.dispatchEvent(event);

    expect(seen).toEqual([
      {
        deltaX: 0.5 * WHEEL_LINE_PX,
        deltaY: -1 * WHEEL_LINE_PX,
        deltaZ: 2 * WHEEL_LINE_PX,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      },
    ]);
  });

  it("normalizes mode-2 events using window viewport dimensions", () => {
    Object.defineProperty(window, "innerWidth", {
      value: 1440,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 900,
      configurable: true,
    });

    uninstall = installWheelNormalizer(window);

    const container = document.createElement("div");
    document.body.appendChild(container);

    let seen: WheelEvent | null = null;
    container.addEventListener(
      "wheel",
      (event) => {
        seen = event;
      },
      { capture: true },
    );

    container.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 1,
        deltaY: -1,
        deltaZ: 0,
        deltaMode: WheelEvent.DOM_DELTA_PAGE,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(seen).not.toBeNull();
    expect(seen!.deltaX).toBe(1440);
    expect(seen!.deltaY).toBe(-900);
    expect(seen!.deltaZ).toBe(0);
    expect(seen!.deltaMode).toBe(0);
  });

  it("leaves mode-0 events untouched", () => {
    uninstall = installWheelNormalizer(window);

    const container = document.createElement("div");
    document.body.appendChild(container);

    let received: WheelEvent | null = null;
    container.addEventListener(
      "wheel",
      (event) => {
        received = event;
      },
      { capture: true },
    );

    const defineSpy = vi.spyOn(Object, "defineProperty");
    const event = new WheelEvent("wheel", {
      deltaX: 14,
      deltaY: -27,
      deltaZ: 0,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      bubbles: true,
      cancelable: true,
    });
    defineSpy.mockClear();
    container.dispatchEvent(event);

    expect(defineSpy).not.toHaveBeenCalled();
    expect(received).toBe(event);
    expect(received!.deltaX).toBe(14);
    expect(received!.deltaY).toBe(-27);
    expect(received!.deltaZ).toBe(0);
    expect(received!.deltaMode).toBe(0);
  });

  it("preserves modifier flags and pointer coordinates on Ctrl+wheel", () => {
    uninstall = installWheelNormalizer(window);

    const container = document.createElement("div");
    document.body.appendChild(container);

    let received: WheelEvent | null = null;
    container.addEventListener(
      "wheel",
      (event) => {
        received = event;
      },
      { capture: true },
    );

    const event = new WheelEvent("wheel", {
      deltaY: -1,
      deltaMode: WheelEvent.DOM_DELTA_LINE,
      bubbles: true,
      cancelable: true,
    });
    // happy-dom's WheelEvent extends UIEvent rather than MouseEvent, so attach
    // the MouseEvent fields explicitly to mirror Oxreact/browser WheelEvent.
    Object.defineProperties(event, {
      ctrlKey: { value: true, configurable: true },
      shiftKey: { value: true, configurable: true },
      altKey: { value: false, configurable: true },
      metaKey: { value: true, configurable: true },
      clientX: { value: 320, configurable: true },
      clientY: { value: 240, configurable: true },
    });
    container.dispatchEvent(event);

    expect(received).toBe(event);
    expect(received!.deltaY).toBe(-WHEEL_LINE_PX);
    expect(received!.deltaMode).toBe(0);
    expect(received!.ctrlKey).toBe(true);
    expect(received!.shiftKey).toBe(true);
    expect(received!.altKey).toBe(false);
    expect(received!.metaKey).toBe(true);
    expect(received!.clientX).toBe(320);
    expect(received!.clientY).toBe(240);
  });

  it("is idempotent on repeated install and uninstalls cleanly", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const first = installWheelNormalizer(window);
    const second = installWheelNormalizer(window);
    uninstall = first;

    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(addSpy).toHaveBeenCalledWith("wheel", expect.any(Function), {
      capture: true,
      passive: false,
    });
    expect(second).toBe(first);

    first();
    // Calling uninstall a second time is safe.
    first();
    uninstall = null;

    const container = document.createElement("div");
    document.body.appendChild(container);

    let received: WheelEvent | null = null;
    container.addEventListener(
      "wheel",
      (event) => {
        received = event;
      },
      { capture: true },
    );

    container.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: 1,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(received).not.toBeNull();
    expect(received!.deltaY).toBe(1);
    expect(received!.deltaMode).toBe(WheelEvent.DOM_DELTA_LINE);

    // Can be installed again after uninstall.
    uninstall = installWheelNormalizer(window);
    container.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: 1,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(received!.deltaY).toBe(WHEEL_LINE_PX);
    expect(received!.deltaMode).toBe(0);
  });
});
