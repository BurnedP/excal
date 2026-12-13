// A page busy for 8 s cannot answer the close request; the window must
// still close 3 s after it, and the other window must stay.
//   node bench/close-hung.mjs <excal-bench binary> <fixture> [evidence-dir]
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start, sleep } from "./harness.mjs";
const work = mkdtempSync(join(tmpdir(), "excal-dbg-"));
const A = join(work, "a.excalidraw"); copyFileSync(process.argv[3], A);
const B = join(work, "b.excalidraw"); copyFileSync(process.argv[3], B);
const h = await start(process.argv[2], A, process.argv[4] ?? join(work, "evidence"), "close-hung");
try {
  await h.waitLine(/EXCAL onchange-scene/);
  const w1 = (await h.windows())[0].windowId;
  await h.page.invoke("open_window", { path: B }, w1);
  await h.waitLine(/EXCAL onchange-scene/, 2);
  await sleep(500);
  const w2 = (await h.windows()).find(w => w.windowId !== w1).windowId;
  await h.evalJs("setTimeout(() => { const end = Date.now() + 8000; while (Date.now() < end) {} }, 50); true", w2);
  await sleep(200);
  const t0 = Date.now();
  h.rpc("window.requestClose", {}, w2).catch(() => {});
  let goneAt = null;
  while (Date.now() - t0 < 7000) { if (!(await h.windows()).some(w => w.windowId === w2)) { goneAt = Date.now() - t0; break; } await sleep(100); }
  h.record("a hung page loses its window after the 3 s grace, others stay", goneAt !== null && goneAt < 3600 && (await h.page.count(w1)) > 0, { goneAt, remaining: (await h.windows()).map((w) => w.label) });
} catch (e) { h.record("driver", false, String(e.stack ?? e)); }
finally { await h.finish(); }
