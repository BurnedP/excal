#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const BASE_UPDATED_MS = 1740000000000;
const LINE_HEIGHT = 1.25;
const CLUSTER_W = 1680;
const CLUSTER_H = 1140;
const CLUSTER_GAP = 240;

const STROKE_COLORS = [
  "#1e1e1e", "#1971c2", "#2f9e44", "#e03131", "#f08c00",
  "#6741d9", "#0c8599", "#495057", "#9c36b5", "#5c940d", "#c2255c",
];

const BG_COLORS = [
  "#a5d8ff", "#b2f2bb", "#ffec99", "#ffc9c9", "#d0bfff", "#e9ecef", "#c5f6fa",
];

const WORDS = [
  "alpha", "beta", "gamma", "delta", "sigma", "kappa", "omega", "lambda",
  "vector", "matrix", "ledger", "broker", "worker", "router", "buffer", "stream",
  "cluster", "replica", "shard", "cache", "queue", "index", "codec", "parser",
  "bridge", "proxy", "vault", "metric", "trace", "signal", "packet", "frame",
  "module", "layer", "stage", "phase", "scope", "guard", "anchor", "portal",
  "kernel", "socket", "channel", "beacon", "cursor", "handle", "record", "schema",
];

const FONT_SIZE_WEIGHTS = [
  [13, 12], [14, 17], [15, 17], [16, 13], [17, 2], [18, 8], [19, 3],
  [20, 18], [22, 6], [24, 1], [26, 1], [30, 1], [40, 1],
];

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (n) => Math.round(n * 100) / 100;
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
const randSeed = (rng) => Math.max(1, Math.floor(rng() * 0x7fffffff));
const pick = (rng, list) => list[Math.floor(rng() * list.length)];

function pickWeighted(rng, pairs) {
  const total = pairs.reduce((sum, [, w]) => sum + w, 0);
  let target = rng() * total;
  for (const [val, w] of pairs) {
    target -= w;
    if (target <= 0) return val;
  }
  return pairs[pairs.length - 1][0];
}

function makeId(prefix, seq, rng) {
  const hex = Math.floor(rng() * 0xffffffff).toString(16).padStart(8, "0");
  return `${prefix}_${String(seq).padStart(5, "0")}_${hex}`;
}

function makeLorem(rng, lines, wordsPerLineMin, wordsPerLineMax) {
  const out = [];
  for (let i = 0; i < lines; i++) {
    const count = randInt(rng, wordsPerLineMin, wordsPerLineMax);
    const words = Array.from({ length: count }, () => pick(rng, WORDS));
    words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    out.push(words.join(" "));
  }
  return out.join("\n");
}

function computeBudget(total) {
  if (total < 1) throw new Error("--elements must be a positive integer");
  const frames = total >= 40 ? Math.max(2, Math.min(20, Math.round(total / 220))) : 0;
  const shapes = Math.min(total - frames, Math.max(1, Math.round(total * 0.228)));
  const arrows = Math.min(total - frames - shapes, Math.round(total * 0.205));
  const texts = total - frames - shapes - arrows;
  return { frames, shapes, arrows, texts };
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function makeFractionalIndex(seq) {
  if (seq < 62) return `a${BASE62[seq]}`;
  const b = seq - 62;
  if (b < 62 * 62) {
    return `b${BASE62[Math.floor(b / 62)]}${BASE62[b % 62]}`;
  }
  const c = b - 62 * 62;
  return `c${BASE62[Math.floor(c / (62 * 62))]}${BASE62[Math.floor((c / 62) % 62)]}${BASE62[c % 62]}`;
}

function baseFields(id, type, geom, style, seq, rng, frameId, bindings = "legacy") {
  const base = {
    id,
    type,
    x: r2(geom.x),
    y: r2(geom.y),
    width: r2(geom.width),
    height: r2(geom.height),
    angle: 0,
    strokeColor: style.strokeColor,
    backgroundColor: style.backgroundColor,
    fillStyle: "solid",
    strokeWidth: style.strokeWidth,
    strokeStyle: style.strokeStyle,
    roughness: style.roughness,
    opacity: 100,
    groupIds: [],
    frameId,
    roundness: style.roundness,
    seed: randSeed(rng),
    version: randInt(rng, 1, 6),
    versionNonce: randSeed(rng),
    isDeleted: false,
    boundElements: [],
    updated: BASE_UPDATED_MS + seq * 1000,
    link: null,
    locked: false,
  };
  if (bindings === "new") {
    return { ...base, created: BASE_UPDATED_MS + seq * 1000 };
  }
  return base;
}

function buildClusters(shapeCount, frameCount, rng, bindings = "legacy") {
  const targetPerCluster = 16;
  const count = Math.max(1, frameCount, Math.ceil(shapeCount / targetPerCluster));
  const cols = Math.ceil(Math.sqrt(count));
  const clusters = [];
  const frames = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * (CLUSTER_W + CLUSTER_GAP);
    const y = row * (CLUSTER_H + CLUSTER_GAP);
    let frameId = null;
    if (i < frameCount) {
      frameId = makeId("frm", i + 1, rng);
      const geom = { x: x - 40, y: y - 40, width: CLUSTER_W + 80, height: CLUSTER_H + 80 };
      const style = {
        strokeColor: "#bbbbbb",
        backgroundColor: "transparent",
        strokeWidth: 2,
        strokeStyle: "solid",
        roughness: 0,
        roundness: null,
      };
      frames.push({ ...baseFields(frameId, "frame", geom, style, i + 1, rng, null, bindings), name: `Cluster ${i + 1}` });
    }
    clusters.push({ index: i, col, row, x, y, width: CLUSTER_W, height: CLUSTER_H, frameId });
  }
  return { clusters, frames };
}

