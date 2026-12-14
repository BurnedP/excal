// Test-control harness for the bench build (npm run build:bench). Launches
// `excal-bench --test-control <sock> -- <file>`, speaks Oxreact's NDJSON
// JSON-RPC, and records pass/fail results. Input events, the clipboard and
// dialogs are the runtime's injected versions: nothing reaches the desktop.
// Every call can target one window with its windowId.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

export const CTRL = 2;
export const SHIFT = 1;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Replace `path` the way editors and agents do: temp file + rename. */
export function rewriteAtomically(path, contents) {
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, contents);
  renameSync(temp, path);
}

export async function connect(sock) {
  for (let i = 0; i < 400; i++) {
    try {
      return await new Promise((resolve, reject) => {
        const s = net.createConnection({ path: sock });
        s.once("connect", () => resolve(s));
        s.once("error", reject);
      });
    } catch {
      await sleep(50);
    }
  }
  throw new Error("no test-control socket");
}

export function rpcClient(socket) {
  let nextId = 1;
  let buffer = "";
  const pending = new Map();
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      const p = pending.get(msg.id);
      if (!p) continue;
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
    }
  });
  return (method, params = {}, windowId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { method, resolve, reject });
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, windowId, method, params }) + "\n");
      setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error(`${method} timeout`))), 15_000);
    });
}

/** `extraArgs` go before `--test-control`, e.g. `--inspect=127.0.0.1:9339`. */
export async function start(binary, file, evidence, prefix, extraArgs = []) {
  mkdirSync(evidence, { recursive: true });
  const results = [];
  const record = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.error(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  };
  const sock = `/tmp/excal-oxreact-${process.pid}.sock`;
  const child = spawn(binary, [...extraArgs, "--test-control", sock, "--", file], {
    env: { ...process.env, OXREACT_CONSOLE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (c) => lines.push(...String(c).split("\n").filter(Boolean)));
  }
  const waitLine = async (re, count = 1, ms = 30_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hits = lines.filter((l) => re.test(l));
      if (hits.length >= count) return hits[count - 1];
      await sleep(50);
    }
    throw new Error(`timeout waiting for ${re}\n${lines.slice(-20).join("\n")}`);
  };
  const rpc = rpcClient(await connect(sock));
  const evalJs = async (script, windowId) => (await rpc("dom.eval", { script }, windowId))?.value;
  /** Run an async expression in the page and wait for its JSON result. */
  const evalAsync = async (expr, windowId, ms = 10_000) => {
    const slot = `__r${Math.random().toString(36).slice(2)}`;
    await evalJs(`(async () => ${expr})().then(v => { window.${slot} = { ok: true, v: JSON.stringify(v ?? null) }; },
      e => { window.${slot} = { ok: false, v: JSON.stringify(e && (e.message ?? e)) }; }); true`, windowId);
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await evalJs(`window.${slot}`, windowId);
      if (r) {
        if (!r.ok) throw new Error(`page rejected: ${r.v}`);
        return JSON.parse(r.v);
      }
      await sleep(50);
    }
    throw new Error(`timeout evaluating ${expr}`);
  };
  const key = async (k, code, modifiers = 0, windowId, text) => {
    await rpc("input.key", { kind: "down", key: k, code, modifiers, ...(text ? { text } : {}) }, windowId);
    await rpc("input.key", { kind: "up", key: k, code, modifiers }, windowId);
  };
  const pointer = (kind, x, y, buttons, windowId) =>
    rpc("input.pointer", { kind, x, y, button: 0, buttons, modifiers: 0, pointerId: 1 }, windowId);
  const idle = async (windowId) => {
    await rpc("frame.nextPresented", {}, windowId).catch(() => {});
    await sleep(250);
  };
  const windows = async () => (await rpc("window.list")).windows ?? [];
  const page = {
    count: (w) => evalJs("window.__excalBench.api.getSceneElements().length", w),
    title: (w) => evalJs("document.title", w),
    search: (w) => evalJs("location.search", w),
    invoke: (command, args, w) =>
      evalAsync(`globalThis[Symbol.for("oxreact.native")].invoke("excal", ${JSON.stringify(command)}, ${JSON.stringify(args ?? {})})`, w),
    /** Move every element 10 px: an edit the app sees through onChange. */
    nudge: (w) =>
      evalJs(`(() => { const api = window.__excalBench.api;
        api.updateScene({ elements: api.getSceneElements().map(e => ({ ...e, x: e.x + 10, version: e.version + 1, versionNonce: e.versionNonce + 1 })) });
        return true; })()`, w),
  };

  /** Quit, wait up to `graceMs` for a clean exit (it writes OXREACT_FRAME_TIMELINE), then kill. */
  async function finish(graceMs = 500) {
    await rpc("app.quit").catch(() => {});
    const end = Date.now() + graceMs;
    while (child.exitCode === null && child.signalCode === null && Date.now() < end) await sleep(50);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    writeFileSync(join(evidence, `${prefix}-results.json`), JSON.stringify(results, null, 2) + "\n");
    const logLines = lines.filter((l) => /EXCAL|excal:|oxreact-gpu|error|panic/i.test(l)).map((l) => l.slice(0, 400));
    writeFileSync(join(evidence, `${prefix}-log.txt`), logLines.join("\n") + "\n");
    console.error(`${results.filter((r) => r.ok).length}/${results.length} passed`);
    return results.every((r) => r.ok);
  }

  return { rpc, evalJs, evalAsync, key, pointer, idle, windows, page, waitLine, record, finish, lines };
}
