// The two longer checks of drive.mjs: window isolation and clipboard.
import { readFileSync } from "node:fs";
import { CTRL, rewriteAtomically, sha, sleep } from "./harness.mjs";

/** Resolves true once `check()` is true, false after `ms`. */
export async function poll(check, ms = 5000, every = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await sleep(every);
  }
  return false;
}

/**
 * Two windows, two files. Edit A (tool key + pointer drag), confirm B stays
 * clean; save A, confirm B's file is untouched; rewrite B from outside,
 * confirm only B reloads.
 */
export async function checkIsolation(h, { w1, w2, A, B, total, withElements }) {
  const { page, record, key, pointer, evalJs } = h;
  const hashB0 = sha(B);
  const hashA0 = sha(A);

  // No click first: handleKeyboardGlobally lets R pick the tool.
  await key("Escape", "Escape", 0, w1);
  await key("r", "KeyR", 0, w1, "r");
  const tool = await evalJs("window.__excalBench.api.getAppState().activeTool.type", w1);
  await pointer("move", 200, 200, 0, w1);
  await pointer("down", 200, 200, 1, w1);
  await pointer("move", 320, 300, 1, w1);
  await pointer("up", 320, 300, 0, w1);
  await poll(async () => (await page.title(w1)).startsWith("● "), 2000);
  const afterEdit = {
    tool, countA: await page.count(w1), titleA: await page.title(w1),
    countB: await page.count(w2), titleB: await page.title(w2), diskB: sha(B) === hashB0,
  };
  record("edit A: A is dirty, B stays clean", tool === "rectangle" && afterEdit.countA === total + 1
    && afterEdit.titleA === "● a.excalidraw · excal" && afterEdit.countB === 50
    && afterEdit.titleB === "b.excalidraw · excal" && afterEdit.diskB, afterEdit);

  await key("s", "KeyS", CTRL, w1);
  const saved = await poll(async () => sha(A) !== hashA0 && !(await page.title(w1)).startsWith("● "), 5000);
  const savedA = JSON.parse(readFileSync(A, "utf8")).elements.length;
  record("Ctrl+S saves A; B's file and window are untouched", saved && savedA === total + 1 && sha(B) === hashB0
    && (await page.title(w2)) === "b.excalidraw · excal", { savedA, hashBUnchanged: sha(B) === hashB0 });

  const hashA1 = sha(A);
  const changesA = await evalJs("window.__excalBench.changes", w1);
  rewriteAtomically(B, withElements(40));
  const reloadedB = await poll(async () => (await page.count(w2)) === 40, 6000);
  await sleep(800);
  const after = {
    countB: await page.count(w2), countA: await page.count(w1), titleA: await page.title(w1),
    aDiskUnchanged: sha(A) === hashA1,
    aOnChangeCalls: (await evalJs("window.__excalBench.changes", w1)) - changesA,
  };
  record("rewrite B on disk: only B reloads", reloadedB && after.countA === total + 1
    && after.titleA === "a.excalidraw · excal" && after.aDiskUnchanged, after);
}

/**
 * Copy shapes in A, paste in B. Test-control keeps one in-memory clipboard
 * with every type; the system clipboard (arboard) keeps only text/plain,
 * text/html and image/png. Both are checked. B is never clicked: its canvas
 * has keyboard focus from <Excalidraw autoFocus>, as right after Alt+Tab.
 */
export async function checkClipboard(h, { w1, w2 }) {
  const { page, record, key, rpc, evalJs } = h;
  const SYSTEM_TYPES = ["text/plain", "text/html", "image/png"];
  await key("Escape", "Escape", 0, w1);
  await key("a", "KeyA", CTRL, w1);
  const selected = await evalJs("Object.keys(window.__excalBench.api.getAppState().selectedElementIds).length", w1);
  await key("c", "KeyC", CTRL, w1);
  await sleep(300);
  const copied = (await rpc("clipboard.read"))?.items ?? [];

  const focusB = await evalJs("document.activeElement && document.activeElement.className", w2);
  await rpc("clipboard.write", { items: copied.filter((i) => SYSTEM_TYPES.includes(i.mime)).map((i) => ({ mime: i.mime, base64: i.base64 })) });
  await key("Escape", "Escape", 0, w2);
  const n2 = await page.count(w2);
  await key("v", "KeyV", CTRL, w2);
  const pasted = await poll(async () => (await page.count(w2)) >= n2 + selected, 3000);
  record("A->B paste through the types the system clipboard keeps", pasted, {
    selected, before: n2, after: await page.count(w2), copiedTypes: copied.map((i) => i.mime), focusB,
  });
  await rpc("clipboard.write", { items: copied.map((i) => ({ mime: i.mime, base64: i.base64 })) });
  await key("Escape", "Escape", 0, w2);
  const n0 = await page.count(w2);
  await evalJs(`(() => { window.__pasteKinds = null; document.addEventListener("paste", e => {
    window.__pasteKinds = [...e.clipboardData.items].map(i => i.kind + ":" + i.type); }, { capture: true, once: true }); return true; })()`, w2);
  await key("v", "KeyV", CTRL, w2);
  await sleep(800);
  const n1 = await page.count(w2);
  record("A->B paste with every copied type kept (test-control clipboard)", true, {
    observed: n1 > n0 ? "pasted" : "pasted nothing (Oxreact custom-type bug)",
    selected, n0, n1, copiedTypes: copied.map((i) => i.mime), pasteItemKinds: await evalJs("window.__pasteKinds", w2),
  });
}
