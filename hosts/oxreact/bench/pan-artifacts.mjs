// Looks for rendering artifacts while panning: the bench build (or Chromium)
// pans a fixture with wheel events or a hand-tool drag, screenshots during
// and after, then re-renders the same view from scratch and compares.
//
//   bench/headless-mutter.sh node bench/pan-artifacts.mjs oxreact  dist/excal-bench <fixture> <outDir> [options]
//   bench/headless-mutter.sh node bench/pan-artifacts.mjs chromium web-bench        <fixture> <outDir> [options]
//
// Options:
//   --delta PX       pixels per wheel event or per drag step (default 100)
//   --per-frame N    wheel events per 16.7 ms frame (default 1)
//   --frames N       frames of input (default 60; direction flips halfway)
//   --mode wheel|drag  wheel = deltaMode 0 wheel events; drag = hand tool
//                    (H key) pointer drag, one move per frame
//   --zoom Z|fit     view before the pan (default 1, densest window)
//   --select all|one select every element, or the one nearest the view
//                    centre, before the pan (through the editor API)
//   --shots N        screenshots taken during the pan (default 4)
//   --inject FILE    evaluate this script in the page after load (experiments)
//   --journal        Oxreact only: also record a journal (--record-journal),
//                    replay it later with `oxreact replay --frames-dir`
// Output: PNGs in outDir and result.json with the pixel difference between
// the settled frame after the pan and a fresh render of the same view.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sleep } from "./harness.mjs";
import { chromiumDriver, oxreactDriver, POINTER } from "./panzoom-drivers.mjs";
import { PROBE_SOURCE } from "./panzoom-probe.mjs";
import { VSYNC_MS } from "./panzoom-stats.mjs";
import { comparePngs, encodeRgbPng } from "./png-diff.mjs";

// The static canvas as the page reads it back (getImageData), every pixel,
// as base64 RGB: what the canvas bitmap holds, independent of compositing.
const STATIC_READBACK = `(() => { const c = document.querySelector("canvas.excalidraw__canvas.static");
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  const rgb = new Uint8Array(c.width * c.height * 3);
  for (let p = 0, q = 0; p < d.length; p += 4) { rgb[q++] = d[p]; rgb[q++] = d[p + 1]; rgb[q++] = d[p + 2]; }
  let bin = ""; for (let i = 0; i < rgb.length; i += 8192) bin += String.fromCharCode.apply(null, rgb.subarray(i, i + 8192));
  return JSON.stringify({ w: c.width, h: c.height, b64: btoa(bin) }); })()`;

async function saveReadback(driver, path) {
  const { w, h, b64 } = await driver.eval(STATIC_READBACK);
  writeFileSync(path, encodeRgbPng(w, h, new Uint8Array(Buffer.from(b64, "base64"))));
}

function parseArgs(argv) {
  const [runtime, target, fixture, outDir, ...rest] = argv;
  if (!["oxreact", "chromium"].includes(runtime) || !target || !fixture || !outDir) {
    console.error("usage: node bench/pan-artifacts.mjs oxreact|chromium <binary|web-dir> <fixture> <outDir> [options]");
    process.exit(1);
  }
  const opt = (name, fallback) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  const zoom = opt("--zoom", "1");
  return {
    runtime, target: resolve(target), fixture: resolve(fixture), outDir: resolve(outDir),
    delta: Number(opt("--delta", 100)), perFrame: Number(opt("--per-frame", 1)), frames: Number(opt("--frames", 60)),
    mode: opt("--mode", "wheel"), zoom: zoom === "fit" ? zoom : Number(zoom), select: opt("--select", null),
    shots: Number(opt("--shots", 4)), journal: rest.includes("--journal"), inject: opt("--inject", null),
  };
}

// Share of the static canvas pixels that differ from the background, read
// back through getImageData: what the page's canvas holds, not the screen.
const STATIC_INK = `(() => { const c = document.querySelector("canvas.excalidraw__canvas.static");
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let ink = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[0]) + Math.abs(d[i + 1] - d[1]) + Math.abs(d[i + 2] - d[2]) > 48) ink += 1;
  return JSON.stringify({ w: c.width, h: c.height, ink: +(ink / (d.length / 4)).toFixed(4) }); })()`;

/** "all" selects every element; "one" the visible element nearest the view centre. */
async function selectAll(driver, which) {
  return driver.eval(`(() => { const api = window.__excalBench.api; const s = api.getAppState();
    const cx = s.width / (2 * s.zoom.value) - s.scrollX, cy = s.height / (2 * s.zoom.value) - s.scrollY;
    const all = api.getSceneElements().filter((e) => e.type !== "text" || !e.containerId);
    const dist = (e) => Math.hypot(e.x + e.width / 2 - cx, e.y + e.height / 2 - cy);
    const chosen = ${JSON.stringify(which)} === "one" ? [all.reduce((a, b) => (dist(a) <= dist(b) ? a : b))] : all;
    const ids = Object.fromEntries(chosen.map((e) => [e.id, true]));
    api.updateScene({ appState: { selectedElementIds: ids } });
    return JSON.stringify(Object.keys(api.getAppState().selectedElementIds).length); })()`);
}

