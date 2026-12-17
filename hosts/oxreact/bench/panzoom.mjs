// Pan and zoom frame times of app/ on Oxreact and in Chromium, same fixture,
// same page probe, same wheel input (pixel deltas, deltaMode 0).
//
//   bench/headless-mutter.sh node bench/panzoom.mjs oxreact  dist/excal-bench <fixture> [options]
//   bench/headless-mutter.sh node bench/panzoom.mjs chromium web-bench        <fixture> [options]
//   bench/headless-mutter.sh node bench/panzoom.mjs tauri    <excal-tauri bench binary> <fixture> [options]
// tauri drives the Tauri host through WebKitWebDriver (webkit-webdriver.mjs)
// and records the process tree's memory after each burst.
//
// Options:
//   --runs N          sessions (a fresh launch each), default 3
//   --zooms 1,0.3,fit zoom levels; "fit" shows the whole scene (min 0.1)
//   --out FILE        write every run and the medians as JSON
//   --profile         one CPU profile per burst instead of timings; use the
//                     profile build (npm run build:bench-prof, web-bench-prof)
//   --chrome PATH     Chrome binary, default /usr/bin/google-chrome-stable
//   --throttle on|off set window.EXCALIDRAW_THROTTLE_RENDER before the bursts
//                     (Excalidraw reads it on every render), to compare
//                     without rebuilding; default: leave what the build set
//   --inject FILE     evaluate this script in the page after load, to try an
//                     app-level change without rebuilding
//   --synthetic-wheel dispatch the wheel events from the page
//                     (synthetic-wheel.mjs) instead of the runtime's input;
//                     always on for tauri
//
// Per zoom level and per gesture (pan, zoom) one session does: set the view
// through the editor API, wait 1.5 s (element caches settle), one unmeasured
// warm-up burst, then the measured burst: 120 wheel events, one per 16.7 ms.
//   pan:  dy = +10 px x30, -10 px x60, +10 px x30 (ends where it started)
//   zoom: Ctrl+wheel, 60 out then 60 in, to half the zoom and back (or, at
//         the 0.1 minimum, to 2.5x and back)
// The fixture is copied to a temp dir; nothing is written back.
// With OXREACT_RENDER_TIMING=1 (or sync) in the environment, a forked runtime
// that has the render timing adds a per-burst "split" (renderSplitStats):
// render-thread stage times, canvas counts and per-canvas costs.
// node bench/render-split-report.mjs prints it.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { summarizeProfile } from "./cpu-profile.mjs";
import { sleep } from "./harness.mjs";
import { chromiumDriver, oxreactDriver, POINTER } from "./panzoom-drivers.mjs";
import { tauriPanzoomDriver } from "./webkit-webdriver.mjs";
import { syntheticBurst } from "./synthetic-wheel.mjs";
import { PROBE_SOURCE } from "./panzoom-probe.mjs";
import { medianOf, pageStats, renderSplitStats, timelineStats, VSYNC_MS } from "./panzoom-stats.mjs";

const BURST = 120;

function parseArgs(argv) {
  const [runtime, target, fixture, ...rest] = argv;
  if (!["oxreact", "chromium", "tauri"].includes(runtime) || !target || !fixture) {
    console.error("usage: node bench/panzoom.mjs oxreact|chromium|tauri <binary|web-dir> <fixture> [--runs N] [--zooms 1,0.3,fit] [--out FILE] [--profile]");
    process.exit(1);
  }
  const opt = (name, fallback) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  return {
    runtime, target: resolve(target), fixture: resolve(fixture),
    runs: Number(opt("--runs", rest.includes("--profile") ? 1 : 3)),
    zooms: opt("--zooms", "1,0.3,fit").split(",").map((z) => (z === "fit" ? z : Number(z))),
    out: opt("--out", null), profile: rest.includes("--profile"),
    chrome: opt("--chrome", "/usr/bin/google-chrome-stable"),
    throttle: opt("--throttle", null),
    inject: opt("--inject", null),
    syntheticWheel: rest.includes("--synthetic-wheel"),
  };
}

function panDeltas() {
  return Array.from({ length: BURST }, (_, i) => (i < 30 || i >= 90 ? 10 : -10));
}

function zoomDeltas(zoom) {
  const target = zoom * 0.5 >= 0.1 ? zoom * 0.5 : zoom * 2.5;
  const step = ((zoom - target) * 100) / (BURST / 2);
  return Array.from({ length: BURST }, (_, i) => (i < BURST / 2 ? step : -step));
}

/** Send one wheel event per vsync, on schedule, without waiting for replies. */
async function paced(driver, deltas, ctrl, counter) {
  if (driver.syntheticWheel) {
    await syntheticBurst(driver, deltas, ctrl, POINTER, sleep);
    counter.wheels += deltas.length;
    return;
  }
  const t0 = performance.now();
  const sent = [];
  for (let i = 0; i < deltas.length; i++) {
    const at = t0 + i * VSYNC_MS;
    const wait = at - performance.now();
    if (wait > 2) await sleep(wait - 2);
    while (performance.now() < at) { /* sub-ms spin to hit the slot */ }
    sent.push(driver.wheel(0, deltas[i], ctrl));
    counter.wheels += 1;
  }
  await Promise.all(sent);
}

async function settle(driver, ms) {
  await sleep(ms);
  await driver.idle();
}

