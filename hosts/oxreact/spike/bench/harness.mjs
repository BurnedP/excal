// Test-control harness shared by drive.mjs and draw.mjs. Launches a
// developer-hooks build windowed with `--test-control`, speaks its NDJSON
// JSON-RPC protocol, and records pass/fail results into <evidence>.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

export const CTRL = 2;
export const SHIFT = 1;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export async function start(binary, scene, evidence, prefix = "drive") {
  mkdirSync(evidence, { recursive: true });
  const results = [];
  const record = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.error(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  };

  const sock = `/tmp/excal-spike-${process.pid}.sock`;
  const child = spawn(binary, ["--test-control", sock, "--", scene], {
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

  async function connect() {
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
  const socket = await connect();
  socket.setEncoding("utf8");
  let nextId = 1;
  let buffer = "";
  const pending = new Map();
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
  const rpc = (method, params = {}, windowId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { method, resolve, reject });
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, windowId, method, params }) + "\n");
      setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error(`${method} timeout`))), 15_000);
    });
  const evalJs = async (script, windowId) => (await rpc("dom.eval", { script }, windowId))?.value;
  const key = async (k, code, modifiers = 0, text) => {
    await rpc("input.key", { kind: "down", key: k, code, modifiers, ...(text ? { text } : {}) });
    await rpc("input.key", { kind: "up", key: k, code, modifiers });
  };
  const typeText = async (text) => {
    for (const ch of text) {
      const code = ch === " " ? "Space" : /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : `Digit${ch}`;
      await key(ch, code, 0, ch);
    }
  };
  const click = async (x, y, clickCount = 1) => {
    const base = { x, y, button: 0, modifiers: 0, pointerId: 1, clickCount };
    await rpc("input.pointer", { ...base, kind: "down", buttons: 1 });
    await rpc("input.pointer", { ...base, kind: "up", buttons: 0 });
  };
  // frame.waitIdle times out with Excalidraw on screen (its frame loop never
  // goes idle under test-control), so wait for a presented frame plus a pause.
  const idle = async () => {
    await rpc("frame.nextPresented").catch(() => {});
    await sleep(250);
  };
  const count = () => evalJs("window.__excal.api.getSceneElements().length");

  async function finish() {
    await rpc("app.quit").catch(() => {});
    await sleep(500);
    if (child.exitCode === null) child.kill("SIGKILL");
    socket.destroy();
    writeFileSync(join(evidence, `${prefix}-results.json`), JSON.stringify(results, null, 2) + "\n");
    const logLines = lines.filter((l) => /EXCAL|oxreact-gpu|error|panic/i.test(l)).map((l) => l.slice(0, 400));
    writeFileSync(join(evidence, `${prefix}-log.txt`), logLines.join("\n") + "\n");
    console.error(`${results.filter((r) => r.ok).length}/${results.length} passed`);
  }

  return { rpc, evalJs, key, typeText, click, idle, count, waitLine, record, finish };
}

/** Runs `steps(h)` against a fresh app, records a thrown error, always quits. */
export async function run(usage, prefix, steps) {
  const [binary, scene, evidence] = process.argv.slice(2);
  if (!binary || !scene || !evidence) {
    console.error(usage);
    process.exit(1);
  }
  const h = await start(binary, scene, evidence, prefix);
  try {
    await steps(h, { binary, scene, evidence });
  } catch (error) {
    h.record("driver", false, String(error.stack ?? error));
  } finally {
    await h.finish();
  }
}
