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
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { start, sleep } from "./harness.mjs";
import { PROBE_SOURCE } from "./panzoom-probe.mjs";
const [binary, fixture, out, zoomList = "1,0.5,0.3,0.2,0.15,fit,1"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
process.env.XDG_DATA_HOME = join(out, "data");
process.env.OXREACT_FRAME_TIMELINE = join(out, "timeline.json");
const pmon = () => {
  const rows = execFileSync("nvidia-smi", ["pmon", "-c", "1", "-s", "m"], { encoding: "utf8" })
    .split("\n").filter((l) => !l.startsWith("#")).map((l) => l.trim().split(/\s+/));
  return rows.filter((r) => /^excal-bench/.test(r[5] ?? "")).reduce((t, r) => t + (Number(r[3]) || 0), 0);
};
/** comm, state, CPU ticks and kernel wait channel of every thread of the bench process. */
function threads() {
  const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
  return readdirSync("/proc").filter((pid) => /^\d+$/.test(pid) && /^excal-bench/.test(read(`/proc/${pid}/comm`)))
    .flatMap((pid) => readdirSync(`/proc/${pid}/task`).map((tid) => {
      const stat = read(`/proc/${pid}/task/${tid}/stat`);
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return { pid, tid, comm: read(`/proc/${pid}/task/${tid}/comm`), state: fields[0],
        ticks: Number(fields[11]) + Number(fields[12]), wchan: read(`/proc/${pid}/task/${tid}/wchan`) };
    }));
}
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
    const nextFrame = () => h.rpc("frame.nextPresented", {}, w).then(() => true, () => false);
    let presented = await nextFrame();
    if (!presented) {
      // The frame may have been presented before the request arrived: move
      // the view a little and require a frame for that.
      await h.evalJs(`__pz.view(${JSON.stringify(Number((view.zoom * 1.02).toFixed(4)))})`, w);
      presented = await nextFrame();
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
      const first = threads();
      await sleep(5000);
      const second = threads();
      const alive = second.length > 0;
      const report = second.map((t) => ({ ...t, cpuTicks5s: t.ticks - (first.find((f) => f.tid === t.tid)?.ticks ?? t.ticks) }));
      writeFileSync(join(out, "stall-threads.json"), JSON.stringify(report, null, 2));
      const page = await h.evalJs("JSON.stringify([document.visibilityState, document.hasFocus()])", w).catch((e) => `eval failed: ${e.message}`);
      writeFileSync(join(out, "stall-page.json"), JSON.stringify(page));
      // Does input wake it? A pointer move reaches the render thread as input.
      await h.pointer("move", 640, 400, 0, w).catch(() => {});
      const revived = await nextFrame();
      console.log(`STALLED at zoom ${step.zoom} alive=${alive} page=${page} revivedByPointer=${revived}`);
      for (const t of report) console.log(`  ${t.tid} ${t.comm} ${t.state} ${t.wchan} cpu5s=${t.cpuTicks5s}`);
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
