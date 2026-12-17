// Long frames on large zoom changes, Oxreact only, with the render-thread
// split (OXREACT_RENDER_TIMING=1 and a forked runtime that has it).
//
//   bench/headless-mutter.sh node bench/zoomout.mjs <binary> <fixture> [--runs N] [--out FILE]
//     [--profile DIR] [--runtime oxreact|chromium] [--to Z]
//
// --profile DIR records a V8 CPU profile of each gesture (Oxreact through
// its inspector, Chromium through CDP) to DIR/<run>-<gesture>.cpuprofile.
// --runtime chromium drives system Chrome on a built web dir (pass it as
// <binary>) for a reference: CPU profile only, no frame timeline.
// --to Z zooms out to Z instead of "fit".
//
// Per session: view at 100 % (the densest window), wait 1.5 s, then zoom
// out to "fit" (the whole scene, at least Excalidraw's 10 % minimum) with
// Ctrl+wheel, 60 events at 60 Hz; wait 1.5 s; zoom back in to 100 % the
// same way. Each zoom change makes Excalidraw redraw every visible
// element's cached canvas at the new zoom, so this is where long frames
// come from.
//
// Per gesture: presented-frame gaps (max, p99, count over 50 ms) from the
// first wheel event to 1.5 s after the last, and for each gap over 50 ms
// where the time went: render-thread stages of the ticks inside the gap,
// canvases replayed and allocated, and the document's paint (vsync of the
// committed tick to commit) of the frame that ended the gap. Gaps also
// come as stalls (`maxStallMs`, `stallsOver50`): the gap minus the time no
// frame was wanted, such as Excalidraw's 300 ms wait after the last zoom
// step before it redraws its element caches (see `stallMs`).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sleep } from "./harness.mjs";
import { chromiumDriver, oxreactDriver, POINTER } from "./panzoom-drivers.mjs";
import { PROBE_SOURCE } from "./panzoom-probe.mjs";
import { quantile } from "./panzoom-stats.mjs";

const EVENTS = 60;
const TAIL_MS = 1500;
const LONG_MS = 50;
const VSYNC_MS = 1000 / 60;

