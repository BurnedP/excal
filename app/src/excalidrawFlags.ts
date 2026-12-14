// Excalidraw reads `window.EXCALIDRAW_THROTTLE_RENDER` on every render. With
// it on, the static and new-element canvases redraw at most once per
// animation frame (throttleRAF) instead of once per state change.
//
// Measured on athens (docs/perf-pan-zoom.md): on Oxreact, a pan redraws the
// static canvas on every wheel event, faster than the runtime shows frames,
// and Oxreact then rasterizes canvas versions it never shows. Throttled,
// a 2 s pan shows 45 to 61 frames instead of 10 to 40, and the longest
// frame gap drops from 170 to 560 ms to 40 to 100 ms. Chromium shows the
// same 60 Hz either way (one fewer hitch on the 5,000-element file).

export interface ExcalidrawFlagTarget {
  EXCALIDRAW_THROTTLE_RENDER?: boolean;
}

export function enableRenderThrottling(target: ExcalidrawFlagTarget): void {
  target.EXCALIDRAW_THROTTLE_RENDER = true;
}

if (typeof window !== "undefined") {
  enableRenderThrottling(window as unknown as ExcalidrawFlagTarget);
}
