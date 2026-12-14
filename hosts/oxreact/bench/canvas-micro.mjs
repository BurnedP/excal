// Prices Oxreact's Canvas 2D path without Excalidraw: bench/canvas-micro/
// redraws a full-window canvas from N per-element cached canvases, S times
// per frame, optionally with a second image-free canvas (I), driven by
// requestAnimationFrame (as Excalidraw with EXCALIDRAW_THROTTLE_RENDER) or
// by a 60 Hz timer (as Excalidraw without it, one redraw per wheel event).
// Oxreact: one small app per config (oxreact build on a prebuilt runtime,
// 1280x800 window like excal), OXREACT_FRAME_TIMELINE on, quit through
// test-control. Chromium: the same page over loopback.
//
//   bench/headless-mutter.sh node bench/canvas-micro.mjs oxreact <oxreact-app-runtime> [--out FILE]
//   bench/headless-mutter.sh node bench/canvas-micro.mjs chromium [--out FILE]
//
// <oxreact-app-runtime> is the runtime `npm run build:bench` compiled:
// target/oxreact-runtime/target/dist/oxreact-app-runtime.
// Configs: n in 0, 60, 600, 5000 with s=1 i=1; then n=600 with s=2 (two
// redraws per frame), with i=0 (no second canvas), and n=0 / n=600 with
// c=1 (clearRect before the opaque background fill), w = cached canvas
// width. MICRO_CONFIGS (JSON) overrides the list.
//
// Caveat (2026-12-14): on Oxreact 0.6.1 in the nested headless mutter, most
// runs of this canvas-only page stop getting frames and fail after 60 s
// (2 of 11 rAF runs finished; timer runs present nothing). See
// docs/upstream/oxreact-canvas-frame-pacing.md. Chromium runs are reliable.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, rpcClient, sleep } from "./harness.mjs";
import { CHROME_ARGS } from "./panzoom-drivers.mjs";
import { droppedFrames, spread } from "./panzoom-stats.mjs";

const MODES = ["raf", "timer"];

const here = dirname(fileURLToPath(import.meta.url));
const PAGE = readFileSync(join(here, "canvas-micro/index.html"), "utf8");
const CONFIGS = process.env.MICRO_CONFIGS ? JSON.parse(process.env.MICRO_CONFIGS) : [
  { n: 0, s: 1, i: 1 }, { n: 60, s: 1, i: 1 }, { n: 600, s: 1, i: 1 }, { n: 5000, s: 1, i: 1 },
  { n: 600, s: 2, i: 1 }, { n: 600, s: 1, i: 0 }, { n: 0, s: 1, i: 1, c: 1 }, { n: 600, s: 1, i: 1, c: 1 },
];
const query = (c, t) => `n=${c.n}&s=${c.s}&i=${c.i}&d=${c.d ?? 0}&c=${c.c ?? 0}&w=${c.w ?? 130}&t=${t}&frames=150`;

function summarize(micro, timeline) {
  const out = { t: micro.timer ? "timer" : "raf", n: micro.n, s: micro.s, i: micro.i, c: micro.c, w: micro.w, rafGap: spread(micro.gaps), dropped: droppedFrames(micro.gaps), js: spread(micro.js) };
  if (!timeline) return out;
  // Ticks after the page's 800 ms start delay, minus the first 10.
  const all = timeline.frames.slice(10, -2);
  const frames = all.filter((f) => f.rendered && f.submitNs);
  const ms = (ns) => ns / 1e6;
  const presents = frames.map((f) => ms(f.submitNs));
  const gaps = presents.slice(1).map((t, k) => t - presents[k]);
  return {
    ...out, ticks: all.length, renderedFrames: frames.length,
    present: spread(gaps), presentDropped: droppedFrames(gaps),
    render: spread(frames.map((f) => ms(f.encodeEndNs - f.latchNs))),
    renderAllTicks: spread(all.filter((f) => f.encodeEndNs).map((f) => ms(f.encodeEndNs - f.latchNs))),
  };
}

async function runOxreact(runtime, config, mode) {
  const work = mkdtempSync(join(tmpdir(), "excal-micro-"));
  const dir = join(work, "web");
  mkdirSync(dir);
  writeFileSync(join(dir, "index.html"), PAGE.replace("<script>", `<script>window.MICRO_QUERY = ${JSON.stringify(query(config, mode))};`));
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "canvas-micro", private: true }));
  writeFileSync(join(work, "oxreact.config.json"), JSON.stringify({
    name: "canvas-micro", window: { title: "canvas micro", width: 1280, height: 800 },
    distribution: { identifier: "dev.excal.bench.micro" },
  }));
  const app = join(work, "micro");
  execFileSync(join(here, "../node_modules/.bin/oxreact"), [
    "build", "--config", join(work, "oxreact.config.json"), "--skip-app-build", "--dist", dir,
    "--developer-hooks", "--no-installer", "--out", app, "--runtime", runtime,
  ], { cwd: work, stdio: "ignore" });
  const timelinePath = join(work, "timeline.json");
  const sock = join(work, "control.sock");
  const child = spawn(app, ["--test-control", sock], {
    env: { ...process.env, OXREACT_CONSOLE: "1", OXREACT_FRAME_TIMELINE: timelinePath, XDG_DATA_HOME: join(work, "data") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (c) => (text += c));
  const rpc = rpcClient(await connect(sock));
  const end = Date.now() + 60_000;
  while (!/MICRO \{/.test(text) && Date.now() < end) await sleep(100);
  const line = text.split("\n").find((l) => l.includes("MICRO {"));
  if (!line) throw new Error(`micro page did not finish:\n${text.slice(-2000)}`);
  await rpc("app.quit").catch(() => {});
  await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
  const micro = JSON.parse(line.slice(line.indexOf("{")));
  return summarize(micro, JSON.parse(readFileSync(timelinePath, "utf8")));
}

async function runChromium(mode, config, browser, port) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 765 } });
  const done = new Promise((r) => page.on("console", (m) => m.text().startsWith("MICRO {") && r(m.text())));
  await page.goto(`http://127.0.0.1:${port}/?${query(config, mode)}`);
  const line = await done;
  await page.close();
  return summarize(JSON.parse(line.slice(line.indexOf("{"))), null);
}

const [runtime, ...rest] = process.argv.slice(2);
const outIndex = rest.indexOf("--out");
const out = outIndex >= 0 ? rest[outIndex + 1] : null;
const results = [];
if (runtime === "oxreact") {
  const runtimePath = resolve(rest[0]);
  for (const mode of MODES) {
    for (const config of CONFIGS) {
      const r = await runOxreact(runtimePath, config, mode);
      console.error(JSON.stringify(r));
      results.push(r);
    }
  }
} else if (runtime === "chromium") {
  const { chromium } = await import("playwright-core");
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome-stable", headless: false, args: CHROME_ARGS });
  for (const mode of MODES) {
    for (const config of CONFIGS) {
      const r = await runChromium(mode, config, browser, server.address().port);
      console.error(JSON.stringify(r));
      results.push(r);
    }
  }
  await browser.close();
  server.close();
} else {
  console.error("usage: node bench/canvas-micro.mjs oxreact <oxreact-app-runtime> | chromium [--out FILE]");
  process.exit(1);
}
if (out) writeFileSync(out, JSON.stringify({ runtime, results }, null, 2) + "\n");
