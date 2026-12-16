// Workaround for Oxreact 0.6.1's getComputedStyle cost (docs/perf-pan-zoom.md,
// "JS split from CPU profiles"; upstream draft in
// docs/upstream/oxreact-computed-style-forced-layout.md).
//
// Excalidraw reads its selection colour on every interactive render:
// getComputedStyle(container).getPropertyValue("--color-selection"). React has
// just written styles, so Oxreact runs a full forced layout for that one read:
// 3.7 ms per redraw at 100 % zoom. Chromium answers it in microseconds.
//
// The value is a custom property from Excalidraw's stylesheet, and it only
// changes with the theme, which Excalidraw switches by toggling classes on its
// `.excalidraw` container. So, on Oxreact only, getComputedStyle for that
// container and for the interactive canvas answers `--color-selection` from a
// cache keyed by the container's class list. Everything else (other
// properties, other elements, pseudo-elements) goes to the real
// getComputedStyle, which then runs only when something else is read.
//
// Limit: a stylesheet that redefines --color-selection while the class list
// stays the same is not seen until the classes change. excal ships no such
// stylesheet.

export const SELECTION_COLOR_PROPERTY = "--color-selection";

/** The DOM surface the cache reads from an element. */
export interface StyledElement {
  readonly className?: unknown;
  readonly tagName?: string;
  readonly classList?: { contains(token: string): boolean };
  readonly parentElement?: StyledElement | null;
}

export interface StyleLike {
  getPropertyValue(name: string): string;
}

export type GetComputedStyle = (element: StyledElement, pseudoElement?: string | null) => StyleLike;

export interface StyleHost {
  getComputedStyle: GetComputedStyle;
}

/** Excalidraw's container (`.excalidraw`) or its interactive canvas. */
export function isSelectionColorSource(element: StyledElement | null | undefined): element is StyledElement {
  const classes = element?.classList;
  if (!classes) return false;
  if (classes.contains("excalidraw")) return true;
  return (
    element.tagName?.toUpperCase() === "CANVAS" &&
    classes.contains("excalidraw__canvas") &&
    classes.contains("interactive")
  );
}

/**
 * What the selection colour depends on: the class list of the `.excalidraw`
 * container the element sits in (the theme is one of those classes). Null
 * when the element is not inside one.
 */
export function themeKey(element: StyledElement): string | null {
  // A parent walk with classList, not closest(): Oxreact's closest()
  // flushes styles (0.28 ms with styles just written), classList does not.
  let at: StyledElement | null | undefined = element;
  while (at && !at.classList?.contains("excalidraw")) at = at.parentElement;
  return typeof at?.className === "string" ? at.className : null;
}

/**
 * Wrap `host.getComputedStyle` (a window). Returns a function that puts the
 * original back.
 */
export function installSelectionColorCache(host: StyleHost): () => void {
  const original = host.getComputedStyle;
  const cache = new WeakMap<object, { key: string; value: string }>();

  const selectionColor = (element: StyledElement): string => {
    const key = themeKey(element);
    if (key === null) return original.call(host, element).getPropertyValue(SELECTION_COLOR_PROPERTY);
    const hit = cache.get(element);
    if (hit && hit.key === key) return hit.value;
    const value = original.call(host, element).getPropertyValue(SELECTION_COLOR_PROPERTY);
    cache.set(element, { key, value });
    return value;
  };

  host.getComputedStyle = function (element: StyledElement, pseudoElement?: string | null): StyleLike {
    if (pseudoElement || !isSelectionColorSource(element)) {
      return original.call(host, element, pseudoElement);
    }
    let real: StyleLike | undefined;
    const resolve = () => (real ??= original.call(host, element, pseudoElement));
    const getPropertyValue = (name: string): string =>
      name === SELECTION_COLOR_PROPERTY ? selectionColor(element) : resolve().getPropertyValue(name);
    return new Proxy({} as StyleLike, {
      get(_target, property) {
        if (property === "getPropertyValue") return getPropertyValue;
        const style = resolve();
        const value = Reflect.get(style, property, style);
        return typeof value === "function" ? value.bind(style) : value;
      },
      has: (_target, property) => property in resolve(),
    });
  } as GetComputedStyle;

  return () => {
    host.getComputedStyle = original;
  };
}
