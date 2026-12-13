// Startup, memory and second-launch checks of the bench build, launched the
// normal way (no test-control: single instance, system clipboard).
//
//   node bench/measure.mjs startup <binary> <fixture> [runs=3]
//   node bench/measure.mjs multi   <binary> <fixture> [runs=3]
//   node bench/measure.mjs launch  <binary> <fixture>
//
// startup: spawn -> first Excalidraw onChange carrying the scene (the
//   "EXCAL onchange-scene" marker of the bench shim), then VmRSS of the whole
//   process tree 2 s later. Same measure as hosts/oxreact/spike/bench.
// multi: one process, then two more launches of OTHER copies of the fixture
//   (a copy of an open file would only focus its window); RSS with 1 and 3.
// launch: second launch hands B to the running process (new window), a
//   launch of an already open file opens nothing, a relative path too.
// Works on copies in a temp dir. Prints counts and timings, never contents.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [mode, binaryArg, fixture, countArg] = process.argv.slice(2);
const binary = binaryArg && resolve(binaryArg);
if (!mode || !binaryArg || !fixture) {
  console.error("usage: node bench/measure.mjs startup|multi|launch <binary> <fixture> [n]");
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), "excal-measure-"));
// EXCAL_BENCH_DATA_HOME reuses a data dir (its localStorage holds the theme).
const env = { ...process.env, OXREACT_CONSOLE: "1", XDG_DATA_HOME: process.env.EXCAL_BENCH_DATA_HOME ?? join(work, "data") };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const MARKER = /EXCAL onchange-scene/;

function copyOf(name) {
  const path = join(work, name);
  copyFileSync(fixture, path);
  return path;
}

function statusKb(pid, field) {
  try {
    const line = readFileSync(`/proc/${pid}/status`, "utf8").split("\n").find((l) => l.startsWith(field));
    return line ? Number(line.split(/\s+/)[1]) : 0;
  } catch {
    return 0;
  }
}

function treeMemory(root) {
  const parents = new Map();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    } catch {
      // exited while scanning
    }
  }
  const tree = [root];
  for (let i = 0; i < tree.length; i++) for (const [pid, ppid] of parents) if (ppid === tree[i]) tree.push(pid);
  const rssKb = tree.reduce((sum, pid) => sum + statusKb(pid, "VmRSS:"), 0);
  return { pids: tree.length, rssMiB: +(rssKb / 1024).toFixed(1) };
}

function launch(args, cwd) {
  const t0 = performance.now();
  const child = spawn(binary, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  const onData = (chunk) => {
    for (const line of String(chunk).split("\n")) if (line.trim()) lines.push({ t: performance.now(), line });
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const waitFor = async (count, ms = 60_000) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const hits = lines.filter((l) => MARKER.test(l.line));
      if (hits.length >= count) return hits[count - 1];
      await sleep(10);
    }
    throw new Error(`timeout waiting for ${count} markers:\n${lines.slice(-15).map((l) => l.line).join("\n")}`);
  };
  const markers = () => lines.filter((l) => MARKER.test(l.line)).length;
  return { child, t0, waitFor, markers };
}

async function stop(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await Promise.race([exited, sleep(3000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await sleep(300);
}

/** A forwarded launch: returns its exit code and how long it ran. */
async function forward(args, cwd) {
  const t0 = performance.now();
  const child = spawn(binary, args, { env, cwd, stdio: "ignore" });
  const code = await new Promise((resolve) => child.once("exit", resolve));
  return { code, ms: Math.round(performance.now() - t0) };
}

async function startup(runs) {
  const file = copyOf("startup.excalidraw");
  const results = [];
  for (let i = 0; i < runs; i++) {
    const app = launch(["--", file]);
    const hit = await app.waitFor(1);
    const page = JSON.parse(hit.line.slice(hit.line.indexOf("{")));
    await sleep(2000);
    results.push({ run: i + 1, onChangeMs: Math.round(hit.t - app.t0), pageMs: page.ms, elements: page.elements, ...treeMemory(app.child.pid) });
    await stop(app.child);
  }
  return { mode: "startup", results, medianOnChangeMs: median(results.map((r) => r.onChangeMs)), medianRssMiB: median(results.map((r) => r.rssMiB)) };
}

async function multiOnce(run) {
  const files = [1, 2, 3].map((n) => copyOf(`multi-${run}-${n}.excalidraw`));
  const app = launch(["--", files[0]]);
  await app.waitFor(1);
  await sleep(2000);
  const one = treeMemory(app.child.pid);
  for (let i = 1; i < 3; i++) {
    await forward(["--", files[i]]);
    await app.waitFor(i + 1);
  }
  await sleep(2000);
  const three = treeMemory(app.child.pid);
  await stop(app.child);
  return { run, one, three };
}

async function multi(runs) {
  const results = [];
  for (let run = 1; run <= runs; run++) results.push(await multiOnce(run));
  return {
    mode: "multi", results,
    medianOneMiB: median(results.map((r) => r.one.rssMiB)),
    medianThreeMiB: median(results.map((r) => r.three.rssMiB)),
  };
}

async function launches() {
  const a = copyOf("a.excalidraw");
  const b = copyOf("b.excalidraw");
  const app = launch(["--", a]);
  await app.waitFor(1);
  const second = await forward(["--", b]);
  const opened = await app.waitFor(2, 15_000).then(() => true, () => false);
  const againA = await forward(["--", a]);
  const relativeB = await forward(["--", "./b.excalidraw"], work);
  await sleep(3000);
  const windowsLoaded = app.markers();
  const alive = app.child.exitCode === null;
  await stop(app.child);
  return {
    mode: "launch",
    secondLaunch: { ...second, openedWindow: opened },
    sameFileAgain: againA,
    relativePathOfOpenFile: relativeB,
    windowsLoaded,
    ok: alive && opened && second.code === 0 && againA.code === 0 && relativeB.code === 0 && windowsLoaded === 2,
  };
}

const n = Number(countArg ?? 3);
const report = mode === "multi" ? await multi(n) : mode === "launch" ? await launches() : await startup(n);
console.log(JSON.stringify(report, null, 2));
