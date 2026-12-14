// WebKitGTK through WebKitWebDriver (W3C WebDriver over loopback HTTP), for
// two targets with the same calls:
//   - MiniBrowser on the web build served over loopback (the engine alone);
//   - the Tauri host binary (hosts/tauri, excal-tauri), the app itself. wry
//     allows automation when TAURI_WEBVIEW_AUTOMATION=true, which is what
//     tauri-driver sets; WebKitWebDriver then starts the binary itself and
//     attaches to its webview. Nothing goes through the desktop's input.
// Run inside bench/headless-mutter.sh: the browser opens on its display.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { sleep } from "./harness.mjs";

export const WEBKIT_KEYS = { Escape: "", Control: "" };

/** Capabilities that start MiniBrowser (WebKitGTK alone). */
export const miniBrowser = () => ({
  browserName: "MiniBrowser",
  "webkitgtk:browserOptions": { binary: "/usr/lib/webkit2gtk-4.1/MiniBrowser", args: ["--automation"] },
});

/** Capabilities that start the Tauri host on `file` (passed after `--`, like the .desktop line). */
export const tauriApp = (binary, file) => ({
  "webkitgtk:browserOptions": { binary, args: file ? ["--", file] : [] },
});

/**
 * Start WebKitWebDriver and one session. `env` is added to the driver's
 * environment, which the browser inherits.
 */