function shapeKind(rng, isBackdrop) {
  if (isBackdrop) return "rectangle";
  const r = rng();
  if (r < 0.81) return "rectangle";
  if (r < 0.91) return "ellipse";
  return "diamond";
}

function shapeGeometry(type, isBackdrop, slotX, slotY, cluster, rng) {
  if (isBackdrop) {
    const width = randInt(rng, 920, 1520);
    const height = randInt(rng, 420, 740);
    const x = cluster.x + randInt(rng, 20, Math.max(20, cluster.width - width - 20));
    const y = cluster.y + randInt(rng, 70, Math.max(70, cluster.height - height - 20));
    return { x, y, width, height };
  }
  if (type === "ellipse") {
    return { x: slotX, y: slotY, width: randInt(rng, 150, 260), height: randInt(rng, 80, 130) };
  }
  if (type === "diamond") {
    return { x: slotX, y: slotY, width: randInt(rng, 150, 220), height: randInt(rng, 100, 160) };
  }
  const smallBadge = rng() < 0.16;
  const width = smallBadge ? randInt(rng, 72, 160) : randInt(rng, 190, 380);
  const height = smallBadge ? randInt(rng, 32, 50) : randInt(rng, 64, 140);
  return { x: slotX, y: slotY, width, height };
}

function buildShapes(shapeCount, clusters, startSeq, rng, bindings = "legacy") {
  const backdrops = [];
  const nodes = [];
  const slotsPerCluster = new Map();
  for (let i = 0; i < shapeCount; i++) {
    const cluster = clusters[i % clusters.length];
    const slot = slotsPerCluster.get(cluster.index) || 0;
    slotsPerCluster.set(cluster.index, slot + 1);
    const isBackdrop = slot === 0 && shapeCount >= 12 && rng() < 0.7;
    const type = shapeKind(rng, isBackdrop);
    const localCol = (isBackdrop ? 0 : slot % 4);
    const localRow = (isBackdrop ? 0 : Math.floor(slot / 4));
    const slotX = cluster.x + 60 + localCol * 390 + randInt(rng, -18, 18);
    const slotY = cluster.y + 100 + localRow * 220 + randInt(rng, -14, 14);
    const geom = shapeGeometry(type, isBackdrop, slotX, slotY, cluster, rng);
    const useFill = isBackdrop ? rng() < 0.3 : rng() < 0.65;
    const style = {
      strokeColor: pick(rng, STROKE_COLORS),
      backgroundColor: useFill ? pick(rng, BG_COLORS) : "transparent",
      strokeWidth: rng() < 0.96 ? 2 : 1,
      strokeStyle: isBackdrop ? (rng() < 0.65 ? "dashed" : "solid") : (rng() < 0.22 ? "dashed" : "solid"),
      roughness: 1,
      roundness: type === "ellipse" ? { type: 2 } : (rng() < 0.9 ? { type: 3 } : null),
    };
    const id = makeId("shp", i + 1, rng);
    const el = baseFields(id, type, geom, style, startSeq + i, rng, cluster.frameId, bindings);
    const meta = { el, clusterIndex: cluster.index, isBackdrop };
    if (isBackdrop) backdrops.push(meta);
    else nodes.push(meta);
  }
  return { backdrops, nodes };
}

