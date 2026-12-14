// Matches Chromium's 100 px per mouse-wheel notch; tune by feel if needed.
export const WHEEL_LINE_PX = 100;

const DOM_DELTA_PIXEL = 0;
const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

export interface WheelDeltaLike {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaZ: number;
  readonly deltaMode: number;
}

export interface PageSize {
  readonly x: number;
  readonly y: number;
}

export interface PixelDeltas {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaZ: number;
}

function scale(delta: number, factor: number): number {
  return delta === 0 ? 0 : delta * factor;
}

export function toPixelDeltas(
  event: WheelDeltaLike,
  linePx: number,
  pagePx: PageSize,
): PixelDeltas {
  if (event.deltaMode === DOM_DELTA_LINE) {
    return {
      deltaX: scale(event.deltaX, linePx),
      deltaY: scale(event.deltaY, linePx),
      deltaZ: scale(event.deltaZ, linePx),
    };
  }
  if (event.deltaMode === DOM_DELTA_PAGE) {
    return {
      deltaX: scale(event.deltaX, pagePx.x),
      deltaY: scale(event.deltaY, pagePx.y),
      deltaZ: scale(event.deltaZ, pagePx.y),
    };
  }
  return {
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaZ: event.deltaZ,
  };
}

const activeUninstallers = new WeakMap<Window, () => void>();

export function installWheelNormalizer(win: Window): () => void {
  const existing = activeUninstallers.get(win);
  if (existing) {
    return existing;
  }

  const listener = (event: WheelEvent): void => {
    if (event.deltaMode === DOM_DELTA_PIXEL) {
      return;
    }
    const { deltaX, deltaY, deltaZ } = toPixelDeltas(event, WHEEL_LINE_PX, {
      x: win.innerWidth,
      y: win.innerHeight,
    });
    Object.defineProperty(event, "deltaX", {
      value: deltaX,
      configurable: true,
    });
    Object.defineProperty(event, "deltaY", {
      value: deltaY,
      configurable: true,
    });
    Object.defineProperty(event, "deltaZ", {
      value: deltaZ,
      configurable: true,
    });
    Object.defineProperty(event, "deltaMode", {
      value: DOM_DELTA_PIXEL,
      configurable: true,
    });
  };

  win.addEventListener("wheel", listener, { capture: true, passive: false });

  const uninstall = (): void => {
    win.removeEventListener("wheel", listener, { capture: true });
    if (activeUninstallers.get(win) === uninstall) {
      activeUninstallers.delete(win);
    }
  };

  activeUninstallers.set(win, uninstall);
  return uninstall;
}
