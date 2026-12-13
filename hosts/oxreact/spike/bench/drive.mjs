// Drives a developer-hooks build through Oxreact's test-control socket and
// checks the editor capabilities the excal host needs. Windowed (real GPU).
// Input, clipboard and dialogs here are the runtime's injected/in-memory
// versions; bench/system-probes.sh covers the real clipboard and dialogs.
//
//   node bench/drive.mjs <dev-hooks-binary> <scene.excalidraw> <evidence-dir>
//
// The scene file is modified (Ctrl+S, external rewrite). Use a synthetic copy.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";

const [binary, scene, evidence] = process.argv.slice(2);
if (!binary || !scene || !evidence) {
  console.error("usage: node bench/drive.mjs <binary> <scene> <evidence-dir>");
  process.exit(1);
}
mkdirSync(evidence, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const CTRL = 2;
const SHIFT = 1;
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

try {
  const ready = await waitLine(/EXCAL ready/);
  record("load scene from argv", true, ready.slice(ready.indexOf("{")));
  await idle();
  await rpc("frame.screenshot", { path: join(evidence, "synthetic-nvidia.png") });
  record("screenshot", true, join(evidence, "synthetic-nvidia.png"));

  // Text editing: text tool, click empty canvas, type, commit.
  const before = await count();
  await evalJs("window.__excal.api.updateScene({ appState: { scrollX: 5000, scrollY: 5000 } })");
  await idle();
  await evalJs("window.__keys = []; window.addEventListener('keydown', e => window.__keys.push([e.key, e.code, e.target && e.target.tagName, e.defaultPrevented].join(':')), true)");
  await key("Escape", "Escape");
  await key("t", "KeyT", 0, "t");
  const tool = await evalJs("window.__excal.api.getAppState().activeTool.type");
  await rpc("input.pointer", { kind: "move", x: 640, y: 400, button: 0, buttons: 0, modifiers: 0, pointerId: 1 });
  await click(640, 400);
  await idle();
  const editing = await evalJs("Boolean(window.__excal.api.getAppState().editingTextElement) + ' ' + (document.activeElement && document.activeElement.tagName)");
  record("T key selects the text tool", tool === "text", { tool, keys: await evalJs("window.__keys") });
  record("click opens the text editor", editing === "true TEXTAREA", { editing });
  await typeText("Hello oxreact 42");
  await key("Escape", "Escape");
  await idle();
  const typed = await evalJs(
    "window.__excal.api.getSceneElements().filter(e => e.type === 'text').map(e => e.text).filter(t => t.includes('oxreact'))",
  );
  record("type into a text element", Array.isArray(typed) && typed.includes("Hello oxreact 42"), { typed, before, after: await count() });
  record("dirty title after edit", (await evalJs("window.__excal.dirty()")) === true, {});

  // Copy / paste of elements (in-memory clipboard under test-control).
  await key("a", "KeyA", CTRL);
  const selected = await evalJs("Object.keys(window.__excal.api.getAppState().selectedElementIds).length");
  await key("c", "KeyC", CTRL);
  await idle();
  const clip = await rpc("clipboard.read");
  const n1 = await count();
  await key("v", "KeyV", CTRL);
  await idle();
  await sleep(300);
  const n2 = await count();
  record("copy + paste elements", n2 === n1 + selected, { selected, n1, n2, clipboardTypes: (clip?.items ?? []).map((i) => i.mime) });

  // Image paste: a 16x16 red PNG put on the clipboard, then Ctrl+V.
  const png = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGP4z8DwnxLMMGrAqAGjBgwXAwAwxP4QHCfkAAAAAABJRU5ErkJggg==";
  await key("Escape", "Escape");
  await rpc("clipboard.write", { items: { mime: "image/png", base64: png } });
  await key("v", "KeyV", CTRL);
  await sleep(1000);
  await idle();
  const images = await evalJs("window.__excal.api.getSceneElements().filter(e => e.type === 'image').length");
  const files = await evalJs("Object.keys(window.__excal.api.getFiles()).length");
  record("paste image", images >= 1 && files >= 1, { images, files });

  // Ctrl+S saves through the native module.
  const hashBefore = sha(scene);
  await key("s", "KeyS", CTRL);
  const saved = await waitLine(/EXCAL saved/, 1, 10_000).catch(() => null);
  record("Ctrl+S saves", Boolean(saved) && sha(scene) !== hashBefore, { saved: saved?.slice(saved.indexOf("{")), diskChanged: sha(scene) !== hashBefore });
  record("clean title after save", (await evalJs("window.__excal.dirty()")) === false, {});

  // External atomic rewrite (temp + rename) reaches the page through the watcher.
  const disk = JSON.parse(readFileSync(scene, "utf8"));
  const kept = disk.elements.filter((e) => e.type !== "image").slice(0, 5);
  const temp = join(dirname(scene), ".external-write.tmp");
  writeFileSync(temp, JSON.stringify({ ...disk, elements: kept }));
  renameSync(temp, scene);
  const applied = await waitLine(/EXCAL watch-applied/, 1, 5000).catch(() => null);
  record("external rewrite reloads canvas", Boolean(applied) && (await count()) === kept.length, { applied: applied?.slice(applied.indexOf("{")), count: await count() });

  // Ctrl+O: queued dialog answer -> new window for that file.
  const other = join(dirname(scene), "other.excalidraw");
  writeFileSync(other, JSON.stringify({ ...disk, elements: kept.slice(0, 2) }));
  await rpc("fileDialog.queue", { kind: "open", path: other });
  await key("o", "KeyO", CTRL);
  await waitLine(/EXCAL ready/, 2, 15_000);
  let windows = await rpc("window.list");
  record("Ctrl+O opens file in new window", windows.windows?.length === 2, windows);

  // JS window.open and Rust create_window for an empty window.
  await evalJs("window.__excal.openWindowJs(null)");
  await waitLine(/EXCAL ready/, 3, 15_000);
  await evalJs("window.__excal.openWindowRust(null)");
  await waitLine(/EXCAL ready/, 4, 15_000);
  windows = await rpc("window.list");
  record("window.open + create_window", windows.windows?.length === 4, windows);

  // Rust-side title and argv.
  await evalJs("window.__excal.setTitleRust('title from rust')");
  await evalJs("window.__excal.argv().then(v => { window.__argv = v; })");
  await sleep(200);
  const argv = await evalJs("window.__argv");
  record("argv from Rust", Array.isArray(argv) && argv.includes(scene), argv);
  unlinkSync(other);
} catch (error) {
  record("driver", false, String(error.stack ?? error));
} finally {
  await rpc("app.quit").catch(() => {});
  await sleep(500);
  if (child.exitCode === null) child.kill("SIGKILL");
  socket.destroy();
  writeFileSync(join(evidence, "drive-results.json"), JSON.stringify(results, null, 2) + "\n");
  const logLines = lines.filter((l) => /EXCAL|oxreact-gpu|error|panic/i.test(l)).map((l) => l.slice(0, 400));
  writeFileSync(join(evidence, "drive-log.txt"), logLines.join("\n") + "\n");
  console.error(`${results.filter((r) => r.ok).length}/${results.length} passed`);
}
