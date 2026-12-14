// Draws rectangles with the rectangle tool (R key, pointer down/move/up) on an
// empty board, then checks after each one whether every rectangle drawn so
// far still shows its outline: in the window screenshot (frame.screenshot)
// and in the static canvas bitmap (getImageData, read in the page).
//
//   hm.sh node bench/draw-rects.mjs oxreact  dist/excal-bench <outDir> [options]
//   hm.sh node bench/draw-rects.mjs chromium web-bench        <outDir> [options]
//   hm.sh node bench/draw-rects.mjs webkit   web-bench        <outDir> [options]
//   hm.sh node bench/draw-rects.mjs tauri    <excal-tauri bench binary> <outDir> [options]
// webkit = WebKitGTK (the engine of the Tauri host on Linux): MiniBrowser
// driven by WebKitWebDriver, at the compositor's scale. tauri = the Tauri
// host itself, a build that embeds web-bench (see hosts/tauri/README.md),
// driven by WebKitWebDriver too. Both also record page-side input latency
// (page-latency.mjs); tauri also records the process tree's memory.
//
// Options:
//   --count N         rectangles (default 40)
//   --size WxH        window size in CSS px (default 1440x824)
//   --scale S         Chromium only: deviceScaleFactor (Oxreact takes the
//                     compositor's scale)
//   --pack FILE       Oxreact only: run this .oxpak instead of the built-in pack
//   --inject FILE     evaluate this script in the page after load
//   --moves N         pointer moves per rectangle (default 12, one per frame)
//   --shots all|end   screenshot after every rectangle (default) or at the end
//   --raf             record requestAnimationFrame gaps in the page while
//                     drawing (for engines without a frame timeline)
//   --no-latency      webkit/tauri: skip the page latency probe
//   --report EXPR     page expression (returning a JSON string) evaluated at
//                     the end, stored as result.report (for --inject probes)
// Output: result.json in outDir (per-shot outline checks, input latency from
// OXREACT_FRAME_TIMELINE), and the screenshots that show a missing outline.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sleep, start } from "./harness.mjs";
import { decodePng } from "./png-diff.mjs";
import { VSYNC_MS, spread } from "./panzoom-stats.mjs";
import { LATENCY_PROBE, latencySummary } from "./page-latency.mjs";
import { WEBKIT_KEYS, childOf, miniBrowser, pointerAction, tauriApp, tauriEnv, treeMemory, webdriver } from "./webkit-webdriver.mjs";

const EMPTY = JSON.stringify({ type: "excalidraw", version: 2, source: "bench", elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} });

function parseArgs(argv) {
  const [runtime, target, outDir, ...rest] = argv;
  if (!["oxreact", "chromium", "webkit", "tauri"].includes(runtime) || !target || !outDir) {
    console.error("usage: node bench/draw-rects.mjs oxreact|chromium|webkit|tauri <binary|web-dir> <outDir> [options]");
    process.exit(1);
  }
  const opt = (name, fallback) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : fallback;
  };
  const [w, h] = opt("--size", "1440x824").split("x").map(Number);
  return {
    runtime, target: resolve(target), outDir: resolve(outDir), count: Number(opt("--count", 40)), w, h,
    scale: Number(opt("--scale", 1)), pack: opt("--pack", null), inject: opt("--inject", null),
    moves: Number(opt("--moves", 12)), shots: opt("--shots", "all"), report: opt("--report", null), raf: rest.includes("--raf"),
    noLatency: rest.includes("--no-latency"),
  };
}

// Rectangle i in CSS px: a grid clear of the toolbar (top), the properties
// panel (left, up to about 320 CSS px) and the menus (bottom).
function slot(i, { w, h }) {
  const cols = Math.max(1, Math.floor((w - 380) / 150));
  const rows = Math.max(1, Math.floor((h - 230) / 110));
  const k = i % (cols * rows);
  const x = 340 + (k % cols) * 150 + (Math.floor(i / (cols * rows)) * 7);
  const y = 130 + Math.floor(k / cols) * 110 + (Math.floor(i / (cols * rows)) * 5);
  return { x0: x, y0: y, x1: x + 110, y1: y + 70 };
}