function edgePoint(shape, vx, vy, gap) {
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const hw = Math.max(1, shape.width / 2);
  const hh = Math.max(1, shape.height / 2);
  const len = Math.hypot(vx, vy) || 1;
  const ux = vx / len;
  const uy = vy / len;
  let t;
  if (shape.type === "ellipse") {
    t = 1 / Math.hypot(ux / hw, uy / hh);
  } else if (shape.type === "diamond") {
    t = 1 / (Math.abs(ux) / hw + Math.abs(uy) / hh);
  } else {
    const tx = Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Infinity;
    const ty = Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Infinity;
    t = Math.min(tx, ty);
  }
  return [r2(cx + ux * (t + gap)), r2(cy + uy * (t + gap))];
}

function buildArrowPoints(dx, dy, rng) {
  const mode = rng();
  if (mode < 0.84) return [[0, 0], [r2(dx), r2(dy)]];
  if (mode < 0.94) return [[0, 0], [r2(dx * 0.5), r2(dy * 0.2)], [r2(dx), r2(dy)]];
  return [[0, 0], [r2(dx * 0.5), 0], [r2(dx * 0.5), r2(dy)], [r2(dx), r2(dy)]];
}

function pointsBounds(points) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    width: r2(Math.max(...xs) - Math.min(...xs)),
    height: r2(Math.max(...ys) - Math.min(...ys)),
  };
}

function pickArrowStyle(rng) {
  const endRoll = rng();
  const endArrowhead = endRoll < 0.81 ? "arrow" : (endRoll < 0.83 ? "triangle" : null);
  const startArrowhead = rng() < 0.025 ? "arrow" : null;
  const widthRoll = rng();
  const strokeWidth = widthRoll < 0.97 ? 1 : (widthRoll < 0.992 ? 2 : 4);
  return {
    strokeColor: pick(rng, STROKE_COLORS),
    backgroundColor: "transparent",
    strokeWidth,
    strokeStyle: rng() < 0.34 ? "dashed" : "solid",
    roughness: 1,
    roundness: rng() < 0.02 ? { type: 2 } : null,
    startArrowhead,
    endArrowhead,
  };
}

function buildElbowPoints(dx, dy) {
  const midX = r2(dx * 0.5);
  return [[0, 0], [midX, 0], [midX, r2(dy)], [r2(dx), r2(dy)]];
}

function fixedPointForEdge(shape, px, py) {
  const fx = shape.width > 0 ? (px - shape.x) / shape.width : 0.5;
  const fy = shape.height > 0 ? (py - shape.y) / shape.height : 0.5;
  return [
    r2(Math.max(0, Math.min(1, fx))),
    r2(Math.max(0, Math.min(1, fy))),
  ];
}

function createBoundArrowSpec(idx, nodes, byCluster, rng, bindings = "legacy") {
  const srcMeta = nodes[idx % nodes.length];
  const sameCluster = byCluster.get(srcMeta.clusterIndex) || [];
  const pool = rng() < 0.25 || sameCluster.length < 2 ? nodes : sameCluster;
  let dstMeta = pick(rng, pool);
  if (dstMeta.el.id === srcMeta.el.id) dstMeta = nodes[(idx + 1) % nodes.length];
  const gap = pick(rng, [4, 6, 8]);
  const scx = srcMeta.el.x + srcMeta.el.width / 2;
  const scy = srcMeta.el.y + srcMeta.el.height / 2;
  const dcx = dstMeta.el.x + dstMeta.el.width / 2;
  const dcy = dstMeta.el.y + dstMeta.el.height / 2;
  const [sx, sy] = edgePoint(srcMeta.el, dcx - scx, dcy - scy, gap);
  const [ex, ey] = edgePoint(dstMeta.el, scx - dcx, scy - dcy, gap);
  const frameId = srcMeta.el.frameId === dstMeta.el.frameId ? srcMeta.el.frameId : null;

  if (bindings === "new") {
    const startMode = idx % 3 === 1 ? "inside" : "orbit";
    const endMode = idx % 4 === 2 ? "inside" : "orbit";
    return {
      x: sx,
      y: sy,
      dx: ex - sx,
      dy: ey - sy,
      startBinding: {
        elementId: srcMeta.el.id,
        mode: startMode,
        fixedPoint: fixedPointForEdge(srcMeta.el, sx, sy),
      },
      endBinding: {
        elementId: dstMeta.el.id,
        mode: endMode,
        fixedPoint: fixedPointForEdge(dstMeta.el, ex, ey),
      },
      frameId,
    };
  }

  return {
    x: sx,
    y: sy,
    dx: ex - sx,
    dy: ey - sy,
    startBinding: { elementId: srcMeta.el.id, focus: 0, gap },
    endBinding: { elementId: dstMeta.el.id, focus: 0, gap },
    frameId,
  };
}

