#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const NUMERIC_BASE_FIELDS = [
  "x", "y", "width", "height", "angle", "strokeWidth",
  "roughness", "opacity", "seed", "version", "versionNonce", "updated",
];

const STRING_BASE_FIELDS = [
  "id", "type", "strokeColor", "backgroundColor", "fillStyle", "strokeStyle",
];

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkEnvelope(data, errors) {
  if (!isPlainObject(data)) {
    errors.push("Top-level JSON value must be an object");
    return false;
  }
  if (data.type !== "excalidraw") errors.push(`Expected type "excalidraw", got ${JSON.stringify(data.type)}`);
  if (data.version !== 2) errors.push(`Expected version 2, got ${JSON.stringify(data.version)}`);
  if (!Array.isArray(data.elements)) {
    errors.push("Top-level elements must be an array");
    return false;
  }
  if (!isPlainObject(data.appState)) errors.push("Top-level appState must be an object");
  if (!isPlainObject(data.files)) errors.push("Top-level files must be an object");
  return true;
}

function checkBaseElement(el, idx, errors) {
  if (!isPlainObject(el)) {
    errors.push(`Element #${idx} is not an object`);
    return false;
  }
  for (const field of STRING_BASE_FIELDS) {
    if (typeof el[field] !== "string" || (field === "id" && el[field].length === 0)) {
      errors.push(`Element #${idx} (${el.id || "no-id"}) has invalid string field "${field}"`);
    }
  }
  for (const field of NUMERIC_BASE_FIELDS) {
    if (!isFiniteNum(el[field])) {
      errors.push(`Element #${idx} (${el.id}) has invalid numeric field "${field}"`);
    }
  }
  if (typeof el.isDeleted !== "boolean") errors.push(`Element #${idx} (${el.id}) missing boolean isDeleted`);
  if (typeof el.locked !== "boolean") errors.push(`Element #${idx} (${el.id}) missing boolean locked`);
  if (!Array.isArray(el.groupIds) || el.groupIds.some((g) => typeof g !== "string")) {
    errors.push(`Element #${idx} (${el.id}) has invalid groupIds`);
  }
  if (el.frameId !== null && el.frameId !== undefined && typeof el.frameId !== "string") {
    errors.push(`Element #${idx} (${el.id}) has invalid frameId`);
  }
  if (el.boundElements !== null && el.boundElements !== undefined && !Array.isArray(el.boundElements)) {
    errors.push(`Element #${idx} (${el.id}) has invalid boundElements`);
  }
  return true;
}

function checkArrow(el, byId, errors) {
  if (!Array.isArray(el.points) || el.points.length < 2) {
    errors.push(`Arrow ${el.id} must have at least 2 points`);
  } else {
    const p0 = el.points[0];
    if (!Array.isArray(p0) || p0.length < 2 || p0[0] !== 0 || p0[1] !== 0) {
      errors.push(`Arrow ${el.id} first point must be [0, 0]`);
    }
    for (let i = 0; i < el.points.length; i++) {
      const pt = el.points[i];
      if (!Array.isArray(pt) || pt.length < 2 || !isFiniteNum(pt[0]) || !isFiniteNum(pt[1])) {
        errors.push(`Arrow ${el.id} has invalid point at index ${i}`);
        break;
      }
    }
  }
  for (const side of ["startBinding", "endBinding"]) {
    const binding = el[side];
    if (!binding) continue;
    if (!isPlainObject(binding) || typeof binding.elementId !== "string" || binding.elementId.length === 0) {
      errors.push(`Arrow ${el.id} has invalid ${side}`);
      continue;
    }
    const target = byId.get(binding.elementId);
    if (!target) {
      errors.push(`Arrow ${el.id} ${side} targets missing element`);
      continue;
    }
    const listed = Array.isArray(target.boundElements) &&
      target.boundElements.some((be) => be.id === el.id && be.type === "arrow");
    if (!listed) {
      errors.push(`Arrow ${el.id} ${side} target does not list arrow in boundElements`);
    }
  }
}

function checkText(el, byId, errors) {
  if (typeof el.text !== "string") errors.push(`Text ${el.id} missing string text`);
  if (typeof el.originalText !== "string") errors.push(`Text ${el.id} missing string originalText`);
  if (!isFiniteNum(el.fontSize) || el.fontSize <= 0) errors.push(`Text ${el.id} has invalid fontSize`);
  if (!isFiniteNum(el.fontFamily)) errors.push(`Text ${el.id} has invalid fontFamily`);
  if (!isFiniteNum(el.lineHeight) || el.lineHeight <= 0) errors.push(`Text ${el.id} has invalid lineHeight`);
  if (el.containerId !== null && el.containerId !== undefined) {
    if (typeof el.containerId !== "string") {
      errors.push(`Text ${el.id} has non-string containerId`);
      return;
    }
    const container = byId.get(el.containerId);
    if (!container) {
      errors.push(`Text ${el.id} containerId targets missing element`);
      return;
    }
    const listed = Array.isArray(container.boundElements) &&
      container.boundElements.some((be) => be.id === el.id && be.type === "text");
    if (!listed) {
      errors.push(`Text ${el.id} container does not list text in boundElements`);
    }
  }
}

