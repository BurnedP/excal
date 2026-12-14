// Page-side probe for the pan/zoom bench, the same source in Oxreact and in
// Chromium. Installed after the scene loads (dom.eval / page.evaluate).
//
// It records, while on:
//  - rafs:    performance.now() at each requestAnimationFrame callback of its
//             own rAF loop, so the gaps are the page's frame cadence;
//  - renders: one entry per Excalidraw static-scene render. A render starts
//             when _renderStaticScene calls canvas.getContext("2d") on the
//             static canvas (bootstrapCanvas does that first) and ends at the
//             last restore() on its context (withSavedContext closes every
//             element with one). `draws` counts drawImage calls on the static
//             context: one per element blitted from its cached canvas, plus
//             one per bound text. `task` is render start to the end of the
//             task that ran it (a microtask), so it also holds the rest of
//             React's commit;
//  - wheels:  performance.now() of each wheel event the page receives.
// Every call returns a JSON string, because test-control's dom.eval returns
// plain values only. Counts and timings only, never element contents.
export const PROBE_SOURCE = String.raw`(() => {
  if (window.__pz) return JSON.stringify({ installed: false });
  const api = window.__excalBench && window.__excalBench.api;
  const canvas = document.querySelector("canvas.excalidraw__canvas.static");
  if (!api || !canvas) throw new Error("bench shim API or static canvas missing");
  const now = () => performance.now();
  const P = { on: false, rafs: [], renders: [], wheels: [], cur: null, ctx: canvas.getContext("2d") };
  const close = () => { if (P.cur) { P.renders.push(P.cur); P.cur = null; } };
  const getContext = canvas.getContext;
  canvas.getContext = function (...args) {
    if (P.on && args[0] === "2d") {
      close();
      const render = { t0: now(), last: 0, draws: 0, task: 0 };
      P.cur = render;
      queueMicrotask(() => { render.task = now() - render.t0; });
    }
    return getContext.apply(this, args);
  };
  const proto = Object.getPrototypeOf(P.ctx);
  const drawImage = proto.drawImage;
  proto.drawImage = function (...args) {
    if (this === P.ctx && P.cur) P.cur.draws += 1;
    return drawImage.apply(this, args);
  };
  const restore = proto.restore;
  proto.restore = function () {
    const out = restore.call(this);
    if (this === P.ctx && P.cur) P.cur.last = now();
    return out;
  };
  addEventListener("wheel", () => { if (P.on) P.wheels.push(now()); }, { capture: true, passive: true });
  const loop = () => { if (!P.on) return; P.rafs.push(now()); requestAnimationFrame(loop); };

  const bounds = () => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const e of api.getSceneElements()) {
      const xs = [e.x, e.x + e.width], ys = [e.y, e.y + e.height];
      for (const p of e.points || []) { xs.push(e.x + p[0]); ys.push(e.y + p[1]); }
      x0 = Math.min(x0, ...xs); x1 = Math.max(x1, ...xs);
      y0 = Math.min(y0, ...ys); y1 = Math.max(y1, ...ys);
    }
    return { x0, y0, x1, y1 };
  };
  const state = () => {
    const s = api.getAppState();
    return { zoom: s.zoom.value, scrollX: s.scrollX, scrollY: s.scrollY, width: s.width, height: s.height };
  };
  // Elements whose axis-aligned box meets the viewport, the same test as
  // Excalidraw's isElementInViewport without its padding. A cross-check of draws.
  const visible = () => {
    const s = state();
    const vx0 = -s.scrollX, vy0 = -s.scrollY;
    const vx1 = vx0 + s.width / s.zoom, vy1 = vy0 + s.height / s.zoom;
    let n = 0;
    for (const e of api.getSceneElements()) {
      const xs = [e.x, e.x + e.width], ys = [e.y, e.y + e.height];
      for (const p of e.points || []) { xs.push(e.x + p[0]); ys.push(e.y + p[1]); }
      if (Math.max(...xs) >= vx0 && Math.min(...xs) <= vx1 && Math.max(...ys) >= vy0 && Math.min(...ys) <= vy1) n += 1;
    }
    return n;
  };

  const densest = (hw, hh) => {
    const centres = api.getSceneElements().map((e) => [e.x + e.width / 2, e.y + e.height / 2]);
    const step = Math.max(1, Math.floor(centres.length / 200));
    let best = centres[0], most = -1;
    for (let i = 0; i < centres.length; i += step) {
      const [cx, cy] = centres[i];
      let n = 0;
      for (const [x, y] of centres) if (Math.abs(x - cx) <= hw && Math.abs(y - cy) <= hh) n += 1;
      if (n > most) { most = n; best = centres[i]; }
    }
    return best;
  };

  window.__pz = {
    start() {
      P.rafs = []; P.renders = []; P.wheels = []; P.cur = null; P.on = true;
      requestAnimationFrame(loop);
      return JSON.stringify(true);
    },
    stop() {
      P.on = false;
      close();
      const renders = P.renders.map((r) => ({ t0: r.t0, ms: r.last ? r.last - r.t0 : 0, taskMs: r.task, draws: r.draws }));
      return JSON.stringify({ rafs: P.rafs, renders, wheels: P.wheels });
    },
    // zoom "fit": the largest zoom (at least Excalidraw's 0.1 minimum) that
    // shows the whole scene, centred on it. A number: that zoom, centred on
    // the densest viewport-sized window around one of 200 sampled element
    // centres (a typical working view, not the empty middle of the scene).
    view(zoom) {
      const b = bounds();
      const s = state();
      const fit = Math.min(s.width / (b.x1 - b.x0), s.height / (b.y1 - b.y0)) * 0.95;
      const z = zoom === "fit" ? Math.max(0.1, fit) : zoom;
      let cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      if (zoom !== "fit") [cx, cy] = densest(s.width / (2 * z), s.height / (2 * z));
      api.updateScene({ appState: { zoom: { value: z }, scrollX: s.width / (2 * z) - cx, scrollY: s.height / (2 * z) - cy } });
      return JSON.stringify({ zoom: z, fitZoom: fit, elements: api.getSceneElements().length });
    },
    state() { return JSON.stringify({ ...state(), visible: visible() }); },
  };
  return JSON.stringify({ installed: true });
})()`;