// Screen boxes (CSS px) of every rectangle, from the scene and the view.
const BOXES = `(() => { const api = window.__excalBench.api; const s = api.getAppState(); const z = s.zoom.value;
  return JSON.stringify(api.getSceneElements().filter((e) => e.type === "rectangle").map((e) => ({
    id: e.id, x0: (e.x + s.scrollX) * z, y0: (e.y + s.scrollY) * z, x1: (e.x + e.width + s.scrollX) * z, y1: (e.y + e.height + s.scrollY) * z,
    strokeWidth: e.strokeWidth, roughness: e.roughness }))); })()`;

/** Outline test on an RGBA buffer: each edge's middle 60 %, a dark pixel within the band. */
function edgesPresent(get, box, scale, band = 6) {
  const edges = [];
  const sample = (from, to, fixed, horizontal) => {
    let hits = 0, n = 0;
    for (let t = from + (to - from) * 0.2; t <= from + (to - from) * 0.8; t += 2) {
      n += 1;
      let hit = false;
      for (let d = -band; d <= band && !hit; d += 0.5) {
        const [x, y] = horizontal ? [t, fixed + d] : [fixed + d, t];
        hit = get(Math.round(x * scale), Math.round(y * scale));
      }
      if (hit) hits += 1;
    }
    return n ? hits / n : 0;
  };
  edges.push(sample(box.x0, box.x1, box.y0, true), sample(box.x0, box.x1, box.y1, true));
  edges.push(sample(box.y0, box.y1, box.x0, false), sample(box.y0, box.y1, box.x1, false));
  return edges.map((r) => +r.toFixed(2));
}

// Ink: a grey (achromatic) pixel far from the background, so the violet
// selection box and handles never count, in light and dark theme alike.
const INK = `(r, g, b, bg) => Math.max(r, g, b) - Math.min(r, g, b) < 40 &&
  Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2])) > 60`;
const isInk = eval(INK);

function checkPng(buffer, boxes, cssWidth) {
  const { width, height, rgba } = decodePng(buffer);
  const scale = width / cssWidth;
  const q = (Math.round(height / 2) * width + width - Math.round(20 * scale)) * 4;
  const bg = [rgba[q], rgba[q + 1], rgba[q + 2]];
  const get = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const p = (y * width + x) * 4;
    return isInk(rgba[p], rgba[p + 1], rgba[p + 2], bg);
  };
  return { scale: +scale.toFixed(3), edges: boxes.map((b) => edgesPresent(get, b, scale)) };
}

// The same test in the page, on the static canvas bitmap (getImageData).
const PAGE_CHECK = (boxes) => `(() => { const c = document.querySelector("canvas.excalidraw__canvas.static");
  const scale = c.width / c.getBoundingClientRect().width; const ctx = c.getContext("2d");
  const d = ctx.getImageData(0, 0, c.width, c.height).data; const W = c.width, H = c.height;
  const q = (Math.round(H / 2) * W + W - Math.round(20 * scale)) * 4; const bg = [d[q], d[q + 1], d[q + 2]];
  const isInk = ${INK};
  const get = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return false; const p = (y * W + x) * 4;
    return isInk(d[p], d[p + 1], d[p + 2], bg); };
  const edgesPresent = ${edgesPresent.toString()};
  return JSON.stringify({ scale, edges: ${JSON.stringify(boxes)}.map((b) => edgesPresent(get, b, scale)) }); })()`;

const ok = (edges) => edges.every((e) => e >= 0.5);