function createFreeArrowSpec(idx, clusters, rng) {
  const cluster = clusters[idx % clusters.length];
  let dx = randInt(rng, -280, 420);
  const dy = randInt(rng, -220, 320);
  if (Math.abs(dx) < 30 && Math.abs(dy) < 30) dx = 180;
  return {
    x: cluster.x + randInt(rng, 40, cluster.width - 200),
    y: cluster.y + randInt(rng, 80, cluster.height - 160),
    dx,
    dy,
    startBinding: null,
    endBinding: null,
    frameId: cluster.frameId,
  };
}

function buildArrows(arrowCount, nodes, clusters, startSeq, rng, bindings = "legacy") {
  const arrows = [];
  const boundMap = new Map();
  const addBound = (targetId, ref) => {
    boundMap.set(targetId, [...(boundMap.get(targetId) || []), ref]);
  };
  const byCluster = new Map();
  for (const n of nodes) {
    byCluster.set(n.clusterIndex, [...(byCluster.get(n.clusterIndex) || []), n]);
  }
  const boundTarget = nodes.length >= 2 ? Math.round(arrowCount * 0.42) : 0;

  for (let i = 0; i < arrowCount; i++) {
    const id = makeId("arr", i + 1, rng);
    const style = pickArrowStyle(rng);
    const isBound = i < boundTarget;
    const spec = isBound
      ? createBoundArrowSpec(i, nodes, byCluster, rng, bindings)
      : createFreeArrowSpec(i, clusters, rng);
    if (spec.startBinding && spec.endBinding) {
      addBound(spec.startBinding.elementId, { id, type: "arrow" });
      addBound(spec.endBinding.elementId, { id, type: "arrow" });
    }
    const isElbow = bindings === "new" && isBound && i % 2 === 0;
    const arrowStyle = isElbow ? { ...style, roundness: null } : style;
    const points = isElbow
      ? buildElbowPoints(spec.dx, spec.dy)
      : buildArrowPoints(spec.dx, spec.dy, rng);
    const { width, height } = pointsBounds(points);
    const base = baseFields(
      id,
      "arrow",
      { x: spec.x, y: spec.y, width, height },
      arrowStyle,
      startSeq + i,
      rng,
      spec.frameId,
      bindings,
    );
    if (bindings === "new") {
      const fixedSegments =
        isElbow && i === 0
          ? [{ index: 2, start: points[1], end: points[2] }]
          : null;
      arrows.push({
        ...base,
        points,
        startBinding: spec.startBinding,
        endBinding: spec.endBinding,
        startArrowhead: arrowStyle.startArrowhead,
        endArrowhead: arrowStyle.endArrowhead,
        elbowed: isElbow,
        ...(isElbow
          ? {
              fixedSegments,
              startIsSpecial: false,
              endIsSpecial: false,
            }
          : {}),
      });
    } else {
      arrows.push({
        ...base,
        points,
        lastCommittedPoint: null,
        startBinding: spec.startBinding,
        endBinding: spec.endBinding,
        startArrowhead: arrowStyle.startArrowhead,
        endArrowhead: arrowStyle.endArrowhead,
        elbowed: false,
      });
    }
  }
  return { arrows, boundMap };
}

function measureText(text, fontSize) {
  const lines = text.split("\n");
  const maxChars = Math.max(...lines.map((l) => l.length));
  return {
    width: r2(Math.max(24, maxChars * fontSize * 0.56)),
    height: r2(lines.length * fontSize * LINE_HEIGHT),
  };
}

