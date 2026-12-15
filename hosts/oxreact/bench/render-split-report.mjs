// Markdown tables of the render-thread split from panzoom.mjs --out files
// recorded with OXREACT_RENDER_TIMING (medians over runs).
//   node bench/render-split-report.mjs <result.json>...
// Stage times are ms per presented frame, p50 / p95. In a sync run only the
// GPU columns (velloGpu, windowGpu, presentGpu) mean anything.
import { readFileSync } from "node:fs";

const fmt = (x) => (x === null || x === undefined ? "-" : String(x));
const pp = (s) => (s ? `${fmt(s.p50)} / ${fmt(s.p95)}` : "-");
const zoomLabel = (z) => (typeof z === "number" ? `${Math.round(z * 1000) / 10} %` : String(z));
const label = (r, m) => `${r.label ?? r.fixture.replace(/\.excalidraw$/, "")} | ${m.gesture} | ${zoomLabel(m.zoom)}`;

const STAGE_COLUMNS = [
  ["renderThread", "Render thread"], ["latch", "Latch"], ["canvas", "Canvas replay"], ["vello", "Vello CPU"],
  ["alloc", "Texture alloc"], ["replay", "Replay other"], ["upload", "Uploads"], ["retire", "Retire"],
  ["encode", "Window encode"], ["prepare", "Prepare"], ["paths", "Path atlas"], ["windowWait", "Wait prev frame"],
  ["present", "Present"], ["acquire", "Acquire"],
];
const GPU_COLUMNS = [["velloGpu", "Vello GPU"], ["pathsGpu", "Path atlas GPU"], ["windowGpu", "Window GPU"], ["presentGpu", "Blit GPU"]];

function table(reports, columns, title) {
  const head = `| Run | Fixture | Gesture | Zoom | fps | ${columns.map(([, n]) => n).join(" | ")} |`;
  const rows = [head, `| ${"--- | ".repeat(columns.length + 4)}`.trimEnd()];
  for (const r of reports) {
    for (const m of r.medians) {
      if (!m.split || m.split.error) continue;
      const st = m.split.stages;
      rows.push(`| ${r.mode ?? "-"} | ${label(r, m)} | ${fmt(m.split.fps)} | ${columns.map(([k]) => pp(st[k])).join(" | ")} |`);
    }
  }
  return `### ${title}\n\n${rows.join("\n")}`;
}

function countTable(reports) {
  const rows = [
    "| Run | Fixture | Gesture | Zoom | Canvases / frame | Empty | Rasters | Raster MPx | drawImage | Image MPx | Uploads KB | Window canvas ms (Vello CPU) | Element canvases / frame, ms each | Stale ticks | Images dropped (burst) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of reports) {
    for (const m of r.medians) {
      const s = m.split;
      if (!s || s.error) continue;
      const c = s.counts;
      const mpx = (x) => (x ? (x.p50 / 1e6).toFixed(2) : "-");
      const w = s.windowCanvases;
      const e = s.elementCanvases;
      rows.push(`| ${r.mode ?? "-"} | ${label(r, m)} | ${fmt(c.canvases.p50)} | ${fmt(c.emptyCanvases.p50)} | ${fmt(c.rasters.p50)} | ${mpx(c.rasterPixels)} | ${fmt(c.drawImages.p50)} | ${mpx(c.imagePixels)} | ${c.uploadBytes ? (c.uploadBytes.p50 / 1024).toFixed(0) : "-"} | ${pp(w.us)} (${fmt(w.vello.p50)}) | ${fmt(e.perFrame)}, ${fmt(e.us.p50)} | ${fmt(s.stale)} | ${fmt(s.totals?.droppedImages)} |`);
    }
  }
  return `### Canvas work per presented frame (p50)\n\n${rows.join("\n")}`;
}

const reports = process.argv.slice(2).map((f) => {
  const r = JSON.parse(readFileSync(f, "utf8"));
  return { ...r, mode: r.renderTiming ?? null };
});
console.log([
  table(reports, STAGE_COLUMNS, "Render thread, CPU clocks (ms, p50 / p95)"),
  table(reports, GPU_COLUMNS, "GPU (sync runs only; ms, p50 / p95)"),
  countTable(reports),
].join("\n\n"));