export async function webdriver(capabilities, env = {}) {
  const port = 4400 + (process.pid % 500);
  const driver = spawn("WebKitWebDriver", [`--port=${port}`], {
    stdio: "ignore",
    env: { ...process.env, ...env },
  });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${JSON.stringify(json.value)}`);
    return json.value;
  };
  let session = null;
  for (let i = 0; i < 100 && !session; i++) {
    try {
      session = await call("POST", "/session", { capabilities: { alwaysMatch: capabilities } });
    } catch (error) {
      if (!/fetch failed|ECONNREFUSED/.test(String(error.cause ?? error))) {
        driver.kill();
        throw error;
      }
      await sleep(100);
    }
  }
  if (!session) {
    driver.kill();
    throw new Error("WebKitWebDriver did not answer");
  }
  const s = (path) => `/session/${session.sessionId}${path}`;
  const evalJs = (js) => call("POST", s("/execute/sync"), { script: `return (${js});`, args: [] });
  return {
    driverPid: driver.pid,
    call,
    s,
    evalJs,
    /** Parsed JSON from an expression that returns a JSON string. */
    eval: async (js) => JSON.parse(await evalJs(js)),
    actions: (list) => call("POST", s("/actions"), { actions: list }),
    screenshot: async (path) => {
      const buffer = Buffer.from(await call("GET", s("/screenshot")), "base64");
      if (path) writeFileSync(path, buffer);
      return buffer;
    },
    idle: () =>
      call("POST", s("/execute/async"), {
        script: "const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(done));",
        args: [],
      }),
    async waitFor(js, ms = 60_000) {
      const end = Date.now() + ms;
      while (!(await evalJs(js).catch(() => false))) {
        if (Date.now() > end) throw new Error(`timeout waiting for ${js}`);
        await sleep(100);
      }
    },
    async close() {
      await call("DELETE", s("")).catch(() => {});
      for (let i = 0; i < 40 && driver.exitCode === null; i++) {
        if (i === 10) driver.kill();
        await sleep(50);
      }
    },
  };
}

/** Pointer action (viewport CSS px) for the "mouse" source. */
export function pointerAction(kind, x, y) {
  if (kind === "move") return { type: "pointerMove", x: Math.round(x), y: Math.round(y), origin: "viewport", duration: 0 };
  return { type: kind === "down" ? "pointerDown" : "pointerUp", button: 0 };
}

/** One wheel event at (x, y), with Ctrl held for zoom. */
export function wheelActions(x, y, dx, dy, ctrl) {
  const scroll = { type: "scroll", x: Math.round(x), y: Math.round(y), deltaX: dx, deltaY: dy, origin: "viewport", duration: 0 };
  if (!ctrl) return [{ type: "wheel", id: "wheel", actions: [scroll] }];
  return [
    { type: "key", id: "kb", actions: [{ type: "keyDown", value: WEBKIT_KEYS.Control }, { type: "pause" }, { type: "keyUp", value: WEBKIT_KEYS.Control }] },
    { type: "wheel", id: "wheel", actions: [{ type: "pause" }, scroll, { type: "pause" }] },
  ];
}

// ---- process tree memory (Linux /proc) ----

function readStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { pid: Number(pid), ppid: Number(rest[1]), comm: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")) };
  } catch {
    return null;
  }
}

/** `root` and every descendant, from /proc. */
export function processTree(root) {
  const all = readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(readStat).filter(Boolean);
  const out = [];
  const queue = [root];
  while (queue.length) {
    const pid = queue.shift();
    const me = all.find((p) => p.pid === pid);
    if (me) out.push(me);
    for (const child of all.filter((p) => p.ppid === pid)) queue.push(child.pid);
  }
  return out;
}

function kib(pid, file, key) {
  try {
    const line = readFileSync(`/proc/${pid}/${file}`, "utf8").split("\n").find((l) => l.startsWith(`${key}:`));
    return line ? Number(line.split(/\s+/)[1]) : 0;
  } catch {
    return 0;
  }
}

/** VmRSS and Pss (MiB) summed over the tree under `root`, with a per-process split. */
export function treeMemory(root) {
  const procs = processTree(root).map((p) => ({
    pid: p.pid, comm: p.comm, rssMiB: +(kib(p.pid, "status", "VmRSS") / 1024).toFixed(1),
    pssMiB: +(kib(p.pid, "smaps_rollup", "Pss") / 1024).toFixed(1),
  }));
  const sum = (k) => +procs.reduce((n, p) => n + p[k], 0).toFixed(1);
  return { rssMiB: sum("rssMiB"), pssMiB: sum("pssMiB"), procs };
}

/** The browser WebKitWebDriver started: its first child process. */
export function childOf(driverPid) {
  const tree = processTree(driverPid).filter((p) => p.pid !== driverPid);
  if (!tree.length) throw new Error(`no browser process under WebKitWebDriver ${driverPid}`);
  return tree[0].pid;
}

/**
 * Environment for the Tauri host under WebDriver: automation on, and XDG
 * data and cache inside `work` (scratch files, WebKit caches and storage).
 */
export function tauriEnv(work) {
  return { TAURI_WEBVIEW_AUTOMATION: "true", XDG_DATA_HOME: `${work}/data`, XDG_CACHE_HOME: `${work}/cache` };
}

/**
 * The pan/zoom bench driver (see panzoom-drivers.mjs for the call list) for
 * the Tauri host: `binary` is a Tauri build that embeds web-bench, started on
 * a copy of `fixture`. Input goes through WebDriver actions at POINTER.
 */
export async function tauriPanzoomDriver({ binary, fixture, work, pointer }) {
  const { copyFileSync } = await import("node:fs");
  const file = `${work}/scene.excalidraw`;
  copyFileSync(fixture, file);
  const wd = await webdriver(tauriApp(binary, file), tauriEnv(work));
  await wd.waitFor("Boolean(window.__excalBench && window.__excalBench.api && window.__excalBench.api.getSceneElements().length > 0)");
  await sleep(500);
  const mouse = (action) => wd.actions([{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [action] }]);
  return {
    name: "tauri",
    info: { engine: "tauri", version: await wd.evalJs("navigator.userAgent"),
      dmabufDisabled: process.env.WEBKIT_DISABLE_DMABUF_RENDERER ?? "(host default)" },
    eval: wd.eval,
    wheel: (dx, dy, ctrl) => wd.actions(wheelActions(pointer.x, pointer.y, dx, dy, ctrl)),
    move: (x, y) => mouse(pointerAction("move", x, y)),
    key: (k) => wd.actions([{ type: "key", id: "kb", actions: [{ type: "keyDown", value: WEBKIT_KEYS[k] ?? k }, { type: "keyUp", value: WEBKIT_KEYS[k] ?? k }] }]),
    pointer: (kind, x, y) => mouse(pointerAction(kind, x, y)),
    screenshot: wd.screenshot,
    idle: () => wd.idle().catch(() => {}),
    profiler: null,
    browserPid: () => childOf(wd.driverPid),
    memory: () => treeMemory(childOf(wd.driverPid)),
    async close() {
      await wd.close();
      return {};
    },
  };
}
