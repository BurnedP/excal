// Summarize a V8 CPU profile (Profiler.stop result, the same format from
// Oxreact's inspector and from Chromium's CDP) into self time per function
// and inclusive time of the functions that matter for a viewport change.
// Function names survive because the profile build is not minified
// (EXCAL_BENCH_MINIFY=0, see vite.bench.config.ts).

/** Inclusive time is counted once per sample even when a function recurses. */
export const KEY_FUNCTIONS = [
  "_renderStaticScene", // Excalidraw's static canvas pass, the whole redraw
  "renderElement", // one element: cache lookup and drawImage
  "generateElementWithCanvas", // build or rebuild an element's cached canvas
  "drawElementOnCanvas", // roughjs draw into an element canvas (cache miss)
  "getRenderableElements", // visibility culling over every element
  "drawImage", // Canvas 2D drawImage as the runtime implements it
  "performWorkOnRootViaSchedulerTask", // React render + commit from the scheduler
  "commitRoot", // React commit (layout effects, refs)
  "flushPassiveEffects", // React passive effects (useEffect)
  "handle", // Excalidraw AppWheel.handle (the wheel listener)
  "componentDidUpdate", // Excalidraw App.componentDidUpdate, calls onChange
  "handleExcalidrawChange", // app/ onChange handler
  "getSelectionColor", // getComputedStyle on every interactive render
  "getComputedStyle", // style read; forces a layout on Oxreact after DOM changes
  "_renderInteractiveScene", // selection, handles, scrollbars
  "getBudget", // toolbar RegionCluster measure in a layout effect
];

function index(profile) {
  const byId = new Map();
  const parent = new Map();
  for (const node of profile.nodes) {
    byId.set(node.id, node);
    for (const child of node.children ?? []) parent.set(child, node.id);
  }
  return { byId, parent };
}

function sampleTimes(profile) {
  const deltas = profile.timeDeltas ?? [];
  // timeDeltas[i] is the time before sample i; charge it to the sample, as DevTools does.
  return profile.samples.map((id, i) => ({ id, us: deltas[i + 1] ?? 0 }));
}

const label = (node) => {
  const f = node.callFrame;
  const name = f.functionName || "(anonymous)";
  const url = f.url ? f.url.replace(/^.*\//, "") : "";
  return url ? `${name} ${url}:${f.lineNumber + 1}` : name;
};

/** Total, idle-free busy time, top self-time functions and key inclusive times, in ms. */
export function summarizeProfile(profile, top = 25) {
  const { byId, parent } = index(profile);
  const self = new Map();
  const inclusive = new Map(KEY_FUNCTIONS.map((name) => [name, 0]));
  const byUrl = new Map();
  let total = 0;
  let idle = 0;
  for (const { id, us } of sampleTimes(profile)) {
    const node = byId.get(id);
    if (!node) continue;
    total += us;
    const name = node.callFrame.functionName;
    if (name === "(idle)") {
      idle += us;
      continue;
    }
    self.set(label(node), (self.get(label(node)) ?? 0) + us);
    const url = node.callFrame.url ? node.callFrame.url.replace(/^.*\//, "") : name || "(native)";
    byUrl.set(url, (byUrl.get(url) ?? 0) + us);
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
  const ranked = (map) => [...map].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => [k, ms(v)]);
  return {
    totalMs: ms(total),
    busyMs: ms(total - idle),
    selfTop: ranked(self),
    selfByScript: ranked(byUrl),
    inclusive: Object.fromEntries([...inclusive].map(([k, v]) => [k, ms(v)])),
  };
}