async function oxreactSession(args, work) {
  process.env.XDG_DATA_HOME = join(work, "data");
  const timelinePath = join(work, "timeline.json");
  process.env.OXREACT_FRAME_TIMELINE = timelinePath;
  const file = join(work, "empty.excalidraw");
  writeFileSync(file, EMPTY);
  const extra = [...(args.pack ? [args.pack] : []), "--width", String(args.w), "--height", String(args.h)];
  const h = await start(args.target, file, work, "rects", extra);
  const end = Date.now() + 60_000;
  while (!(await h.evalJs("Boolean(window.__excalBench && window.__excalBench.api)").catch(() => false))) {
    if (Date.now() > end) throw new Error("editor API never appeared");
    await sleep(100);
  }
  const w = (await h.windows())[0].windowId;
  await h.idle(w);
  return {
    info: { adapter: h.lines.find((l) => /selected .* adapter/.test(l)) ?? null, lines: h.lines },
    eval: async (js) => JSON.parse(await h.evalJs(js, w)),
    key: (k, code) => h.key(k, code, 0, w),
    pointer: (kind, x, y, buttons) => h.pointer(kind, x, y, buttons, w),
    screenshot: async (path) => { await h.rpc("frame.screenshot", { path }, w); return readFileSync(path); },
    idle: () => h.rpc("frame.nextPresented", {}, w).catch(() => {}),
    async close() {
      await h.finish(15_000);
      for (let i = 0; i < 100 && !existsSync(timelinePath); i++) await sleep(50);
      return existsSync(timelinePath) ? JSON.parse(readFileSync(timelinePath, "utf8")) : null;
    },
  };
}