function checkBoundElements(el, byId, errors, warnings) {
  if (!Array.isArray(el.boundElements) || el.boundElements.length === 0) return;
  const seen = new Set();
  for (const be of el.boundElements) {
    if (!isPlainObject(be) || typeof be.id !== "string" || typeof be.type !== "string") {
      errors.push(`Element ${el.id} has malformed boundElements entry`);
      continue;
    }
    if (seen.has(be.id)) {
      errors.push(`Element ${el.id} has duplicate boundElements entry`);
      continue;
    }
    seen.add(be.id);
    const child = byId.get(be.id);
    if (!child) {
      errors.push(`Element ${el.id} boundElements references missing element`);
      continue;
    }
    if (child.type !== be.type) {
      errors.push(`Element ${el.id} boundElements type mismatch (${be.type} vs ${child.type})`);
      continue;
    }
    if (be.type === "text" && child.containerId !== el.id) {
      errors.push(`Element ${el.id} lists text in boundElements whose containerId does not point back`);
    }
    if (be.type === "arrow") {
      const pointsBack = child.startBinding?.elementId === el.id || child.endBinding?.elementId === el.id;
      if (!pointsBack) {
        warnings.push(`Element ${el.id} has stale arrow entry in boundElements (arrow does not bind back)`);
      }
    }
  }
}

export function validateDocument(data) {
  const errors = [];
  const warnings = [];
  if (!checkEnvelope(data, errors)) {
    return { ok: false, errors, warnings, stats: null };
  }

  const byId = new Map();
  const byType = {};
  let boundArrows = 0;
  let boundTexts = 0;

  for (let i = 0; i < data.elements.length; i++) {
    const el = data.elements[i];
    if (!checkBaseElement(el, i, errors)) continue;
    if (byId.has(el.id)) {
      errors.push(`Duplicate element id at index ${i}`);
    } else {
      byId.set(el.id, el);
    }
    byType[el.type] = (byType[el.type] || 0) + 1;
  }

  for (const el of data.elements) {
    if (!isPlainObject(el)) continue;
    if (typeof el.frameId === "string") {
      const frame = byId.get(el.frameId);
      if (!frame || frame.type !== "frame") {
        errors.push(`Element ${el.id} frameId does not reference a valid frame`);
      }
    }
    if (el.type === "arrow") {
      checkArrow(el, byId, errors);
      if (el.startBinding || el.endBinding) boundArrows++;
    }
    if (el.type === "text") {
      checkText(el, byId, errors);
      if (el.containerId) boundTexts++;
    }
    checkBoundElements(el, byId, errors, warnings);
  }

  const stats = {
    total: data.elements.length,
    byType,
    boundArrows,
    boundTexts,
  };
  return { ok: errors.length === 0, errors, warnings, stats };
}

function parseArgs(argv) {
  const opts = { strict: false, json: false, files: [] };
  for (const arg of argv) {
    if (arg === "--strict") opts.strict = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node bench/validate-fixture.mjs [--strict] [--json] <file> [...]");
      process.exit(0);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }
  if (opts.files.length === 0) throw new Error("Provide at least one .excalidraw file path");
  return opts;
}

function validateFile(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8");
    const data = JSON.parse(raw);
    return { file: filePath, ...validateDocument(data) };
  } catch (err) {
    return { file: filePath, ok: false, errors: [`Read/parse failed: ${err.message}`], warnings: [], stats: null };
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const results = opts.files.map(validateFile);
  const allPassed = results.every((r) => r.ok && (!opts.strict || r.warnings.length === 0));

  if (opts.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      const passed = r.ok && (!opts.strict || r.warnings.length === 0);
      const status = passed ? "PASS" : "FAIL";
      const summary = r.stats
        ? `elements=${r.stats.total} boundArrows=${r.stats.boundArrows} boundTexts=${r.stats.boundTexts}`
        : "unparsed";
      console.log(`${status} ${r.file} (${summary}, errors=${r.errors.length}, warnings=${r.warnings.length})`);
      for (const e of r.errors.slice(0, 10)) console.log(`  ERROR: ${e}`);
      if (r.errors.length > 10) console.log(`  ... and ${r.errors.length - 10} more errors`);
      for (const w of r.warnings.slice(0, 10)) console.log(`  WARN:  ${w}`);
      if (r.warnings.length > 10) console.log(`  ... and ${r.warnings.length - 10} more warnings`);
    }
  }
  process.exit(allPassed ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
