// Drives a developer-hooks build through Oxreact's test-control socket and
// checks the editor capabilities the excal host needs. Windowed (real GPU).
// Input, clipboard and dialogs here are the runtime's injected/in-memory
// versions; bench/system-probes.sh covers the real clipboard and dialogs.
//
//   node bench/drive.mjs <dev-hooks-binary> <scene.excalidraw> <evidence-dir>
//
// The scene file is modified (Ctrl+S, external rewrite). Use a synthetic copy.
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CTRL, run, sha, sleep } from "./harness.mjs";

await run("usage: node bench/drive.mjs <binary> <scene> <evidence-dir>", "drive", async (h, { scene, evidence }) => {
  const { rpc, evalJs, key, typeText, click, idle, count, waitLine, record } = h;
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

  // Image paste first, on a clean editor: a 16x16 red PNG, then Ctrl+V.
  const png = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGP4z8DwnxLMMGrAqAGjBgwXAwAwxP4QHCfkAAAAAABJRU5ErkJggg==";
  await key("Escape", "Escape");
  await rpc("clipboard.write", { items: { mime: "image/png", base64: png } });
  await key("v", "KeyV", CTRL);
  await sleep(1000);
  await idle();
  const images = await evalJs("window.__excal.api.getSceneElements().filter(e => e.type === 'image').length");
  const files = await evalJs("Object.keys(window.__excal.api.getFiles()).length");
  record("paste image", images >= 1 && files >= 1, { images, files });

  // Copy / paste of elements. Test-control swaps in an in-memory clipboard
  // that keeps every MIME type. The real system clipboard (arboard) keeps
  // only text/plain, text/html and image/png, so the copy is first reduced
  // to those types, as a round trip through the desktop would do.
  const SYSTEM_TYPES = ["text/plain", "text/html", "image/png"];
  await key("Escape", "Escape");
  await key("a", "KeyA", CTRL);
  const selected = await evalJs("Object.keys(window.__excal.api.getAppState().selectedElementIds).length");
  await key("c", "KeyC", CTRL);
  await idle();
  const clip = await rpc("clipboard.read");
  const copied = clip?.items ?? [];
  await rpc("clipboard.write", { items: copied.filter((i) => SYSTEM_TYPES.includes(i.mime)).map((i) => ({ mime: i.mime, base64: i.base64 })) });
  const n1 = await count();
  await key("v", "KeyV", CTRL);
  await idle();
  await sleep(300);
  const n2 = await count();
  record("copy + paste elements (system clipboard types)", n2 === n1 + selected, { selected, n1, n2, copiedTypes: copied.map((i) => i.mime) });

  // Same paste with every copied type kept (what Chromium does in-page).
  // Oxreact turns any non text/* type into a File item on paste.
  await key("Escape", "Escape");
  await rpc("clipboard.write", { items: copied.map((i) => ({ mime: i.mime, base64: i.base64 })) });
  const items = await evalJs(`(() => { window.__pasteKinds = null; document.addEventListener("paste", e => {
    window.__pasteKinds = [...e.clipboardData.items].map(i => i.kind + ":" + i.type); }, { capture: true, once: true }); return true; })()`);
  const n3 = await count();
  await key("v", "KeyV", CTRL);
  await idle();
  await sleep(500);
  const n4 = await count();
  record("copy + paste elements (all copied types kept)", n4 > n3, { n3, n4, pasteItemKinds: await evalJs("window.__pasteKinds"), installed: items });
  await key("Escape", "Escape");
  await evalJs("window.__excal.api.updateScene({ appState: { openDialog: null, errorMessage: null } })");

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
  // Close with unsaved edits: Rust vetoes, the page saves, then closes itself.
  const w2 = windows.windows.find((w) => w.label === "window-2").windowId;
  const otherBefore = sha(other);
  await evalJs(
    "window.__excal.api.updateScene({ elements: window.__excal.api.getSceneElements().map(e => ({ ...e, x: e.x + 10, version: e.version + 1 })) })",
    w2,
  );
  await sleep(300);
  const dirtyBeforeClose = await evalJs("window.__excal.dirty()", w2);
  const veto = await rpc("window.requestClose", {}, w2);
  const flushed = await waitLine(/EXCAL close-flushed/, 1, 5000).catch(() => null);
  await sleep(500);
  const after = await rpc("window.list");
  record("close flushes unsaved edits, then closes", dirtyBeforeClose === true && veto.closed === false && Boolean(flushed)
    && sha(other) !== otherBefore && !after.windows.some((w) => w.windowId === w2),
    { dirtyBeforeClose, veto, flushed: flushed?.slice(flushed.indexOf("{")), diskChanged: sha(other) !== otherBefore, windows: after.windows.map((w) => w.label) });
  unlinkSync(other);
});