/** Serve the web build over loopback; /fixtures/scene.excalidraw is an empty board. */
async function serveEmpty(webDir, work) {
  const http = await import("node:http");
  const { extname, normalize } = await import("node:path");
  const { createReadStream, statSync } = await import("node:fs");
  const file = join(work, "empty.excalidraw");
  writeFileSync(file, EMPTY);
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".excalidraw": "application/json" };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    let path = url.pathname === "/fixtures/scene.excalidraw" ? file : join(webDir, normalize(url.pathname));
    if (path !== file && (!path.startsWith(webDir) || !existsSync(path) || statSync(path).isDirectory())) path = join(webDir, "index.html");
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(path).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${server.address().port}/?file=/fixtures/scene.excalidraw` };
}

async function chromiumSession(args, work) {
  const { chromium } = await import("playwright-core");
  const { CHROME_ARGS } = await import("./panzoom-drivers.mjs");
  const { server, url } = await serveEmpty(args.target, work);
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome-stable", headless: false,
    args: CHROME_ARGS.filter((a) => !a.startsWith("--window-size")).concat(`--window-size=${args.w},${args.h + 40}`) });
  const context = await browser.newContext({ viewport: { width: args.w, height: args.h }, deviceScaleFactor: args.scale });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.__excalBench?.api, null, { timeout: 60_000 });
  await sleep(800);
  return {
    info: { version: browser.version() },
    eval: async (js) => JSON.parse(await page.evaluate(js)),
    key: (k) => page.keyboard.press(k),
    pointer: (kind, x, y) => (kind === "down" ? page.mouse.move(x, y).then(() => page.mouse.down()) : kind === "up" ? page.mouse.up() : page.mouse.move(x, y)),
    screenshot: (path) => page.screenshot({ path }),
    idle: () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))),
    async close() { await browser.close(); server.close(); return null; },
  };
}

/** A WebKitWebDriver session as a draw-rects session (MiniBrowser or the Tauri host). */
function webdriverRunner(wd, info, extra = {}) {
  return {
    info,
    eval: wd.eval,
    key: (k) => wd.actions([{ type: "key", id: "kb", actions: [{ type: "keyDown", value: WEBKIT_KEYS[k] ?? k }, { type: "keyUp", value: WEBKIT_KEYS[k] ?? k }] }]),
    pointer: (k, x, y) => wd.actions([{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [pointerAction(k, x, y)] }]),
    screenshot: wd.screenshot,
    idle: wd.idle,
    ...extra,
  };
}

/** WebKitGTK alone: MiniBrowser on the web build. */
async function webkitSession(args, work) {
  const { server, url } = await serveEmpty(args.target, work);
  const wd = await webdriver(miniBrowser());
  await wd.call("POST", wd.s("/window/rect"), { width: args.w, height: args.h + 80 });
  await wd.call("POST", wd.s("/url"), { url });
  await wd.waitFor("Boolean(window.__excalBench && window.__excalBench.api)");
  await sleep(800);
  const info = { engine: "webkitgtk", version: await wd.evalJs("navigator.userAgent") };
  return webdriverRunner(wd, info, { async close() { await wd.close(); server.close(); return null; } });
}

/**
 * The Tauri host itself (a bench build that embeds web-bench), started by
 * WebKitWebDriver on an empty file passed after "--". XDG data and cache
 * go to the work dir, so scratch files and WebKit caches stay out of $HOME.
 */
async function tauriSession(args, work) {
  const file = join(work, "empty.excalidraw");
  writeFileSync(file, EMPTY);
  const wd = await webdriver(tauriApp(args.target, file), tauriEnv(work));
  const resized = await wd.call("POST", wd.s("/window/rect"), { width: args.w, height: args.h }).then(() => true, (e) => String(e));
  await wd.waitFor("Boolean(window.__excalBench && window.__excalBench.api)");
  await sleep(800);
  const info = { engine: "tauri", version: await wd.evalJs("navigator.userAgent"), resized,
    title: await wd.evalJs("document.title"), dmabufDisabled: process.env.WEBKIT_DISABLE_DMABUF_RENDERER ?? "(host default)" };
  return webdriverRunner(wd, info, {
    memory: () => treeMemory(childOf(wd.driverPid)),
    async close() { await wd.close(); return null; },
  });
}

async function drawRect(s, box, moves) {
  await s.key("r", "KeyR");
  await s.pointer("move", box.x0, box.y0, 0);
  await s.pointer("down", box.x0, box.y0, 1);
  const t0 = performance.now();
  for (let k = 1; k <= moves; k++) {
    const wait = t0 + k * VSYNC_MS - performance.now();
    if (wait > 1) await sleep(wait);
    await s.pointer("move", box.x0 + ((box.x1 - box.x0) * k) / moves, box.y0 + ((box.y1 - box.y0) * k) / moves, 1);
  }
  await s.pointer("up", box.x1, box.y1, 0);
}

/** Input to first frame committed after it, per input kind (Oxreact timeline). */
function inputLatency(timeline) {
  if (!timeline) return null;
  const frames = timeline.frames.filter((f) => f.rendered && f.submitNs && f.commitSequence != null);
  const out = {};
  for (const input of timeline.inputs) {
    const f = frames.find((x) => x.commitSequence > input.afterTick && x.submitNs >= input.receivedNs);
    if (!f) continue;
    (out[input.kind] ??= []).push((f.submitNs - input.receivedNs) / 1e6);
  }
  const rendered = timeline.frames.filter((f) => f.rendered && f.encodeEndNs);
  return {
    adapter: timeline.adapter,
    perKind: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, spread(v)])),
    renderThread: spread(rendered.map((f) => (f.encodeEndNs - f.latchNs) / 1e6)),
    submit: spread(rendered.filter((f) => f.submitNs).map((f) => (f.submitNs - f.encodeEndNs) / 1e6)),
    paint: spread(rendered.filter((f) => f.commitNs).map((f) => (f.commitNs - f.paintStartNs) / 1e6)),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "excal-rects-"));
  const sessions = { oxreact: oxreactSession, chromium: chromiumSession, webkit: webkitSession, tauri: tauriSession };
  const s = await sessions[args.runtime](args, work);
  const shots = [];
  let timeline = null;
  const result = { ...args, info: null };
  try {
    if (args.inject) result.injected = await s.eval(readFileSync(resolve(args.inject), "utf8"));
    result.viewport = await s.eval(`JSON.stringify({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio,
      canvas: (() => { const c = document.querySelector("canvas.excalidraw__canvas.static"); return [c.width, c.height]; })() })`);
    if ((args.runtime === "webkit" || args.runtime === "tauri") && !args.noLatency) result.latencyProbe = await s.eval(LATENCY_PROBE);
    if (args.raf) {
      await s.eval(`(() => { const t = (window.__rafTimes = []); const loop = (now) => { if (t.length < 20000) t.push(now); requestAnimationFrame(loop); };
        requestAnimationFrame(loop); return "true"; })()`);
    }
    for (let i = 0; i < args.count; i++) {
      await drawRect(s, slot(i, args), args.moves);
      await sleep(150);
      await s.idle();
      await sleep(250);
      if (args.shots !== "all" && i < args.count - 1) continue;
      const boxes = await s.eval(BOXES);
      const path = join(args.outDir, `shot-${String(i).padStart(3, "0")}.png`);
      const screen = checkPng(await s.screenshot(path), boxes, result.viewport.w);
      const canvas = await s.eval(PAGE_CHECK(boxes));
      shots.push({ i, rects: boxes.length, screen: screen.edges, canvas: canvas.edges });
    }
    if (args.raf) {
      const times = await s.eval(`JSON.stringify(window.__rafTimes)`);
      const gaps = times.slice(1).map((t, k) => t - times[k]);
      result.raf = { ...spread(gaps), over25: gaps.filter((g) => g > 25).length };
    }
    if (result.latencyProbe) result.pageLatency = latencySummary(await s.eval("__lat.take()"), spread);
    if (s.memory) result.memory = s.memory();
    // Deselect, then a fresh render of the same view (1 px scroll nudge and back).
    await s.key("Escape", "Escape");
    await sleep(300);
    await s.idle();
    const boxes = await s.eval(BOXES);
    const desel = join(args.outDir, "deselected.png");
    result.deselected = { screen: checkPng(await s.screenshot(desel), boxes, result.viewport.w).edges, canvas: (await s.eval(PAGE_CHECK(boxes))).edges };
    for (const d of [1, -1]) {
      await s.eval(`(() => { const api = window.__excalBench.api; const st = api.getAppState(); api.updateScene({ appState: { scrollX: st.scrollX + ${d} } }); return "true"; })()`);
      await sleep(300);
    }
    await s.idle();
    await sleep(300);
    const ref = join(args.outDir, "reference.png");
    result.reference = { screen: checkPng(await s.screenshot(ref), boxes, result.viewport.w).edges, canvas: (await s.eval(PAGE_CHECK(boxes))).edges };
    if (args.report) result.report = await s.eval(args.report);
  } finally {
    timeline = await s.close();
  }
  result.info = { ...(s.info ?? {}), lines: undefined, gpuLines: (s.info?.lines ?? []).filter((l) => /adapter|vulkan|gles|wgpu|error|panic|warn/i.test(l)).slice(0, 30) };
  result.shots = shots;
  // Summaries: a rectangle fails in a shot when any edge has under half its samples inked.
  const missing = (list) => list.reduce((n, e) => n + (ok(e) ? 0 : 1), 0);
  result.summary = {
    rects: args.count,
    newestMissingScreen: shots.filter((x) => !ok(x.screen.at(-1))).length,
    newestMissingCanvas: shots.filter((x) => !ok(x.canvas.at(-1))).length,
    shotsWithAnyMissingScreen: shots.filter((x) => missing(x.screen) > 0).length,
    shotsWithAnyMissingCanvas: shots.filter((x) => missing(x.canvas) > 0).length,
    shots: shots.length,
    finalMissingScreen: shots.length ? missing(shots.at(-1).screen) : null,
    deselectedMissingScreen: missing(result.deselected.screen),
    deselectedMissingCanvas: missing(result.deselected.canvas),
    referenceMissingScreen: missing(result.reference.screen),
    referenceMissingCanvas: missing(result.reference.canvas),
  };
  result.latency = inputLatency(timeline);
  writeFileSync(join(args.outDir, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ info: { ...result.info, gpuLines: undefined }, viewport: result.viewport, summary: result.summary, report: result.report, raf: result.raf,
    latency: result.latency, pageLatency: result.pageLatency, memory: result.memory && { rssMiB: result.memory.rssMiB, pssMiB: result.memory.pssMiB } }));
}

await main();