/** One input step per frame; returns at which frames screenshots are due. */
async function pan(driver, args, shoot) {
  const shotAt = new Set(Array.from({ length: args.shots }, (_, k) => Math.floor(((k + 1) * args.frames) / (args.shots + 1))));
  const t0 = performance.now();
  if (args.mode === "drag") {
    await driver.key("h", "KeyH");
    await driver.pointer("down", POINTER.x, POINTER.y, 1);
  }
  let y = POINTER.y;
  for (let f = 0; f < args.frames; f++) {
    const sign = f < args.frames / 2 ? 1 : -1;
    const at = t0 + f * VSYNC_MS;
    const wait = at - performance.now();
    if (wait > 1) await sleep(wait);
    if (args.mode === "drag") {
      y += sign * args.delta;
      driver.pointer("move", POINTER.x, y, 1);
    } else {
      for (let k = 0; k < args.perFrame; k++) driver.wheel(0, sign * args.delta, false);
    }
    if (shotAt.has(f)) await shoot(`during-${String(f).padStart(3, "0")}`);
  }
  if (args.mode === "drag") await driver.pointer("up", POINTER.x, y, 0);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "excal-artifacts-"));
  const driver = args.runtime === "oxreact"
    ? await oxreactDriver({ binary: args.target, fixture: args.fixture, work, journal: args.journal ? join(args.outDir, "session.oxjtap") : null })
    : await chromiumDriver({ webDir: args.target, fixture: args.fixture, chrome: "/usr/bin/google-chrome-stable" });
  const shoot = (name) => driver.screenshot(join(args.outDir, `${name}.png`));
  const result = { ...args, runtime: args.runtime };
  try {
    await driver.eval(PROBE_SOURCE);
    if (args.inject) result.injected = await driver.eval(readFileSync(resolve(args.inject), "utf8"));
    result.view = await driver.eval(`__pz.view(${JSON.stringify(args.zoom)})`);
    await sleep(1500);
    await driver.idle();
    await driver.move(POINTER.x, POINTER.y);
    await shoot("baseline");
    if (args.select) result.selected = await selectAll(driver, args.select);
    await sleep(500);
    await driver.idle();
    await shoot("before");
    result.before = await driver.eval("__pz.state()");
    await pan(driver, args, shoot);
    await sleep(1200);
    await driver.idle();
    result.after = await driver.eval("__pz.state()");
    await shoot("after");
    await saveReadback(driver, join(args.outDir, "after-static-readback.png"));
    await driver.eval("__pz.start()");
    // A fresh render of the same view: nudge the scroll by one pixel and
    // back, which makes Excalidraw redraw both canvases from its state.
    await driver.eval(`(() => { const api = window.__excalBench.api; const s = api.getAppState();
      api.updateScene({ appState: { scrollX: s.scrollX + 1 } }); return JSON.stringify(true); })()`);
    await sleep(300);
    await driver.eval(`(() => { const api = window.__excalBench.api; const s = api.getAppState();
      api.updateScene({ appState: { scrollX: s.scrollX - 1 } }); return JSON.stringify(true); })()`);
    await sleep(800);
    await driver.idle();
    await shoot("reference");
    const { renders } = await driver.eval("__pz.stop()");
    result.referenceRenders = renders.map((r) => ({ ms: +r.ms.toFixed(2), draws: r.draws }));
    await saveReadback(driver, join(args.outDir, "reference-static-readback.png"));
    await driver.eval(`(() => { window.__excalBench.api.updateScene({ appState: { selectedElementIds: {} } }); return JSON.stringify(true); })()`);
    await sleep(800);
    await driver.idle();
    await shoot("deselected");
    result.staticCanvas = await driver.eval(STATIC_INK);
  } finally {
    await driver.close();
  }
  const png = (name) => readFileSync(join(args.outDir, `${name}.png`));
  result.afterVsBefore = comparePngs(png("after"), png("before"));
  result.afterVsReference = comparePngs(png("after"), png("reference"));
  result.deselectedVsBaseline = comparePngs(png("deselected"), png("baseline"));
  writeFileSync(join(args.outDir, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ referenceRenders: result.referenceRenders, selected: result.selected, afterVsBefore: result.afterVsBefore, afterVsReference: result.afterVsReference, deselectedVsBaseline: result.deselectedVsBaseline, staticCanvas: result.staticCanvas }));
}

await main();
