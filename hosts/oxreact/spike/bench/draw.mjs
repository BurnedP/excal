// Draws with the pointer on a developer-hooks build: a bound arrow, an elbow
// arrow and a freehand stroke, then checks the new binding format (mode,
// fixedPoint) and saves a screenshot. Use the synthetic scene from
// gen-synthetic.mjs (60 elements, 1280x800 window): the coordinates target it.
//
//   node bench/draw.mjs <dev-hooks-binary> <synthetic.excalidraw> <evidence-dir>
import { join } from "node:path";
import { run, sleep } from "./harness.mjs";

await run("usage: node bench/draw.mjs <binary> <scene> <evidence-dir>", "draw", async (h, { evidence }) => {
  const { rpc, evalJs, key, idle, count, waitLine, record } = h;
  await waitLine(/EXCAL ready/);
  await idle();
  const drag = async (x0, y0, x1, y1) => {
    const p = { button: 0, modifiers: 0, pointerId: 1 };
    await rpc("input.pointer", { ...p, kind: "move", x: x0, y: y0, buttons: 0 });
    await rpc("input.pointer", { ...p, kind: "down", x: x0, y: y0, buttons: 1, clickCount: 1 });
    for (let k = 1; k <= 12; k++) {
      await rpc("input.pointer", { ...p, kind: "move", x: x0 + ((x1 - x0) * k) / 12, y: y0 + ((y1 - y0) * k) / 12, buttons: 1 });
    }
    await rpc("input.pointer", { ...p, kind: "up", x: x1, y: y1, buttons: 0, clickCount: 1 });
    await idle();
  };
  const before = await count();
  // Plain bound arrow (A key), then an elbow arrow (arrow type set to elbow).
  await key("Escape", "Escape");
  await key("a", "KeyA", 0, "a");
  await drag(610, 200, 430, 650);
  await key("Escape", "Escape");
  await evalJs("window.__excal.api.updateScene({ appState: { currentItemArrowType: 'elbow' } })");
  await key("a", "KeyA", 0, "a");
  await drag(970, 350, 790, 650);
  await key("Escape", "Escape");
  // Freehand stroke (P key).
  await key("p", "KeyP", 0, "p");
  await drag(1000, 560, 1200, 600);
  await key("Escape", "Escape");
  await idle(); await sleep(500);
  const arrows = await evalJs(`JSON.stringify(window.__excal.api.getSceneElements().slice(${before}).map(e => ({
    type: e.type, elbowed: e.elbowed, start: e.startBinding, end: e.endBinding })))`);
  const made = JSON.parse(arrows);
  record("draw bound arrow, elbow arrow, freehand", made.length === 3 && made[0].start?.mode && made[1].elbowed === true && made[2].type === "freedraw", made);
  await rpc("frame.screenshot", { path: join(evidence, "drawn.png") });
});
