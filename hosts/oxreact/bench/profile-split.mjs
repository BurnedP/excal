// Split the longest task of a V8 CPU profile (a zoom settle, from
// zoomout.mjs --profile) into page code, Oxreact runtime JS and native
// bindings, with the top self-time functions and the inclusive time of the
// Excalidraw functions that regenerate element canvases.
//
//   node bench/profile-split.mjs <file.cpuprofile> [more...] [--json]
//
// A task is a run of samples with no idle gap over 1 ms. Buckets by script:
//   page     the app bundle (React, Excalidraw, app/), http://... urls
//   runtime  Oxreact's own JS, oxreact-runtime:///<file>.js, per file
//   native   a frame with no url whose caller is runtime JS (a binding),
//            charged to "native<-<file>"
//   gc, program, other  V8's own (garbage collector), (program), the rest
// Inclusive times count a sample once per function, also when it recurses.
import { readFileSync } from "node:fs";

export const KEY_INCLUSIVE = [
  "_renderStaticScene",
  "renderElement",
  "generateElementWithCanvas",
  "generateElementCanvas",
  "drawElementOnCanvas",
  "generateElementShape",
  "_generateElementShape",
  "ShapeCache.generateElementShape",
  "draw", // roughjs RoughCanvas.draw
  "drawImage",
  "getContext",
  "createElement",
  "commitRoot",
];

const IDLE_GAP_US = 1000;

function index(profile) {
  const byId = new Map();
  const parent = new Map();
  for (const node of profile.nodes) {
    byId.set(node.id, node);
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  return { byId, parent };
}

const file = (url) => url.replace(/^.*\//, "");

/** Bucket of one sampled node: page, runtime file, native binding, V8 internals. */
export function bucketOf(node, byId, parent) {
  const { functionName, url } = node.callFrame;
  if (functionName === "(garbage collector)") return "gc";
  if (functionName === "(program)") return "program";
  if (url.startsWith("oxreact-runtime:")) return `runtime:${file(url)}`;
  if (url) return "page";
  const up = byId.get(parent.get(node.id));
  if (up?.callFrame.url.startsWith("oxreact-runtime:")) return `native<-${file(up.callFrame.url)}`;
  if (up?.callFrame.url) return "native<-page";
  return "other";
}

/** Samples as { id, t (us from start), us (duration) }; idle samples kept. */
function samples(profile) {
  const deltas = profile.timeDeltas ?? [];
  let t = 0;
  return profile.samples.map((id, i) => {
    t += deltas[i] ?? 0;
    return { id, t, us: deltas[i + 1] ?? 0 };
  });
}

/** Busy tasks: runs of non-idle samples split at idle gaps over 1 ms. */
export function tasks(profile) {
  const { byId } = index(profile);
  const out = [];
  let cur = null;
  let idleUs = 0;
  for (const s of samples(profile)) {
    const idle = byId.get(s.id)?.callFrame.functionName === "(idle)";
    if (idle) {
      idleUs += s.us;
      if (cur && idleUs > IDLE_GAP_US) {
        out.push(cur);
        cur = null;
      }
      continue;
    }
    idleUs = 0;
    if (!cur) cur = { startUs: s.t, endUs: s.t, samples: [] };
    cur.samples.push(s);
    cur.endUs = s.t + s.us;
  }
  if (cur) out.push(cur);
  return out;
}

const label = (n) => {
  const f = n.callFrame;
  return `${f.functionName || "(anonymous)"} ${f.url ? `${file(f.url)}:${f.lineNumber + 1}` : ""}`.trim();
};

/** Self time by bucket and function, inclusive key functions, in ms. */
export function splitTask(profile, task, top = 30) {
  const { byId, parent } = index(profile);
  const buckets = new Map();
  const self = new Map();
  const inclusive = new Map(KEY_INCLUSIVE.map((k) => [k, 0]));
  let busy = 0;
  for (const { id, us } of task.samples) {
    const node = byId.get(id);
    busy += us;
    const b = bucketOf(node, byId, parent);
    buckets.set(b, (buckets.get(b) ?? 0) + us);
    const l = `${label(node)} [${b}]`;
    self.set(l, (self.get(l) ?? 0) + us);
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const fn = byId.get(at).callFrame.functionName;
      if (inclusive.has(fn) && !seen.has(fn)) {
        seen.add(fn);
        inclusive.set(fn, inclusive.get(fn) + us);
      }
    }
  }
  const ms = (us) => +(us / 1000).toFixed(1);
  const ranked = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, ms(v)]);
  return {
    wallMs: ms(task.endUs - task.startUs),
    busyMs: ms(busy),
    buckets: ranked(buckets, 40),
    selfTop: ranked(self, top),
    inclusive: Object.fromEntries([...inclusive].filter(([, v]) => v > 0).map(([k, v]) => [k, ms(v)])),
  };
}

/** The longest task of a profile, split. */
export function longestTaskSplit(profile, top) {
  const all = tasks(profile);
  if (all.length === 0) return null;
  const longest = all.reduce((a, b) => (b.endUs - b.startUs > a.endUs - a.startUs ? b : a));
  return splitTask(profile, longest, top);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  for (const path of args.filter((a) => a !== "--json")) {
    const result = longestTaskSplit(JSON.parse(readFileSync(path, "utf8")));
    if (json) {
      console.log(JSON.stringify({ path: file(path), ...result }));
      continue;
    }
    console.log(`\n== ${path}: longest task ${result.wallMs} ms wall, ${result.busyMs} ms busy`);
    console.log("buckets:", result.buckets.map(([k, v]) => `${k} ${v}`).join(", "));
    console.log("inclusive:", JSON.stringify(result.inclusive));
    for (const [k, v] of result.selfTop) console.log(`  ${String(v).padStart(7)}  ${k}`);
  }
}
