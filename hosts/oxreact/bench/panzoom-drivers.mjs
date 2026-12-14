// The two runtimes the pan/zoom bench drives with the same calls:
//   eval(js) -> parsed JSON, wheel(dx, dy, ctrl), move(x, y), idle(),
//   profiler.send(method, params) (only with a profile port), close(),
//   key(key, code, modifiers), pointer(kind, x, y, buttons), screenshot(path).
// Oxreact: the bench build through test-control (harness.mjs), injected
// input, OXREACT_FRAME_TIMELINE on. Chromium: the same web build served over
// loopback, system Chrome through playwright-core, input through CDP
// Input.dispatchMouseEvent. Both run inside bench/headless-mutter.sh.
// Environment, for HiDPI and A/B runs without a rebuild:
//   EXCAL_BENCH_PACK=FILE  Oxreact runs this .oxpak instead of its own pack
//   EXCAL_BENCH_DSF=N      Chromium deviceScaleFactor (Oxreact takes the
//                          compositor's scale), default 1
import { copyFileSync, createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import { extname, join, normalize } from "node:path";
import { CTRL, sleep, start } from "./harness.mjs";

export const POINTER = { x: 640, y: 400 };

/** Minimal JSON-over-WebSocket client for a V8 inspector target. */
async function inspector(base) {
  const targets = await (await fetch(`${base}/json/list`)).json();
  if (!targets[0]?.webSocketDebuggerUrl) throw new Error(`no inspector target at ${base}`);
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("inspector websocket failed"));
  });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  };
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      }),
    close: () => ws.close(),
  };
}

async function waitFile(path, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end && !existsSync(path)) await sleep(50);
  if (!existsSync(path)) throw new Error(`timeline not written: ${path}`);
}

export async function oxreactDriver({ binary, fixture, work, profilePort, journal }) {
  process.env.XDG_DATA_HOME = join(work, "data");
  const timelinePath = join(work, "timeline.json");
  process.env.OXREACT_FRAME_TIMELINE = timelinePath;
  const file = join(work, "scene.excalidraw");
  copyFileSync(fixture, file);
  const extra = [
    ...(process.env.EXCAL_BENCH_PACK ? [process.env.EXCAL_BENCH_PACK] : []),
    ...(profilePort ? [`--inspect=127.0.0.1:${profilePort}`] : []),
    ...(journal ? ["--record-journal", journal] : []),
  ];
  const h = await start(binary, file, work, "panzoom", extra);
  await h.waitLine(/EXCAL onchange-scene/, 1, 60_000);
  const w = (await h.windows())[0].windowId;
  await h.idle(w);
  const profiler = profilePort ? await inspector(`http://127.0.0.1:${profilePort}`) : null;
  const adapter = h.lines.find((l) => /selected .* adapter/.test(l)) ?? null;
  return {
    name: "oxreact",
    info: { adapter },
    eval: async (js) => JSON.parse(await h.evalJs(js, w)),
    wheel: (dx, dy, ctrl) => h.rpc("input.wheel", { ...POINTER, dx, dy, modifiers: ctrl ? CTRL : 0 }, w),
    move: (x, y) => h.pointer("move", x, y, 0, w),
    key: (key, code, modifiers = 0) => h.key(key, code, modifiers, w),
    pointer: (kind, x, y, buttons) => h.pointer(kind, x, y, buttons, w),
    screenshot: (path) => h.rpc("frame.screenshot", { path }, w),
    rpc: (method, params = {}, windowId = w) => h.rpc(method, params, windowId),
    idle: () => h.rpc("frame.nextPresented", {}, w).catch(() => {}),
    profiler,
    async close() {
      profiler?.close();
      await h.finish(15_000);
      await waitFile(timelinePath);
      return { timeline: JSON.parse(readFileSync(timelinePath, "utf8")) };
    },
  };
}

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".excalidraw": "application/json", ".woff2": "font/woff2", ".ttf": "font/ttf", ".png": "image/png",
  ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

/** Static server for the built web dir; /fixtures/scene.excalidraw is the fixture. */
function serve(webDir, fixture) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    let path = url.pathname === "/fixtures/scene.excalidraw" ? fixture : join(webDir, normalize(url.pathname));
    if (path !== fixture && (!path.startsWith(webDir) || !existsSync(path) || statSync(path).isDirectory())) {
      path = join(webDir, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    createReadStream(path).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

export const CHROME_ARGS = [
  "--ozone-platform=wayland",
  "--ignore-gpu-blocklist",
  "--enable-gpu-rasterization",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--window-size=1280,800",
];

async function gpuInfo(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send("SystemInfo.getInfo");
  const device = gpu.devices.find((d) => d.active) ?? gpu.devices[0];
  const keep = ["2d_canvas", "gpu_compositing", "rasterization", "webgl", "vulkan", "skia_graphite"];
  return {
    device: device ? `${device.vendorString} ${device.deviceString} ${device.driverVersion}`.trim() : null,
    featureStatus: Object.fromEntries(keep.filter((k) => k in gpu.featureStatus).map((k) => [k, gpu.featureStatus[k]])),
  };
}

export async function chromiumDriver({ webDir, fixture, chrome }) {
  const { chromium } = await import("playwright-core");
  const server = await serve(webDir, fixture);
  const browser = await chromium.launch({ executablePath: chrome, headless: false, args: CHROME_ARGS });
  const context = await browser.newContext({ viewport: { width: 1280, height: 765 },
    deviceScaleFactor: Number(process.env.EXCAL_BENCH_DSF ?? 1) });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/?file=/fixtures/scene.excalidraw`);
  await page.waitForFunction(() => window.__excalBench?.api?.getSceneElements().length > 0, null, { timeout: 60_000 });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
  const cdp = await context.newCDPSession(page);
  const info = { ...(await gpuInfo(browser)), version: browser.version() };
  return {
    name: "chromium",
    info,
    eval: async (js) => JSON.parse(await page.evaluate(js)),
    wheel: (dx, dy, ctrl) =>
      cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...POINTER, deltaX: dx, deltaY: dy, modifiers: ctrl ? 2 : 0 }),
    move: (x, y) => cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }),
    key: (key, code, modifiers = 0) => page.keyboard.press(modifiers & 2 ? `Control+${key}` : key),
    pointer: (kind, x, y, buttons) =>
      cdp.send("Input.dispatchMouseEvent", {
        type: { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[kind],
        x, y, button: kind === "move" && !buttons ? "none" : "left", buttons, clickCount: kind === "move" ? 0 : 1,
      }),
    screenshot: (path) => page.screenshot({ path }),
    idle: () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))),
    profiler: { send: (method, params) => cdp.send(method, params) },
    async close() {
      await browser.close();
      server.close();
      return {};
    },
  };
}
