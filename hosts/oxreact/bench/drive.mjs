// Live checks of the real app (app/) on Oxreact through test-control:
// load, external reload, window isolation, dedupe, clipboard between windows,
// close flush, empty window + scratch file, primary closed.
//
//   node bench/drive.mjs <excal-bench binary> <fixture.excalidraw> <evidence-dir>
//
// Works on copies in a fresh temp dir; the fixture is never written.
// XDG_DATA_HOME points into that temp dir, so scratch files land there too.
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CTRL, SHIFT, rewriteAtomically, sha, start } from "./harness.mjs";
import { checkClipboard, checkIsolation, poll } from "./drive-checks.mjs";

const [binary, fixture, evidence] = process.argv.slice(2);
if (!binary || !fixture || !evidence) {
  console.error("usage: node bench/drive.mjs <binary> <fixture> <evidence-dir>");
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), "excal-drive-"));
process.env.XDG_DATA_HOME = join(work, "data");
const A = join(work, "a.excalidraw");
const B = join(work, "b.excalidraw");
const C = join(work, "c.excalidraw");
const scene = JSON.parse(readFileSync(fixture, "utf8"));
const withElements = (n) => JSON.stringify({ ...scene, elements: scene.elements.slice(0, n) }, null, 2);
copyFileSync(fixture, A);
writeFileSync(B, withElements(50));
writeFileSync(C, withElements(5));
const total = scene.elements.length;

const h = await start(binary, A, evidence, "drive");
const { rpc, page, windows, record, waitLine } = h;
let ok = false;
try {
  const loaded = await waitLine(/EXCAL onchange-scene/);
  const w1 = (await windows())[0].windowId;
  await poll(async () => (await page.title(w1)) === "a.excalidraw · excal");
  record("primary loads the argv file", (await page.count(w1)) === total, {
    marker: loaded.slice(loaded.indexOf("{")), title: await page.title(w1), search: await page.search(w1),
  });
  await h.idle(w1);
  await rpc("frame.screenshot", { path: join(evidence, "synthetic-663-oxreact.png") }, w1);

  rewriteAtomically(A, withElements(total - 63));
  const reloaded = await poll(async () => (await page.count(w1)) === total - 63, 6000);
  record("external atomic rewrite reloads the canvas", reloaded, { count: await page.count(w1), title: await page.title(w1) });

  const opened = await page.invoke("open_window", { path: B }, w1);
  await poll(async () => (await windows()).length === 2, 15_000);
  const w2 = (await windows()).find((w) => w.windowId !== w1).windowId;
  await poll(async () => (await page.count(w2).catch(() => 0)) === 50, 15_000);
  record("open_window opens B in a second window of the same process", !opened.focused && (await page.count(w2)) === 50, {
    opened, search: await page.search(w2), title: await page.title(w2),
  });

  const againB = await page.invoke("open_window", { path: B }, w1);
  const againA = await page.invoke("open_window", { path: join(work, ".", "x", "..", "a.excalidraw") }, w2);
  record("opening an open file focuses its window, no duplicate", againB.focused && againA.focused && (await windows()).length === 2, {
    againB, againA, windows: (await windows()).map((w) => [w.label, w.focused]),
  });

  const ids = [await page.invoke("watch_id", {}, w1), await page.invoke("watch_id", {}, w2)];
  record("each window owns one watcher", ids.every(Boolean) && ids[0] !== ids[1], { ids });

  await checkIsolation(h, { w1, w2, A, B, total: total - 63, withElements });
  await checkClipboard(h, { w1, w2 });

  // Close with unsaved edits: the flush must land before the window goes.
  await poll(async () => !(await page.title(w2)).startsWith("● "), 5000);
  const beforeClose = sha(B);
  await page.nudge(w2);
  await poll(async () => (await page.title(w2)).startsWith("● "), 2000);
  const t0 = Date.now();
  const veto = await rpc("window.requestClose", {}, w2);
  const gone = await poll(async () => !(await windows()).some((w) => w.windowId === w2), 5000);
  const closeMs = Date.now() - t0;
  record("close with unsaved edits saves, then closes only that window", gone && sha(B) !== beforeClose && (await windows()).length === 1, {
    veto, closeMs, diskChanged: sha(B) !== beforeClose, remaining: (await windows()).map((w) => w.label),
    w1Alive: (await page.count(w1)) > 0,
  });

  // Empty window: first edit allocates a scratch file and autosaves there.
  await page.invoke("open_window", { path: null }, w1);
  await poll(async () => (await windows()).length === 2, 15_000);
  const w3 = (await windows()).find((w) => w.windowId !== w1).windowId;
  await poll(async () => Boolean(await h.evalJs("Boolean(window.__excalBench && window.__excalBench.api)", w3)), 15_000);
  await h.idle(w3);
  await h.key("r", "KeyR", 0, w3, "r");
  await h.pointer("move", 300, 300, 0, w3);
  await h.pointer("down", 300, 300, 1, w3);
  await h.pointer("move", 420, 400, 1, w3);
  await h.pointer("up", 420, 400, 0, w3);
  const scratchDir = join(process.env.XDG_DATA_HOME, "excal", "scratch");
  const scratched = await poll(async () => existsSync(scratchDir) && readdirSync(scratchDir).length === 1, 6000);
  record("empty window autosaves its first edit to a scratch file", scratched, {
    search: await page.search(w3), files: existsSync(scratchDir) ? readdirSync(scratchDir) : [], title: await page.title(w3), count: await page.count(w3),
  });

  // Primary closes; the remaining window can still open windows.
  await rpc("window.requestClose", {}, w1);
  await poll(async () => !(await windows()).some((w) => w.windowId === w1), 5000);
  const fromSecondary = await page.invoke("open_window", { path: C }, w3).catch((e) => ({ error: String(e) }));
  const reopened = await poll(async () => (await windows()).length === 2, 15_000);
  record("after the primary closes, another window still opens windows", reopened && !fromSecondary.error, {
    fromSecondary, windows: (await windows()).map((w) => w.label),
  });

  // Save As moves a window to another file; reopening the first file must
  // open it, not focus the window that left it.
  const w4 = (await windows()).find((w) => w.windowId !== w3).windowId;
  const D = join(work, "d.excalidraw");
  await poll(async () => Boolean(await page.invoke("watch_id", {}, w4)), 10_000);
  await rpc("fileDialog.queue", { kind: "save", path: D });
  await h.key("s", "KeyS", CTRL | SHIFT, w4);
  await poll(async () => (await page.title(w4)) === "d.excalidraw · excal" && existsSync(D), 6000);
  const reopenC = await page.invoke("open_window", { path: C }, w3);
  const three = await poll(async () => (await windows()).length === 3, 15_000);
  const loadedC = await waitLine(/EXCAL onchange-scene/, 5, 15_000).then(() => true, () => false);
  const againD = await page.invoke("open_window", { path: D }, w3);
  record("after Save As, the first file opens anew and the new file focuses", three && loadedC && !reopenC.focused && againD.focused, {
    titleW4: await page.title(w4), reopenC, againD, windows: (await windows()).map((w) => w.label),
  });
  ok = true;
} catch (error) {
  record("driver", false, String(error.stack ?? error));
} finally {
  const passed = await h.finish();
  console.error(`work dir: ${work}`);
  process.exit(ok && passed ? 0 : 1);
}

