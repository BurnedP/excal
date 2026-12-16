// Statistics for the pan/zoom bench: frame cadence from the page probe, and
// the per-stage split from Oxreact's frame timeline (OXREACT_FRAME_TIMELINE).
export const VSYNC_MS = 1000 / 60;

export function quantile(xs, q) {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

export const median = (xs) => quantile(xs, 0.5);
const round = (x, digits = 1) => (x === null || x === undefined ? null : +x.toFixed(digits));

/** p50 / p95 / max of a list of milliseconds, rounded. */
export function spread(xs) {
  return { n: xs.length, p50: round(quantile(xs, 0.5)), p95: round(quantile(xs, 0.95)), max: round(xs.length ? Math.max(...xs) : null) };
}

/** Frames missed at 60 Hz: an interval of k vsyncs hides k - 1 frames. */
export function droppedFrames(intervals) {
  return intervals.reduce((sum, ms) => sum + Math.max(0, Math.round(ms / VSYNC_MS) - 1), 0);
}

function intervals(times) {
  const out = [];
  for (let i = 1; i < times.length; i++) out.push(times[i] - times[i - 1]);
  return out;
}

/**
 * Page-side numbers of one burst. The window runs from the first wheel event
 * the page saw to the end of the last static render the burst caused.
 */
export function pageStats(probe) {
  const { rafs, renders, wheels } = probe;
  if (wheels.length === 0) return { error: "no wheel events reached the page" };
  const from = wheels[0];
  const lastRender = renders.filter((r) => r.t0 >= from).at(-1);
  const to = Math.max(wheels.at(-1), lastRender ? lastRender.t0 + lastRender.ms : 0);
  const inWindow = rafs.filter((t) => t >= from && t <= to + VSYNC_MS);
  const gaps = intervals(inWindow);
  const burst = renders.filter((r) => r.t0 >= from);
  return {
    wheelsSeen: wheels.length,
    spanMs: round(to - from),
    rafGap: spread(gaps),
    dropped: droppedFrames(gaps),
    renders: burst.length,
    renderMs: spread(burst.map((r) => r.ms)),
    renderTaskMs: spread(burst.map((r) => r.taskMs)),
    renderMsTotal: round(burst.reduce((s, r) => s + r.ms, 0)),
    draws: spread(burst.map((r) => r.draws)),
  };
}

const ms = (ns) => ns / 1e6;

/**
 * Oxreact timeline numbers of one burst: rendered frames latched between the
 * first wheel of the burst and `tailMs` after its last one.
 *  - present: gap between submits of consecutive frames with new pixels
 *  - docWait: vsync of the tick the frame was committed for, to the
 *    document starting its paint (rAF callbacks and whatever JS task held
 *    the document thread when the tick came)
 *  - paint:   document paint and commit
 *  - render:  render thread latch to end of encode; holds the canvas command
 *    replay (Vello raster of the static canvas), the window scene encode and
 *    its GPU submission
 *  - submit:  end of encode to present returned
 *  - stale:   ticks in the window that spent over 2 ms on the render thread
 *    (draining canvas submits) yet adopted no new document frame, so the
 *    screen kept the old picture; staleRender is their render-thread time
 */
export function timelineStats(timeline, wheelRange, tailMs = 300) {
  const wheels = timeline.inputs.filter((i) => i.kind === "wheel").slice(wheelRange[0], wheelRange[1]);
  if (wheels.length === 0) return { error: "no wheel inputs in the timeline range" };
  const from = wheels[0].receivedNs;
  const to = wheels.at(-1).receivedNs + tailMs * 1e6;
  const ticks = timeline.frames.filter((f) => f.latchNs >= from && f.latchNs <= to);
  const frames = ticks.filter((f) => f.rendered && f.submitNs);
  const vsyncOf = new Map(timeline.frames.map((f) => [f.sequence, f.vsyncNs]));
  const stale = ticks.filter((f) => !f.rendered && f.encodeEndNs && f.encodeEndNs - f.latchNs > 2e6);
  if (frames.length === 0) return { error: "no rendered frames" };
  // Trim the idle tail: keep frames up to the last one that follows another within 100 ms.
  let end = frames.length;
  while (end > 1 && frames[end - 1].submitNs - frames[end - 2].submitNs > 100e6) end -= 1;
  const used = frames.slice(0, end);
  const gaps = intervals(used.map((f) => ms(f.submitNs)));
  const stage = (pick) => spread(used.map(pick));
  // Input latency: from the runtime receiving a wheel event to the submit
  // of the first rendered frame the document committed after handling it.
  const shown = ticks.filter((f) => f.rendered && f.submitNs && f.commitSequence);
  const latency = wheels.flatMap((w) => {
    const frame = shown.find((f) => f.commitSequence > w.afterTick && f.submitNs > w.receivedNs);
    return frame ? [ms(frame.submitNs - w.receivedNs)] : [];
  });
  return {
    wheels: wheels.length,
    frames: used.length,
    spanMs: round(ms(used.at(-1).submitNs - from)),
    present: spread(gaps),
    dropped: droppedFrames(gaps),
    onTime: used.filter((f) => f.submitNs <= f.presentAtNs).length,
    ticks: ticks.length,
    stale: stale.length,
    staleRender: spread(stale.map((f) => ms(f.encodeEndNs - f.latchNs))),
    docWait: stage((f) => ms(f.paintStartNs - (vsyncOf.get(f.commitSequence) ?? f.vsyncNs))),
    paint: stage((f) => ms(f.commitNs - f.paintStartNs)),
    render: stage((f) => ms(f.encodeEndNs - f.latchNs)),
    submit: stage((f) => ms(f.submitNs - f.encodeEndNs)),
    wheelToSubmit: spread(latency),
  };
}

/** Median over runs of every numeric leaf, keyed by the same path. */
export function medianOf(runs) {
  const first = runs.find((r) => r && typeof r === "object");
  if (first === undefined) return runs[0];
  if (typeof first !== "object") return median(runs.filter((r) => typeof r === "number"));
  const out = {};
  for (const key of Object.keys(first)) {
    const values = runs.map((r) => r?.[key]).filter((v) => v !== undefined && v !== null);
    out[key] = typeof values[0] === "number" ? median(values) : typeof values[0] === "object" ? medianOf(values) : values[0];
  }
  return out;
}

const SPLIT_STAGES = [
  "latch", "drain", "canvas", "decode", "vello", "alloc", "velloGpu", "upload", "residency", "retire",
  "encode", "prepare", "paths", "pathsGpu", "windowWait", "windowGpu", "present", "acquire", "presentGpu",
];
const SPLIT_COUNTS = [
  "canvases", "emptyCanvases", "rasters", "emptyRasters", "rasterPixels", "drawImages", "imagePixels",
  "hairlines", "uploadBytes", "allocBytes", "droppedImages",
];

/** Stage times of one tick's split in ms, with the remainders no stage names. */
function splitStages(split) {
  const us = split.us;
  const out = Object.fromEntries(SPLIT_STAGES.map((k) => [k, us[k] / 1000]));
  // What the named sub-stages leave of their parent.
  out.replay = (us.canvas - us.decode - us.vello - us.alloc - us.velloGpu) / 1000;
  out.latchOther = (us.latch - us.drain - us.retire) / 1000;
  out.drainOther = (us.drain - us.canvas - us.upload) / 1000;
  out.encodeOther = (us.encode - us.prepare - us.windowWait - us.windowGpu) / 1000;
  out.renderThread = (us.latch + us.encode) / 1000;
  out.tick = (us.latch + us.encode + us.present) / 1000;
  return out;
}

/**
 * Render-thread split of one burst (OXREACT_RENDER_TIMING): over the frames
 * timelineStats uses, p50 / p95 per stage and per count; the cost of stale
 * ticks; and per canvas, split into the canvases redrawn every frame (the
 * window-sized static, interactive and new-element canvases: ids replayed
 * in at least a quarter as many ticks as the most frequent one) and the
 * rest (element caches, which can be larger than the window).
 */
export function renderSplitStats(timeline, wheelRange, tailMs = 300) {
  const wheels = timeline.inputs.filter((i) => i.kind === "wheel").slice(wheelRange[0], wheelRange[1]);
  if (wheels.length === 0) return { error: "no wheel inputs in the timeline range" };
  const from = wheels[0].receivedNs;
  const to = wheels.at(-1).receivedNs + tailMs * 1e6;
  const ticks = timeline.frames.filter((f) => f.latchNs >= from && f.latchNs <= to && f.split);
  if (ticks.length === 0) return { error: "no split in the timeline (OXREACT_RENDER_TIMING unset?)" };
  let frames = ticks.filter((f) => f.rendered && f.submitNs);
  let end = frames.length;
  while (end > 1 && frames[end - 1].submitNs - frames[end - 2].submitNs > 100e6) end -= 1;
  frames = frames.slice(0, end);
  const stale = ticks.filter((f) => !f.rendered && splitStages(f.split).renderThread > 2);
  const stages = {};
  const names = [...SPLIT_STAGES, "replay", "latchOther", "drainOther", "encodeOther", "renderThread", "tick"];
  const perFrame = frames.map((f) => splitStages(f.split));
  for (const k of names) stages[k] = spread(perFrame.map((s) => s[k]));
  const counts = {};
  for (const k of SPLIT_COUNTS) counts[k] = spread(frames.map((f) => f.split.counts[k] ?? 0));
  // Totals over every tick of the burst, rendered or not.
  const totals = Object.fromEntries(SPLIT_COUNTS.map((k) => [k, ticks.reduce((n, f) => n + (f.split.counts[k] ?? 0), 0)]));
  const canvases = ticks.flatMap((f) => f.split.canvases);
  const seen = new Map();
  for (const c of canvases) seen.set(c.id, (seen.get(c.id) ?? 0) + 1);
  const most = Math.max(0, ...seen.values());
  const everyFrame = (c) => seen.get(c.id) >= most / 4;
  const group = (list) => ({
    perFrame: round(list.length / Math.max(1, frames.length), 2),
    us: spread(list.map((c) => c.us / 1000)),
    vello: spread(list.map((c) => c.velloUs / 1000)),
    gpu: spread(list.map((c) => c.gpuUs / 1000)),
    images: spread(list.map((c) => c.images)),
    empty: list.filter((c) => c.rasters > 0 && c.rasters === c.emptyRasters).length,
    sizes: [...new Set(list.map((c) => `${c.w}x${c.h}`))].slice(0, 4).join(" "),
  });
  const window = canvases.filter(everyFrame);
  const element = canvases.filter((c) => !everyFrame(c));
  const span = frames.length > 1 ? ms(frames.at(-1).submitNs - frames[0].submitNs) : null;
  return {
    frames: frames.length,
    ticks: ticks.length,
    fps: span ? round(((frames.length - 1) * 1000) / span) : null,
    stale: stale.length,
    staleMs: spread(stale.map((f) => splitStages(f.split).renderThread)),
    stages,
    counts,
    totals,
    windowCanvases: group(window),
    elementCanvases: group(element),
  };
}
