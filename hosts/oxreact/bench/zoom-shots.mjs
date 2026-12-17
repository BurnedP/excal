// One screenshot of a view a zoom gesture settles on, for a pixel check of
// two runtime builds. One view per launch: retried screenshots in the
// headless mutter can return stale frames.
//
//   bench/headless-mutter.sh node bench/zoom-shots.mjs <binary> <fixture> <view> <out.png>
//   node bench/zoom-shots.mjs --compare <a.png> <b.png>
//
// Views: `z1` is 100 % after a short pan; `out` zooms out from 100 % to fit
// with Ctrl+wheel (60 events at 60 Hz) and waits for Excalidraw to redraw
// its element caches; `in` does that, then zooms back in to 100 %. The
// gesture is the one bench/zoomout.mjs times.
//
// --compare prints every channel difference, not only the large ones:
// pixels that differ, the largest difference, and how many differ by more
// than 1 and by more than 24.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sleep } from "./harness.mjs";
import { oxreactDriver, POINTER } from "./panzoom-drivers.mjs";
import { PROBE_SOURCE } from "./panzoom-probe.mjs";
import { decodePng } from "./png-diff.mjs";

const EVENTS = 60;
const VSYNC_MS = 1000 / 60;
const SETTLE_MS = 2000;

async function zoomTo(driver, target) {
  const { zoom } = await driver.eval("__pz.state()");
  const step = ((zoom - target) * 100) / EVENTS;
  const t0 = performance.now();
  for (let i = 0; i < EVENTS; i++) {
    const wait = t0 + i * VSYNC_MS - performance.now();
    if (wait > 0) await sleep(wait);
    await driver.wheel(0, step, true);
  }
  await sleep(SETTLE_MS);
  await driver.idle();
}

async function shoot(binary, fixture, view, out) {
  const work = mkdtempSync(join(tmpdir(), "excal-zoom-shot-"));
  const driver = await oxreactDriver({ binary: resolve(binary), fixture: resolve(fixture), work });
  try {
    const installed = await driver.eval(PROBE_SOURCE);
    if (!installed.installed) throw new Error("probe already installed");
    const start = await driver.eval("__pz.view(1)");
    await sleep(1500);
    await driver.idle();
    await driver.move(POINTER.x, POINTER.y);
    if (view === "z1") {
      for (let i = 0; i < 12; i++) {
        await driver.wheel(0, 25, false);
        await sleep(17);
      }
      await sleep(SETTLE_MS);
      await driver.idle();
    } else {
      await zoomTo(driver, Math.max(0.1, start.fitZoom));
      if (view === "in") await zoomTo(driver, 1);
    }
    await driver.screenshot(resolve(out));
  } finally {
    await driver.close();
  }
}

function compare(a, b) {
  const x = decodePng(readFileSync(a));
  const y = decodePng(readFileSync(b));
  if (x.width !== y.width || x.height !== y.height) return { sizeMismatch: [x.width, x.height, y.width, y.height] };
  let differing = 0, over1 = 0, over24 = 0, max = 0;
  for (let p = 0; p < x.width * x.height; p++) {
    let d = 0;
    for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(x.rgba[p * 4 + k] - y.rgba[p * 4 + k]));
    if (d > 0) differing += 1;
    if (d > 1) over1 += 1;
    if (d > 24) over24 += 1;
    max = Math.max(max, d);
  }
  return { pixels: x.width * x.height, differing, max, over1, over24 };
}

const args = process.argv.slice(2);
if (args[0] === "--compare") {
  console.log(JSON.stringify(compare(args[1], args[2])));
} else {
  const [binary, fixture, view, out] = args;
  if (!out || !["z1", "out", "in"].includes(view)) {
    console.error("usage: node bench/zoom-shots.mjs <binary> <fixture> <z1|out|in> <out.png>");
    process.exit(1);
  }
  await shoot(binary, fixture, view, out);
}
