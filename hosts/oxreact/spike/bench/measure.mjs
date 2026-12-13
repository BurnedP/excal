// Startup and memory harness for the built spike app.
//
//   node bench/measure.mjs startup <binary> <file> [runs=3]
//   node bench/measure.mjs multi   <binary> <file> [windows=3]
//
// startup: spawns a fresh process per run and times spawn -> the first
// Excalidraw onChange that carries the loaded scene ("onchange-scene", the
// measure the Tauri host uses) and spawn -> "EXCAL ready" (two animation
// frames after the scene is set). Then samples RSS of the whole process tree
// (runtime + crash monitor) and closes it.
// multi: one primary process, then extra launches that the single-instance
// primary turns into windows; samples RSS once all windows report ready.
// The page prints only counts and timings, never file contents.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

const [mode, binary, file, countArg] = process.argv.slice(2);
if (!mode || !binary || !file) {
  console.error("usage: node bench/measure.mjs startup|multi <binary> <file> [n]");
  process.exit(1);
}
const env = { ...process.env, OXREACT_CONSOLE: "1" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function statusKb(pid, field) {
  try {
    const line = readFileSync(`/proc/${pid}/status`, "utf8").split("\n").find((l) => l.startsWith(field));
    return line ? Number(line.split(/\s+/)[1]) : 0;
  } catch {
    return 0;
  }
}

function descendants(root) {
  const parents = new Map();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      parents.set(Number(entry), ppid);
    } catch {
      // Process exited while scanning.
    }
  }
  const tree = [root];
  for (let i = 0; i < tree.length; i++) {
    for (const [pid, ppid] of parents) if (ppid === tree[i]) tree.push(pid);
  }
  return tree;
}

function treeMemory(pid) {
  const pids = descendants(pid);
  const rssKb = pids.reduce((sum, p) => sum + statusKb(p, "VmRSS:"), 0);
  return { pids: pids.length, rssMiB: +(rssKb / 1024).toFixed(1), hwmMiB: +(statusKb(pid, "VmHWM:") / 1024).toFixed(1) };
}

function launch(args) {
  const child = spawn(binary, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  const waiters = [];
  const onData = (chunk) => {
    for (const line of String(chunk).split("\n")) {
      if (!line.trim()) continue;
      lines.push({ t: performance.now(), line });
      for (const w of waiters) w();
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const waitFor = (pattern, count, timeoutMs) =>
    new Promise((resolve, reject) => {
      const check = () => {
        const hits = lines.filter((l) => pattern.test(l.line));
        if (hits.length >= count) resolve(hits);
      };
      waiters.push(check);
      check();
      setTimeout(() => reject(new Error(`timeout waiting for ${pattern}; last lines:\n${lines.slice(-15).map((l) => l.line).join("\n")}`)), timeoutMs);
    });
  return { child, lines, waitFor };
}

async function stop(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, sleep(3000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await sleep(300);
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function startup(runs) {
  const results = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const app = launch(["--", file]);
    const [change] = await app.waitFor(/EXCAL onchange-scene/, 1, 60_000);
    // "ready" needs animation frames, which a locked screen withholds.
    const ready = (await app.waitFor(/EXCAL ready/, 1, 5_000).catch(() => [null]))[0];
    const onChangeMs = Math.round(change.t - t0);
    const wallMs = ready ? Math.round(ready.t - t0) : null;
    const page = JSON.parse(change.line.slice(change.line.indexOf("{")));
    await sleep(2000);
    const mem = treeMemory(app.child.pid);
    results.push({ run: i + 1, onChangeMs, readyMs: wallMs, pageOnChangeMs: page.ms, elements: page.elements, ...mem });
    await stop(app.child);
  }
  return { mode: "startup", results, medianOnChangeMs: median(results.map((r) => r.onChangeMs)), medianRssMiB: median(results.map((r) => r.rssMiB)) };
}

async function multi(windows) {
  const primary = launch(["--", file]);
  await primary.waitFor(/EXCAL onchange-scene/, 1, 60_000);
  await sleep(1500);
  const one = treeMemory(primary.child.pid);
  for (let i = 1; i < windows; i++) {
    const extra = spawn(binary, ["--", file], { env, stdio: "ignore" });
    await new Promise((resolve) => extra.once("exit", resolve));
    await primary.waitFor(/EXCAL onchange-scene/, i + 1, 60_000);
  }
  await sleep(2000);
  const all = treeMemory(primary.child.pid);
  await stop(primary.child);
  return { mode: "multi", windows, oneWindow: one, allWindows: all };
}

const n = Number(countArg ?? 3);
const report = mode === "multi" ? await multi(n) : await startup(n);
console.log(JSON.stringify(report, null, 2));