async function burst(driver, { gesture, zoom, counter, profile }) {
  const view = await driver.eval(`__pz.view(${JSON.stringify(zoom)})`);
  const deltas = gesture === "pan" ? panDeltas() : zoomDeltas(view.zoom);
  const ctrl = gesture === "zoom";
  await settle(driver, 1500);
  await driver.move(POINTER.x, POINTER.y);
  await paced(driver, deltas, ctrl, counter); // warm-up: caches for every element the burst shows
  await settle(driver, 1200);
  const before = await driver.eval("__pz.state()");
  if (profile) {
    await driver.profiler.send("Profiler.enable");
    await driver.profiler.send("Profiler.setSamplingInterval", { interval: 250 });
    await driver.profiler.send("Profiler.start");
  }
  await driver.eval("__pz.start()");
  const range = [counter.wheels, counter.wheels + deltas.length];
  await paced(driver, deltas, ctrl, counter);
  await settle(driver, 1000);
  const probe = await driver.eval("__pz.stop()");
  const cpu = profile ? summarizeProfile((await driver.profiler.send("Profiler.stop")).profile) : undefined;
  const after = await driver.eval("__pz.state()");
  return { gesture, zoom: view.zoom, fitZoom: view.fitZoom, visible: before.visible, endZoom: after.zoom, range, page: pageStats(probe), cpu };
}

async function session(args, run) {
  const work = mkdtempSync(join(tmpdir(), "excal-panzoom-"));
  const drivers = {
    oxreact: () => oxreactDriver({ binary: args.target, fixture: args.fixture, work, profilePort: args.profile ? 9339 : null }),
    chromium: () => chromiumDriver({ webDir: args.target, fixture: args.fixture, chrome: args.chrome }),
    tauri: () => tauriPanzoomDriver({ binary: args.target, fixture: args.fixture, work, pointer: POINTER }),
  };
  const driver = await drivers[args.runtime]();
  // WebKitWebDriver's wheel actions are unusable (synthetic-wheel.mjs); the
  // other runtimes use the page-side wheel too with --synthetic-wheel.
  if (args.runtime === "tauri" || args.syntheticWheel) driver.syntheticWheel = true;
  const counter = { wheels: 0 };
  const bursts = [];
  let closed = {};
  let throttled = null;
  try {
    if (args.inject) console.error(`injected: ${JSON.stringify(await driver.eval(readFileSync(args.inject, "utf8")))}`);
    if (args.throttle) await driver.eval(`JSON.stringify(window.EXCALIDRAW_THROTTLE_RENDER = ${args.throttle === "on"})`);
    throttled = await driver.eval("JSON.stringify(window.EXCALIDRAW_THROTTLE_RENDER === true)");
    const installed = await driver.eval(PROBE_SOURCE);
    if (!installed.installed) throw new Error("probe already installed");
    for (const zoom of args.zooms) {
      for (const gesture of ["pan", "zoom"]) {
        const result = await burst(driver, { gesture, zoom, counter, profile: args.profile });
        console.error(`run ${run} ${gesture} @${zoom}: ${JSON.stringify(result.page)}`);
        if (driver.memory) result.memory = driver.memory();
        bursts.push(result);
      }
    }
  } finally {
    closed = await driver.close();
  }
  if (closed.timeline) {
    for (const b of bursts) {
      b.timeline = timelineStats(closed.timeline, b.range);
      // Only with OXREACT_RENDER_TIMING set for the runtime.
      if (closed.timeline.frames.some((f) => f.split)) b.split = renderSplitStats(closed.timeline, b.range);
    }
  }
  // Images Vello dropped from a full atlas over the whole session (warm-ups,
  // zoom changes and settles included), with OXREACT_RENDER_TIMING.
  const droppedImages = closed.timeline?.frames.some((f) => f.split)
    ? closed.timeline.frames.reduce((n, f) => n + (f.split?.counts.droppedImages ?? 0), 0)
    : undefined;
  return { run, info: driver.info, throttled, droppedImages, bursts };
}

const args = parseArgs(process.argv.slice(2));
const runs = [];
for (let run = 1; run <= args.runs; run++) runs.push(await session(args, run));
const medians = runs[0].bursts.map((b, i) => ({
  gesture: b.gesture,
  zoom: b.zoom,
  visible: b.visible,
  page: medianOf(runs.map((r) => r.bursts[i].page)),
  timeline: runs[0].bursts[i].timeline ? medianOf(runs.map((r) => r.bursts[i].timeline)) : undefined,
  split: runs[0].bursts[i].split ? medianOf(runs.map((r) => r.bursts[i].split)) : undefined,
}));
const report = {
  runtime: args.runtime, wheelInput: args.runtime === "tauri" || args.syntheticWheel ? "page" : "runtime", fixture: args.fixture.replace(/^.*\//, ""), runs: args.runs, profile: args.profile,
  inject: args.inject ? args.inject.replace(/^.*\//, "") : null,
  info: runs[0].info, throttled: runs[0].throttled, renderTiming: process.env.OXREACT_RENDER_TIMING ?? null,
  label: process.env.EXCAL_BENCH_LABEL ?? null, medians, all: runs,
};
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(args.profile ? runs[0].bursts.map((b) => ({ gesture: b.gesture, zoom: b.zoom, cpu: b.cpu })) : medians, null, 2));
