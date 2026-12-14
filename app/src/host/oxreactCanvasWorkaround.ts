// Workaround for an Oxreact 0.6.1 Canvas 2D bug (docs/perf-pan-zoom.md,
// "Selection breaks rendering"; upstream draft in
// docs/upstream/oxreact-hairline-blank-canvas.md).
//
// Oxreact rasterizes a solid stroke that is at most 1 device pixel wide on
// the CPU into an image ("hairline" path) and hands it to Vello. With
// something selected, Excalidraw strokes one such 1 px outline per selected
// element on its interactive canvas on every frame. After a pan with a
// selection, the element bitmaps that the static canvas blits stop reaching
// the screen: the static canvas reads back as plain background although
// Excalidraw issues every drawImage, and it stays that way until the element
// caches are rebuilt. Strokes a hair wider than 1 device pixel take Vello's
// normal stroke path, and the bug does not occur.
//
// So, on Oxreact only, strokes on Excalidraw's interactive canvas (selection
// outlines, transform handles, snapping guides: UI, not drawing content) are
// widened to just over 1 device pixel for the duration of the call. Drawing
// content on the static and element canvases is untouched.

/** Device width a widened stroke gets; Oxreact's hairline path takes <= 1. */
export const HAIRLINE_ESCAPE_DEVICE_WIDTH = 1.001;

export interface Matrix2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
}

/**
 * The line width to stroke with so the stroke is wider than 1 device pixel
 * along at least one axis. Returns `lineWidth` itself when it already is, or
 * when the width or the transform cannot be reasoned about.
 */
export function hairlineEscapeWidth(lineWidth: number, transform: Matrix2D): number {
  const largestScale = Math.max(Math.hypot(transform.a, transform.b), Math.hypot(transform.c, transform.d));
  if (!Number.isFinite(lineWidth) || lineWidth <= 0 || !Number.isFinite(largestScale) || largestScale <= 0) {
    return lineWidth;
  }
  return lineWidth * largestScale > 1 ? lineWidth : HAIRLINE_ESCAPE_DEVICE_WIDTH / largestScale;
}

/** The parts of a 2D context the workaround reads and writes. */
export interface StrokingContext {
  lineWidth: number;
  readonly canvas?: { readonly classList?: { contains(token: string): boolean } } | null;
  getTransform(): Matrix2D;
}

export type StrokeMethod = (this: StrokingContext, ...args: unknown[]) => unknown;
export type StrokeTarget = Record<"stroke" | "strokeRect", StrokeMethod>;

/** Excalidraw's interactive canvas carries both of these classes. */
export function isExcalidrawInteractiveCanvas(context: StrokingContext): boolean {
  const classes = context.canvas?.classList;
  return Boolean(classes?.contains("excalidraw__canvas") && classes.contains("interactive"));
}

function wrapStroke(original: StrokeMethod, isTarget: (context: StrokingContext) => boolean): StrokeMethod {
  return function (this: StrokingContext, ...args: unknown[]) {
    if (!isTarget(this)) return original.apply(this, args);
    const lineWidth = this.lineWidth;
    const escaped = hairlineEscapeWidth(lineWidth, this.getTransform());
    if (escaped === lineWidth) return original.apply(this, args);
    this.lineWidth = escaped;
    try {
      return original.apply(this, args);
    } finally {
      this.lineWidth = lineWidth;
    }
  };
}

/**
 * Wrap `stroke` and `strokeRect` of a 2D context prototype. Returns a
 * function that puts the originals back. The context-to-target answer is
 * cached per context, since a canvas keeps its classes.
 */
export function installHairlineWorkaround(
  prototype: StrokeTarget,
  isTarget: (context: StrokingContext) => boolean = isExcalidrawInteractiveCanvas,
): () => void {
  const known = new WeakMap<object, boolean>();
  const cachedIsTarget = (context: StrokingContext): boolean => {
    let answer = known.get(context);
    if (answer === undefined) {
      answer = isTarget(context);
      known.set(context, answer);
    }
    return answer;
  };
  const originals = { stroke: prototype.stroke, strokeRect: prototype.strokeRect };
  prototype.stroke = wrapStroke(originals.stroke, cachedIsTarget);
  prototype.strokeRect = wrapStroke(originals.strokeRect, cachedIsTarget);
  return () => {
    prototype.stroke = originals.stroke;
    prototype.strokeRect = originals.strokeRect;
  };
}
