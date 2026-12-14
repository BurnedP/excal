// Page-side wheel bursts, for drivers whose native wheel input is unusable:
// WebKitWebDriver's wheel actions drop or merge most events and ignore Ctrl
// in WebKitGTK 2.54 (10 sequential scroll actions gave 1 DOM wheel event).
// The page dispatches one WheelEvent (deltaMode 0, pixels) per 16.7 ms slot
// on the element under the pointer, on an absolute schedule: if the main
// thread is busy, the late events go out together when it frees up, the
// way queued input would. Synthetic events skip the engine's input pipeline
// (no compositor-side coalescing or rAF alignment), so compare runtimes with
// the same input method. Returns JSON strings (WebDriver and dom.eval).
export const SYNTHETIC_WHEEL = String.raw`(() => {
  if (window.__pzWheel) return JSON.stringify({ installed: false });
  const SLOT = 1000 / 60;
  let state = { done: true, sent: 0 };
  window.__pzWheel = {
    start(deltas, ctrl, x, y) {
      const t0 = performance.now();
      state = { done: false, sent: 0 };
      const run = state;
      const tick = () => {
        const due = Math.min(deltas.length, Math.floor((performance.now() - t0) / SLOT) + 1);
        while (run.sent < due) {
          const target = document.elementFromPoint(x, y) || document.body;
          target.dispatchEvent(new WheelEvent("wheel", { deltaX: 0, deltaY: deltas[run.sent], deltaMode: 0,
            clientX: x, clientY: y, ctrlKey: ctrl, bubbles: true, cancelable: true, composed: true }));
          run.sent += 1;
        }
        if (run.sent < deltas.length) setTimeout(tick, Math.max(0, t0 + run.sent * SLOT - performance.now()));
        else run.done = true;
      };
      tick();
      return JSON.stringify(true);
    },
    status() { return JSON.stringify(state); },
  };
  return JSON.stringify({ installed: true });
})()`;

/** Run one burst through the page and wait until every event went out. */
export async function syntheticBurst(driver, deltas, ctrl, pointer, sleep) {
  await driver.eval(SYNTHETIC_WHEEL);
  await driver.eval(`__pzWheel.start(${JSON.stringify(deltas)}, ${ctrl}, ${pointer.x}, ${pointer.y})`);
  const end = Date.now() + 60_000;
  while (!(await driver.eval("__pzWheel.status()")).done) {
    if (Date.now() > end) throw new Error("synthetic wheel burst did not finish");
    await sleep(50);
  }
}
