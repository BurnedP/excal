// Merge panzoom.mjs --out files of the same fixture and zooms into one
// report with medians over every run. Lets a batch run one session per
// launch and retry a launch that froze (README, "Known limits") without
// losing the sessions that finished.
//   node bench/panzoom-merge.mjs <out.json> <result.json>...
import { readFileSync, writeFileSync } from "node:fs";
import { medianOf } from "./panzoom-stats.mjs";

const [out, ...inputs] = process.argv.slice(2);
if (!out || inputs.length === 0) {
  console.error("usage: node bench/panzoom-merge.mjs <out.json> <result.json>...");
  process.exit(1);
}
const reports = inputs.map((f) => JSON.parse(readFileSync(f, "utf8")));
const all = reports.flatMap((r) => r.all).map((run, i) => ({ ...run, run: i + 1 }));
const shape = (run) => run.bursts.map((b) => `${b.gesture}@${b.zoom}`).join(",");
if (new Set(all.map(shape)).size !== 1) throw new Error("runs measured different bursts");
const pick = (i, key) => {
  const values = all.map((r) => r.bursts[i][key]).filter((v) => v && !v.error);
  return values.length ? medianOf(values) : undefined;
};
const medians = all[0].bursts.map((b, i) => ({
  gesture: b.gesture,
  zoom: b.zoom,
  visible: b.visible,
  page: pick(i, "page"),
  timeline: pick(i, "timeline"),
  split: pick(i, "split"),
}));
writeFileSync(out, JSON.stringify({ ...reports[0], runs: all.length, medians, all }, null, 2) + "\n");
console.log(`${out}: ${all.length} runs`);