const [binary, fixture, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
const runs = Number(opt("--runs", 1));
const out = opt("--out", null);
const profileDir = opt("--profile", null);
const runtime = opt("--runtime", "oxreact");
const outTo = rest.includes("--to") ? Number(opt("--to")) : "fit";
const PROFILE_PORT = 9341;
if (!binary || !fixture || !["oxreact", "chromium"].includes(runtime)) {
  console.error("usage: node bench/zoomout.mjs <binary> <fixture> [--runs N] [--out FILE] [--profile DIR] [--runtime oxreact|chromium] [--to Z]");
  process.exit(1);
}

async function gesture(driver, from, to, counter, profile) {
  const view = await driver.eval(`__pz.view(${JSON.stringify(from)})`);
  const target = to === "fit" ? Math.max(0.1, view.fitZoom) : to;
  await sleep(1500);
  await driver.idle();
  await driver.move(POINTER.x, POINTER.y);
  if (profile) {
    await driver.profiler.send("Profiler.enable");
    await driver.profiler.send("Profiler.setSamplingInterval", { interval: 100 });
    await driver.profiler.send("Profiler.start");
  }
  const step = ((view.zoom - target) * 100) / EVENTS;
  const range = [counter.wheels, counter.wheels + EVENTS];
  const t0 = performance.now();
  const sent = [];
  for (let i = 0; i < EVENTS; i++) {
    const at = t0 + i * VSYNC_MS;
    const wait = at - performance.now();
    if (wait > 2) await sleep(wait - 2);
    while (performance.now() < at) { /* spin to the slot */ }
    sent.push(driver.wheel(0, step, true));
    counter.wheels += 1;
  }
  await Promise.all(sent);
  await sleep(TAIL_MS);
  if (profile) {
    const { profile: cpu } = await driver.profiler.send("Profiler.stop");
    writeFileSync(profile, JSON.stringify(cpu));
  }
  const end = await driver.eval("__pz.state()");
  return { from: view.zoom, to: target, endZoom: end.zoom, range };
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const ms = (ns) => ns / 1e6;
const round = (x) => (x === null || x === undefined ? null : +x.toFixed(1));

/**
 * The part of a gap between presented frames in which a frame was wanted:
 * the gap minus the stretches with no tick at all, where nothing changed
 * and the page asked for no frame (Excalidraw waits 300 ms after the last
 * zoom step before it redraws its element caches). A tick that starts more
 * than 1.5 vsyncs after the previous one ended marks such a stretch.
 */
export function stallMs(gap, ticks) {
  const inside = ticks
    .filter((f) => f.vsyncNs > gap.start && f.vsyncNs <= gap.end)
    .sort((a, b) => a.vsyncNs - b.vsyncNs);
  let idle = 0;
  let free = gap.start;
  for (const tick of inside) {
    idle += Math.max(0, tick.vsyncNs - free - 1.5 * VSYNC_MS * 1e6);
    const busy = tick.split ? (tick.split.us.latch + tick.split.us.encode + tick.split.us.present) * 1e3 : 0;
    free = Math.max(free, tick.latchNs + busy, tick.submitNs ?? 0);
  }
  return ms(gap.end - gap.start - idle);
}

/** Long-frame statistics of one gesture from the runtime's timeline. */
export function longFrames(timeline, range) {
  const wheels = timeline.inputs.filter((i) => i.kind === "wheel").slice(range[0], range[1]);
  const from = wheels[0].receivedNs;
  const to = wheels.at(-1).receivedNs + TAIL_MS * 1e6;
  const ticks = timeline.frames.filter((f) => f.latchNs >= from && f.latchNs <= to);
  const shown = ticks.filter((f) => f.rendered && f.submitNs);
  const vsyncOf = new Map(timeline.frames.map((f) => [f.sequence, f.vsyncNs]));
  const gaps = [];
  let previous = from;
  let previousCommit = null;
  for (const frame of shown) {
    gaps.push({ ms: ms(frame.submitNs - previous), start: previous, end: frame.submitNs, frame, previousCommit });
    previous = frame.submitNs;
    previousCommit = frame.commitNs ?? previousCommit;
  }
  for (const g of gaps) g.stall = stallMs(g, ticks);
  const values = gaps.map((g) => g.ms);
  const stalls = gaps.map((g) => g.stall);
  const long = gaps.filter((g) => g.ms > LONG_MS).sort((a, b) => b.ms - a.ms);
  const detail = long.slice(0, 6).map((g) => {
    const inside = ticks.filter((f) => f.latchNs > g.start && f.latchNs <= g.end && f.split);
    const us = (k) => sum(inside.map((f) => f.split.us[k])) / 1000;
    const count = (k) => sum(inside.map((f) => f.split.counts[k]));
    const committedFor = vsyncOf.get(g.frame.commitSequence) ?? g.frame.vsyncNs;
    return {
      gapMs: round(g.ms),
      stallMs: round(g.stall),
      ticks: inside.length,
      renderThreadMs: round(us("latch") + us("encode") + us("present")),
      canvasMs: round(us("canvas")),
      velloMs: round(us("vello")),
      allocMs: round(us("alloc")),
      residencyMs: round(us("residency")),
      retireMs: round(us("retire")),
      uploadMs: round(us("upload")),
      encodeMs: round(us("encode")),
      canvases: count("canvases"),
      allocMiB: round(count("allocBytes") / 2 ** 20),
      dropped: count("droppedImages"),
      longestTickMs: round(Math.max(0, ...inside.map((f) => (f.split.us.latch + f.split.us.encode + f.split.us.present) / 1000))),
      docPaintMs: g.frame.commitNs ? round(ms(g.frame.commitNs - committedFor)) : null,
      // Document: from the commit shown before the gap to the one that ends
      // it. Near the gap itself, the document held the frame back.
      docGapMs: g.frame.commitNs && g.previousCommit ? round(ms(g.frame.commitNs - g.previousCommit)) : null,
    };
  });
  return {
    frames: shown.length,
    maxMs: round(Math.max(...values)),
    maxStallMs: round(Math.max(...stalls)),
    p99StallMs: round(quantile(stalls, 0.99)),
    stallsOver50: stalls.filter((v) => v > LONG_MS).length,
    p99Ms: round(quantile(values, 0.99)),
    p50Ms: round(quantile(values, 0.5)),
    over50: long.length,
    long: detail,
  };
}

async function session(run) {
  const work = mkdtempSync(join(tmpdir(), "excal-zoomout-"));
  const driver = runtime === "chromium"
    ? await chromiumDriver({ webDir: resolve(binary), fixture: resolve(fixture), chrome: "/usr/bin/google-chrome-stable" })
    : await oxreactDriver({ binary: resolve(binary), fixture: resolve(fixture), work, profilePort: profileDir ? PROFILE_PORT : null });
  const counter = { wheels: 0 };
  const gestures = [];
  const profileOf = (name) => (profileDir ? join(profileDir, `${run}-${name}.cpuprofile`) : null);
  let closed;
  try {
    const installed = await driver.eval(PROBE_SOURCE);
    if (!installed.installed) throw new Error("probe already installed");
    gestures.push({ name: "out", ...(await gesture(driver, 1, outTo, counter, profileOf("out"))) });
    gestures.push({ name: "in", ...(await gesture(driver, outTo, 1, counter, profileOf("in"))) });
  } finally {
    closed = await driver.close();
  }
  for (const g of gestures) g.stats = closed.timeline ? longFrames(closed.timeline, g.range) : {};
  return gestures;
}

if (profileDir) mkdirSync(profileDir, { recursive: true });
const all = [];
for (let run = 1; run <= runs; run++) {
  const gestures = await session(run);
  all.push(gestures);
  for (const g of gestures) {
    console.error(`run ${run} ${g.name} ${g.from.toFixed(3)} -> ${g.endZoom.toFixed(3)}: ${JSON.stringify({ ...g.stats, long: g.stats.long?.slice(0, 3) })}`);
  }
}
if (out) writeFileSync(out, JSON.stringify({ fixture: fixture.replace(/^.*\//, ""), runs: all }, null, 2) + "\n");
console.log(JSON.stringify(all.map((gs) => gs.map((g) => ({ name: g.name, ...g.stats, long: undefined })))));
