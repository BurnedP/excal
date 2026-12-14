// Page-side input-to-frame latency, for engines without a frame timeline
// (WebKitGTK in MiniBrowser and in the Tauri host).
//
// For each pointer and key event it records t0 = event.timeStamp (when the
// engine created the event) and two ends, both measured at the end of a
// rendering update: a setTimeout(0) queued from a requestAnimationFrame
// callback runs after that update's rAF callbacks, style, layout and paint.
//  - next: the first update that ends after the event was handled;
//  - draw: the first update that ends after a canvas draw call that came
//    after the event (Excalidraw draws in rAF callbacks, sometimes a frame
//    later than the event). Use it for pointer moves while drawing.
// Not included: the engine's compositor thread and the system compositor,
// which run after the update. So these are lower bounds of input to frame,
// comparable to Oxreact's "input received to frame submitted" minus its
// render thread time.
// Every call returns a JSON string (WebDriver and test-control eval).
export const LATENCY_PROBE = String.raw`(() => {
  if (window.__lat) return JSON.stringify({ installed: false });
  const now = () => performance.now();
  const L = { pending: [], done: [], lastDraw: -1 };
  const proto = CanvasRenderingContext2D.prototype;
  for (const name of ["drawImage", "stroke", "fill", "fillRect", "clearRect", "putImageData"]) {
    const orig = proto[name];
    proto[name] = function (...args) { L.lastDraw = now(); return orig.apply(this, args); };
  }
  const track = (e) => {
    const t0 = e.timeStamp > 0 && e.timeStamp <= now() ? e.timeStamp : now();
    L.pending.push({ kind: e.type, t0, handled: now(), next: null, draw: null });
  };
  for (const type of ["pointermove", "pointerdown", "pointerup", "keydown"]) addEventListener(type, track, { capture: true });
  const frameEnd = () => {
    const t = now();
    const keep = [];
    for (const p of L.pending) {
      if (p.next === null && p.handled < t) p.next = t - p.t0;
      if (p.draw === null && L.lastDraw > p.handled && L.lastDraw < t) p.draw = t - p.t0;
      (p.next !== null && (p.draw !== null || t - p.t0 > 1000) ? L.done : keep).push(p);
    }
    L.pending = keep;
  };
  // Event Timing API (discrete events only; pointermove is not reported):
  // duration = event creation to the next paint after its handlers, in 8 ms steps.
  const timed = [];
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) timed.push({ kind: e.name, duration: e.duration }); })
      .observe({ type: "event", durationThreshold: 16, buffered: false });
  } catch { /* not supported */ }
  const loop = () => { setTimeout(frameEnd, 0); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  window.__lat = {
    take() {
      const out = L.done.map((p) => ({ kind: p.kind, next: p.next, draw: p.draw }));
      L.done = [];
      const eventTiming = timed.splice(0);
      return JSON.stringify({ records: out, eventTiming });
    },
  };
  const eventTiming = typeof PerformanceObserver !== "undefined" &&
    (PerformanceObserver.supportedEntryTypes || []).includes("event");
  return JSON.stringify({ installed: true, eventTiming });
})()`;

/** p50/p95 per event kind, from __lat.take(). `spread` from panzoom-stats. */
export function latencySummary({ records, eventTiming }, spread) {
  const byKind = {};
  for (const r of records) (byKind[r.kind] ??= []).push(r);
  const probe = Object.fromEntries(Object.entries(byKind).map(([kind, list]) => [kind, {
    next: spread(list.map((r) => r.next).filter((v) => v !== null)),
    draw: spread(list.map((r) => r.draw).filter((v) => v !== null)),
  }]));
  const timedByKind = {};
  for (const e of eventTiming) (timedByKind[e.kind] ??= []).push(e.duration);
  return { probe, eventTiming: Object.fromEntries(Object.entries(timedByKind).map(([k, v]) => [k, spread(v)])) };
}