function makeTextElement(id, text, geom, opts, seq, rng, bindings = "legacy") {
  const style = {
    strokeColor: opts.strokeColor,
    backgroundColor: "transparent",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 1,
    roundness: null,
  };
  const el = {
    ...baseFields(id, "text", geom, style, seq, rng, opts.frameId, bindings),
    text,
    fontSize: opts.fontSize,
    fontFamily: opts.fontFamily,
    textAlign: opts.textAlign,
    verticalAlign: opts.verticalAlign,
    containerId: opts.containerId,
    originalText: text,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
  };
  if (bindings === "new") {
    return { ...el, baseFontSize: null, labelPosition: null };
  }
  return el;
}

function createBoundText(shape, idx, seq, rng, bindings = "legacy") {
  const id = makeId("txt", idx + 1, rng);
  const fontSize = shape.height < 64 ? 14 : pick(rng, [14, 15, 16, 18]);
  const lines = shape.height >= 92 && rng() < 0.4 ? 2 : 1;
  const maxWords = Math.max(1, Math.min(3, Math.floor((shape.width - 28) / (fontSize * 4.2))));
  const text = makeLorem(rng, lines, 1, maxWords);
  const measured = measureText(text, fontSize);
  const width = Math.min(measured.width, r2(shape.width - 16));
  const height = Math.min(measured.height, r2(shape.height - 12));
  const geom = {
    x: shape.x + (shape.width - width) / 2,
    y: shape.y + (shape.height - height) / 2,
    width,
    height,
  };
  return makeTextElement(id, text, geom, {
    strokeColor: "#1e1e1e",
    fontSize,
    fontFamily: rng() < 0.935 ? 5 : 8,
    textAlign: "center",
    verticalAlign: "middle",
    containerId: shape.id,
    frameId: shape.frameId,
  }, seq, rng, bindings);
}

function createFreeText(freeIdx, idx, clusters, seq, rng, bindings = "legacy") {
  const cluster = clusters[freeIdx % clusters.length];
  const id = makeId("txt", idx + 1, rng);
  const isTitle = freeIdx < clusters.length;
  const isLongNote = !isTitle && rng() < 0.09;
  const fontSize = isTitle
    ? pick(rng, [24, 26, 30, 40])
    : (isLongNote ? pick(rng, [13, 14, 15]) : pickWeighted(rng, FONT_SIZE_WEIGHTS));
  const lines = isTitle ? 1 : (isLongNote ? randInt(rng, 4, 10) : (rng() < 0.72 ? 1 : randInt(rng, 2, 3)));
  const text = isTitle
    ? `Section ${cluster.index + 1} ${makeLorem(rng, 1, 2, 3)}`
    : makeLorem(rng, lines, isLongNote ? 4 : 1, isLongNote ? 8 : 5);
  const { width, height } = measureText(text, fontSize);
  const geom = {
    x: isTitle ? cluster.x + 24 : cluster.x + randInt(rng, 24, Math.max(24, cluster.width - 260)),
    y: isTitle ? cluster.y + 18 : cluster.y + randInt(rng, 70, Math.max(70, cluster.height - 120)),
    width,
    height,
  };
  return makeTextElement(id, text, geom, {
    strokeColor: pick(rng, STROKE_COLORS),
    fontSize,
    fontFamily: rng() < 0.935 ? 5 : 8,
    textAlign: "left",
    verticalAlign: "top",
    containerId: null,
    frameId: cluster.frameId,
  }, seq, rng, bindings);
}

function buildTexts(textCount, nodes, clusters, startSeq, rng, bindings = "legacy") {
  const texts = [];
  const textBoundMap = new Map();
  const eligible = nodes.filter((n) => n.el.width >= 110 && n.el.height >= 44);
  const boundLimit = Math.min(textCount, Math.round(eligible.length * 0.65));

  for (let i = 0; i < boundLimit; i++) {
    const shape = eligible[i].el;
    const el = createBoundText(shape, i, startSeq + i, rng, bindings);
    texts.push(el);
    textBoundMap.set(shape.id, [{ id: el.id, type: "text" }]);
  }
  for (let i = boundLimit; i < textCount; i++) {
    texts.push(createFreeText(i - boundLimit, i, clusters, startSeq + i, rng, bindings));
  }
  return { texts, textBoundMap };
}

