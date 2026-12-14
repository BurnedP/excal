// Markdown tables from panzoom.mjs --out files (medians over runs).
//   node bench/panzoom-report.mjs <result.json>...
import { readFileSync } from "node:fs";

const fmt = (x) => (x === null || x === undefined ? "-" : String(x));
const zoomLabel = (z) => (typeof z === "number" ? `${Math.round(z * 1000) / 10} %` : String(z));

function cadenceTable(reports) {
  const rows = [
    "| Runtime | Throttle | Fixture | Gesture | Zoom | Drawn (blits) | Frame gap p50 / p95 / max (ms) | Dropped of 120 | Static render JS p50 (ms) | Renders |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of reports) {
    for (const m of r.medians) {
      const p = m.page;
      rows.push(`| ${r.runtime} | ${r.throttled ? "on" : "off"} | ${r.fixture.replace(/\.excalidraw$/, "")} | ${m.gesture} | ${zoomLabel(m.zoom)} | ${fmt(p.draws?.p50)} | ${fmt(p.rafGap?.p50)} / ${fmt(p.rafGap?.p95)} / ${fmt(p.rafGap?.max)} | ${fmt(p.dropped)} | ${fmt(p.renderMs?.p50)} | ${fmt(p.renders)} |`);
    }
  }
  return rows.join("\n");
}

function splitTable(reports) {
  const rows = [
    "| Throttle | Fixture | Gesture | Zoom | Frames shown / ticks | Present gap p50 / p95 / max (ms) | Dropped | Stale ticks | Doc wait p50 | Paint p50 | Render thread p50 / p95 | Stale tick render p50 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of reports.filter((x) => x.runtime === "oxreact")) {
    for (const m of r.medians) {
      const t = m.timeline;
      if (!t || t.error) continue;
      rows.push(`| ${r.throttled ? "on" : "off"} | ${r.fixture.replace(/\.excalidraw$/, "")} | ${m.gesture} | ${zoomLabel(m.zoom)} | ${fmt(t.frames)} / ${fmt(t.ticks)} | ${fmt(t.present?.p50)} / ${fmt(t.present?.p95)} / ${fmt(t.present?.max)} | ${fmt(t.dropped)} | ${fmt(t.stale)} | ${fmt(t.docWait?.p50)} | ${fmt(t.paint?.p50)} | ${fmt(t.render?.p50)} / ${fmt(t.render?.p95)} | ${fmt(t.staleRender?.p50)} |`);
    }
  }
  return rows.join("\n");
}

const reports = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, "utf8")));
console.log(`### Page cadence (all runtimes)\n\n${cadenceTable(reports)}\n\n### Oxreact frame split\n\n${splitTable(reports)}`);
