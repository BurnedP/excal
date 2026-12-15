// Workaround for an Oxreact 0.6.1 Canvas 2D bug that shows at a display
// scale above 1 (docs/zenbook-intel.md; upstream draft in
// docs/upstream/oxreact-scaled-clear-atlas.md).
//
// Oxreact replays each canvas frame as a Vello scene. A clearRect that
// covers the whole bitmap resets that scene, but only when the transform is
// the identity. Under any other transform (Excalidraw clears with
// scale(devicePixelRatio) set), Oxreact keeps the previous bitmap, registers
// it as a new image in Vello's shared image atlas and erases it with a
// DestOut layer. The same happens for any draw that is not preceded by such
// a clear, so an opaque whole-canvas background fill (the static canvas)
// also pulls the previous bitmap in.
//
// At scale 2 each of Excalidraw's window-sized canvases then puts a
// window-sized image into the atlas on every frame. The atlas (at most
// 8192x8192) runs out of room, Vello skips the images that do not fit, and
// the element bitmaps that the static canvas blits draw nothing: shapes
// lose their outlines or vanish. Every frame also copies those bitmaps into
// the atlas, which costs a lot on integrated GPUs.
//
// The fix keeps the pixels identical. A clearRect that covers the whole
// bitmap runs as a clearRect of the whole bitmap in the identity transform,
// which Oxreact turns into a scene reset. Clips stay in force and the
// rectangle covers the bitmap either way, so the result is the same in
// every case. On Excalidraw's static canvas, an opaque fillRect that covers
// the whole bitmap (its background) is preceded by the same clear. That is
// only exact without an anti-aliased clip; Excalidraw paints the background
// right after resetting the transform, with no clip, and the wrapper cannot
// see Oxreact's clip stack, so the fill rule stays limited to that canvas.

/**
 * Whether the page needs this workaround. Builds on our Oxreact fork
 * (hosts/oxreact/forked-runtime.mjs sets VITE_EXCAL_OXREACT_FORK) do not:
 * the fork resets the canvas scene for a full-bitmap clearRect under any
 * axis-aligned transform and for an opaque fill that covers the bitmap.
 * Builds on the stock 0.6.1 runtime still do.
 */
export function needsScaledClearWorkaround(env: { readonly VITE_EXCAL_OXREACT_FORK?: string }): boolean {
  return !env.VITE_EXCAL_OXREACT_FORK;
}

export interface Transform2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

/**
 * True when the rectangle, mapped through an axis-aligned `transform`,
 * covers the whole `width` x `height` bitmap. Rotated or skewed transforms
 * and non-finite values answer false (the call then runs unchanged).
 */
export function coversBitmap(
  transform: Transform2D,
  rect: readonly [number, number, number, number],
  width: number,
  height: number,
): boolean {
  const { a, b, c, d, e, f } = transform;
  if (b !== 0 || c !== 0) return false;
  const [x, y, w, h] = rect;
  const xs = [a * x + e, a * (x + w) + e];
  const ys = [d * y + f, d * (y + h) + f];
  if (![...xs, ...ys, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return false;
  return Math.min(...xs) <= 0 && Math.min(...ys) <= 0 && Math.max(...xs) >= width && Math.max(...ys) >= height;
}

/** Oxreact serializes an opaque colour as "#rrggbb" and anything else differently. */
export function isOpaqueColor(style: unknown): boolean {
  return typeof style === "string" && /^#[0-9a-f]{6}$/i.test(style);
}

/** The parts of a 2D context the workaround reads and calls. */
export interface ClearingContext {
  readonly canvas?: {
    readonly width: number;
    readonly height: number;
    readonly classList?: { contains(token: string): boolean };
  } | null;
  readonly fillStyle?: unknown;
  readonly globalAlpha?: number;
  readonly globalCompositeOperation?: string;
  readonly filter?: string;
  getTransform(): Transform2D;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  save(): void;
  restore(): void;
}

export type RectMethod = (this: ClearingContext, x: number, y: number, w: number, h: number) => unknown;
export type ClearTarget = Record<"clearRect" | "fillRect", RectMethod>;

function bitmapCovered(context: ClearingContext, rect: [number, number, number, number]): boolean {
  const canvas = context.canvas;
  return Boolean(canvas) && coversBitmap(context.getTransform(), rect, canvas!.width, canvas!.height);
}

/** Excalidraw's static canvas carries both of these classes. */
export function isExcalidrawStaticCanvas(context: ClearingContext): boolean {
  const classes = context.canvas?.classList;
  return Boolean(classes?.contains("excalidraw__canvas") && classes.contains("static"));
}

/** An opaque fill that replaces every pixel, so a clear before it changes nothing. */
function replacesEveryPixel(context: ClearingContext): boolean {
  const compose = context.globalCompositeOperation ?? "source-over";
  const filter = context.filter ?? "none";
  return isOpaqueColor(context.fillStyle) && (context.globalAlpha ?? 1) === 1 && compose === "source-over" && filter === "none";
}

function clearInIdentity(clearRect: RectMethod, context: ClearingContext): unknown {
  const { width, height } = context.canvas!;
  context.save();
  try {
    context.setTransform(1, 0, 0, 1, 0, 0);
    return clearRect.call(context, 0, 0, width, height);
  } finally {
    context.restore();
  }
}

/**
 * Wrap `clearRect` and `fillRect` of a 2D context prototype. Returns a
 * function that puts the originals back.
 */
export function installScaledClearWorkaround(prototype: ClearTarget): () => void {
  const originals = { clearRect: prototype.clearRect, fillRect: prototype.fillRect };
  prototype.clearRect = function (this: ClearingContext, x, y, w, h) {
    if (!bitmapCovered(this, [x, y, w, h])) return originals.clearRect.call(this, x, y, w, h);
    return clearInIdentity(originals.clearRect, this);
  };
  prototype.fillRect = function (this: ClearingContext, x, y, w, h) {
    if (isExcalidrawStaticCanvas(this) && replacesEveryPixel(this) && bitmapCovered(this, [x, y, w, h])) {
      clearInIdentity(originals.clearRect, this);
    }
    return originals.fillRect.call(this, x, y, w, h);
  };
  return () => {
    prototype.clearRect = originals.clearRect;
    prototype.fillRect = originals.fillRect;
  };
}