function buildGroupAssignments(nodes, texts, rng, bindings = "legacy") {
  const groupById = new Map();
  const groupCount = Math.max(
    bindings === "new" && nodes.length >= 2 ? 1 : 0,
    Math.floor(nodes.length / 22),
  );
  const textByContainer = new Map();
  for (const t of texts) {
    if (t.containerId) textByContainer.set(t.containerId, t.id);
  }
  let cursor = 0;
  for (let g = 0; g < groupCount; g++) {
    const size = Math.min(nodes.length - cursor, randInt(rng, 2, 3));
    if (size < 2) break;
    const groupId = makeId("grp", g + 1, rng);
    for (let k = 0; k < size; k++) {
      const shapeId = nodes[cursor++].el.id;
      groupById.set(shapeId, [groupId]);
      const boundTextId = textByContainer.get(shapeId);
      if (boundTextId) groupById.set(boundTextId, [groupId]);
    }
  }
  return groupById;
}

export function generateFixture(totalElements, seed, options = {}) {
  const bindings = options.bindings ?? "legacy";
  const rng = mulberry32(seed);
  const budget = computeBudget(totalElements);
  const { clusters, frames } = buildClusters(budget.shapes, budget.frames, rng, bindings);
  const { backdrops, nodes } = buildShapes(budget.shapes, clusters, frames.length + 1, rng, bindings);
  const { arrows, boundMap } = buildArrows(budget.arrows, nodes, clusters, frames.length + budget.shapes + 1, rng, bindings);
  const { texts, textBoundMap } = buildTexts(budget.texts, nodes, clusters, frames.length + budget.shapes + budget.arrows + 1, rng, bindings);
  const groupById = buildGroupAssignments(nodes, texts, rng, bindings);

  let rawElements;
  if (bindings === "new") {
    const boundTextByContainer = new Map();
    const freeTexts = [];
    for (const t of texts) {
      if (t.containerId) boundTextByContainer.set(t.containerId, t);
      else freeTexts.push(t);
    }
    rawElements = [...frames, ...backdrops.map((b) => b.el)];
    for (const n of nodes) {
      rawElements.push(n.el);
      const bt = boundTextByContainer.get(n.el.id);
      if (bt) rawElements.push(bt);
    }
    rawElements.push(...arrows, ...freeTexts);
  } else {
    rawElements = [
      ...frames,
      ...backdrops.map((b) => b.el),
      ...nodes.map((n) => n.el),
      ...arrows,
      ...texts,
    ];
  }

  const elements = rawElements.map((el, idx) => {
    const bound = [...(textBoundMap.get(el.id) || []), ...(boundMap.get(el.id) || [])];
    const groupIds = groupById.get(el.id) || el.groupIds;
    const withIndex = bindings === "new" ? { ...el, index: makeFractionalIndex(idx) } : el;
    if (bound.length === 0 && groupIds === el.groupIds) return withIndex;
    return { ...withIndex, boundElements: bound, groupIds };
  });

  return {
    type: "excalidraw",
    version: 2,
    source: "excal-bench",
    elements,
    appState:
      bindings === "new"
        ? {
            gridSize: 20,
            gridStep: 5,
            gridModeEnabled: false,
            viewBackgroundColor: "#ffffff",
            lockedMultiSelections: {},
          }
        : {
            gridSize: null,
            viewBackgroundColor: "#ffffff",
          },
    files: {},
  };
}

function parseArgs(argv) {
  const args = { elements: 663, seed: 1, out: null, bindings: "legacy", help: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else if (flag === "--elements") {
      args.elements = Number(argv[++i]);
    } else if (flag === "--seed") {
      args.seed = Number(argv[++i]);
    } else if (flag === "--out") {
      args.out = argv[++i];
    } else if (flag === "--bindings") {
      args.bindings = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  if (!Number.isInteger(args.elements) || args.elements < 1) {
    throw new Error("--elements must be a positive integer");
  }
  if (!Number.isInteger(args.seed)) {
    throw new Error("--seed must be an integer");
  }
  if (args.bindings !== "legacy" && args.bindings !== "new") {
    throw new Error('--bindings must be "legacy" or "new"');
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: node bench/gen-fixture.mjs --elements <N> [--seed <S>] [--bindings legacy|new] [--out <path>]");
    process.exit(0);
  }
  const doc = generateFixture(args.elements, args.seed, { bindings: args.bindings });
  const json = `${JSON.stringify(doc, null, 2)}\n`;
  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, json, "utf8");
    console.log(`Generated ${doc.elements.length} elements (seed=${args.seed}, bindings=${args.bindings}) -> ${args.out}`);
  } else {
    process.stdout.write(json);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
