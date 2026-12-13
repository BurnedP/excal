// Writes a synthetic .excalidraw scene: shapes, arrows, text in three fonts,
// freehand strokes, all hand-drawn (roughness 1). Safe to screenshot and commit.
// Usage: node bench/gen-synthetic.mjs <out.excalidraw> [count=60]
import { writeFileSync } from "node:fs";

const out = process.argv[2];
const count = Number(process.argv[3] ?? 60);
if (!out) {
  console.error("usage: node bench/gen-synthetic.mjs <out.excalidraw> [count]");
  process.exit(1);
}

const COLORS = ["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00"];
const FILLS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99"];
const FONTS = [5, 6, 8]; // Excalifont, Nunito, Comic Shanns
let seed = 1;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function base(id, type, x, y, width, height, i) {
  return {
    id, type, x, y, width, height, angle: 0,
    strokeColor: COLORS[i % COLORS.length],
    backgroundColor: FILLS[i % FILLS.length],
    fillStyle: ["hachure", "solid", "cross-hatch"][i % 3],
    strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
    groupIds: [], frameId: null, roundness: type === "rectangle" ? { type: 3 } : null,
    seed: Math.floor(rand() * 1e9), version: 1, versionNonce: Math.floor(rand() * 1e9),
    isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  };
}

function text(id, x, y, value, i) {
  const fontSize = 20;
  return {
    ...base(id, "text", x, y, value.length * fontSize * 0.5, fontSize * 1.25, i),
    backgroundColor: "transparent",
    text: value, originalText: value, fontSize, fontFamily: FONTS[Math.floor(i / 6) % FONTS.length],
    textAlign: "left", verticalAlign: "top", containerId: null, autoResize: true, lineHeight: 1.25,
  };
}

function linear(id, type, x, y, i) {
  const points = type === "freedraw"
    ? Array.from({ length: 24 }, (_, k) => [k * 6, Math.sin(k / 3) * 18])
    : [[0, 0], [140, 40 * Math.sin(i)]];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    ...base(id, type, x, y, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), i),
    backgroundColor: "transparent", points, lastCommittedPoint: null,
    ...(type === "freedraw"
      ? { pressures: [], simulatePressure: true }
      : { startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: "arrow", elbowed: false }),
  };
}

const kinds = ["rectangle", "ellipse", "diamond", "arrow", "text", "freedraw"];
const elements = Array.from({ length: count }, (_, i) => {
  const kind = kinds[i % kinds.length];
  const x = (i % 10) * 180;
  const y = Math.floor(i / 10) * 150;
  if (kind === "text") return text(`t${i}`, x, y + 40, `Label ${i} hand-drawn`, i);
  if (kind === "arrow" || kind === "freedraw") return linear(`l${i}`, kind, x, y + 50, i);
  return base(`s${i}`, kind, x, y, 140, 100, i);
});

const scene = {
  type: "excalidraw", version: 2, source: "excal-spike",
  elements, appState: { viewBackgroundColor: "#ffffff", gridSize: 20 }, files: {},
};
writeFileSync(out, JSON.stringify(scene, null, 2));
console.log(`wrote ${elements.length} elements to ${out}`);
