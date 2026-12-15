// GPU memory while zooming: sets each zoom level through the editor API and
// records whether a new frame was presented, the process's VRAM (nvidia-smi
// pmon), and, on a runtime that answers test control's memory.sample (our
// Oxreact fork), the allocator's allocated and reserved bytes and the canvas
// budget's resident, evicted and host bytes. Stops at the first level that
// presents no frame (STALLED). Writes steps.json, stderr.txt and final.png.
//
//   bench/headless-mutter.sh node bench/vram-zoom.mjs dist/excal-bench-forked \
//     ../../bench/fixtures/synthetic-663.excalidraw /tmp/vram-663 [1,0.5,0.3,0.2,0.15,fit,1]
//
// NVIDIA only (nvidia-smi). STALL_HOLD_MS keeps a stalled process open for
// inspection.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, sleep } from "./harness.mjs";
import { PROBE_SOURCE } from "./panzoom-probe.mjs";
const [binary, fixture, out, zoomList = "1,0.5,0.3,0.2,0.15,fit,1"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
process.env.XDG_DATA_HOME = join(out, "data");
const pmon = () => {
  const rows = execFileSync("nvidia-smi", ["pmon", "-c", "1", "-s", "m"], { encoding: "utf8" })
    .split("\n").filter((l) => !l.startsWith("#")).map((l) => l.trim().split(/\s+/));
  return rows.filter((r) => /^excal-bench/.test(r[5] ?? "")).reduce((t, r) => t + (Number(r[3]) || 0), 0);
};
const MiB = (b) => (b == null ? null : Math.round(b / 2 ** 20));
const file = join(out, "scene.excalidraw");
copyFileSync(fixture, file);
const h = await start(binary, file, out, "vram");
const steps = [];
const dump = () => writeFileSync(join(out, "stderr.txt"), h.lines.join("\n") + "\n");
try {
  await h.waitLine(/EXCAL onchange-scene/, 1, 60_000);
  const w = (await h.windows())[0].windowId;
  await h.evalJs(PROBE_SOURCE, w);
  for (const z of zoomList.split(",")) {
    const zoom = z === "fit" ? "fit" : Number(z);
    const view = JSON.parse(await h.evalJs(`__pz.view(${JSON.stringify(zoom)})`, w));
    let presented = true;
    for (let i = 0; i < 1; i++) {
      presented = await h.rpc("frame.nextPresented", {}, w).then(() => true, () => false);
      if (!presented) break;
    }
    await sleep(2000);
    const s = await h.rpc("memory.sample", {}, w).catch(() => ({ gpu: { canvas: {} } }));
    const c = s.gpu.canvas;
    const step = {
      zoom: Number(view.zoom.toFixed(3)), presented, processVramMiB: pmon(),
      allocatedMiB: MiB(s.gpu.allocatedBytes), reservedMiB: MiB(s.gpu.reservedBytes),
      canvasResidentMiB: MiB(c.residentBytes), canvasBudgetMiB: MiB(c.budgetBytes),
      evicted: c.evicted, hostMiB: MiB(c.hostBytes), blank: c.blank,
      v8HeapMiB: MiB(s.v8?.usedHeapSize ?? s.v8?.used_heap_size),
      topLabels: Object.entries(s.gpu.allocationsByLabel ?? {}).sort((a, b) => (b[1].bytes ?? b[1]) - (a[1].bytes ?? a[1])).slice(0, 4),
    };
    steps.push(step);
    console.log(JSON.stringify(step));
    if (!presented) {
      console.log("STALLED");
      await sleep(Number(process.env.STALL_HOLD_MS ?? 0));
      break;
    }
  }
  await h.rpc("frame.screenshot", { path: join(out, "final.png") }, w);
  console.log("DONE alive");
} catch (error) {
  console.log(`FAILED ${error.message.split("\n")[0]}`);
} finally {
  writeFileSync(join(out, "steps.json"), JSON.stringify(steps, null, 2));
  dump();
  await h.finish(5_000);
}
