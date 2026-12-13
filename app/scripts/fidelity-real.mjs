#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { createServer } from "vite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, "..");
const SKIP_SEGMENTS = new Set([".wt", ".agy-wt", "node_modules", ".git"]);

function shouldSkipPath(fullPath) {
  const normalized = fullPath.replace(/\\/g, "/");
  return (
    normalized.includes(".wt/") ||
    normalized.includes(".agy-wt/") ||
    normalized.includes("node_modules")
  );
}

function collectExcalidrawFiles(targetPath) {
  const files = [];
  const stat = statSync(targetPath);
  if (stat.isFile()) {
    return targetPath.endsWith(".excalidraw") ? [targetPath] : [];
  }

  function walk(dir) {
    if (shouldSkipPath(`${dir}/`)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_SEGMENTS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (shouldSkipPath(full)) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".excalidraw")) {
        files.push(full);
      }
    }
  }

  walk(targetPath);
  files.sort();
  return files;
}

function mergeKeyCounts(target, incoming) {
  for (const [typeLabel, keys] of Object.entries(incoming)) {
    const bucket = target[typeLabel] ?? {};
    for (const [key, count] of Object.entries(keys)) {
      bucket[key] = (bucket[key] ?? 0) + count;
    }
    target[typeLabel] = bucket;
  }
}

function formatKeyMap(map) {
  const parts = [];
  for (const [typeLabel, keys] of Object.entries(map).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const keySummary = Object.entries(keys)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, n]) => `${k}(${n})`)
      .join(", ");
    parts.push(`${typeLabel}: ${keySummary}`);
  }
  return parts.length > 0 ? parts.join("; ") : "none";
}

function describeShape(val) {
  if (val === null) return "null";
  if (val === undefined) return "undefined";
  if (typeof val === "boolean" || typeof val === "number") return String(val);
  if (typeof val === "string") {
    return val.length <= 24 && !/\s/.test(val) ? JSON.stringify(val) : `string(len=${val.length})`;
  }
  if (Array.isArray(val)) return `Array(len=${val.length})`;
  if (typeof val === "object") {
    return `{${Object.keys(val).sort().join(",")}}`;
  }
  return typeof val;
}

function installDomGlobals() {
  const win = new Window({ url: "http://localhost:5173/" });
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.Element = win.Element;
  globalThis.HTMLElement = win.HTMLElement;
  globalThis.SVGElement = win.SVGElement;
  globalThis.Node = win.Node;
  globalThis.DOMParser = win.DOMParser;
  globalThis.location = win.location;
  globalThis.localStorage = win.localStorage;
  globalThis.matchMedia = win.matchMedia.bind(win);
  return win;
}

async function main() {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const positional = args.filter((a) => !a.startsWith("--"));

  if (positional.length === 0) {
    console.error(
      "Usage: node scripts/fidelity-real.mjs <folder-or-file> [--strict]",
    );
    process.exit(1);
  }

  const targetRoot = resolve(positional[0]);
  const files = collectExcalidrawFiles(targetRoot);

  const win = installDomGlobals();
  const server = await createServer({
    root: APP_ROOT,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true },
    ssr: { noExternal: [/@excalidraw/] },
  });

  try {
    const sceneMod = await server.ssrLoadModule("/src/scene.ts");
    const fidelityMod = await server.ssrLoadModule("/src/fidelity.ts");

    let totalElements = 0;
    let cleanFiles = 0;
    let errorFiles = 0;
    let totalDroppedLive = 0;
    let totalDroppedDeleted = 0;
    let totalDroppedKeys = 0;
    let totalChangedKeys = 0;
    let totalAddedKeys = 0;

    const aggDropped = {};
    const aggChanged = {};
    const aggAdded = {};
    const changeSamples = new Map();

    for (const filePath of files) {
      const label =
        targetRoot === filePath ? filePath : relative(targetRoot, filePath);
      try {
        const rawText = readFileSync(filePath, "utf8");
        const inputDoc = JSON.parse(rawText);
        if (!Array.isArray(inputDoc?.elements)) {
          errorFiles += 1;
          console.log(`ERROR | ${label} | missing elements array`);
          continue;
        }

        const parsed = sceneMod.parseExcalidrawScene(rawText, "light");
        const serialized = sceneMod.serializeScene(
          parsed.restored.elements,
          parsed.restored.appState,
          parsed.restored.files,
        );
        const outputDoc = JSON.parse(serialized);
        const report = fidelityMod.compareElementsFidelity(
          inputDoc.elements,
          outputDoc.elements,
        );

        totalElements += report.inputCount;
        totalDroppedLive += report.droppedElementIds.length;
        totalDroppedDeleted += report.droppedDeletedElementIds.length;
        totalDroppedKeys += report.totalDroppedKeys;
        totalChangedKeys += report.totalChangedKeys;
        totalAddedKeys += report.totalAddedKeys;

        mergeKeyCounts(aggDropped, report.droppedKeysByType);
        mergeKeyCounts(aggChanged, report.changedKeysByType);
        mergeKeyCounts(aggAdded, report.addedKeysByType);

        for (const diff of report.diffs) {
          for (const ch of diff.changedKeys) {
            const sampleKey = `${diff.type}.${ch.key}`;
            if (!changeSamples.has(sampleKey)) {
              changeSamples.set(
                sampleKey,
                `${describeShape(ch.before)} -> ${describeShape(ch.after)}`,
              );
            }
          }
        }

        const isClean =
          report.droppedElementIds.length === 0 &&
          report.totalDroppedKeys === 0 &&
          report.totalChangedKeys === 0;
        if (isClean) cleanFiles += 1;

        const status = isClean ? "OK  " : "DIFF";
        console.log(
          `${status} | ${label} | elements=${report.inputCount} droppedEl=${report.droppedElementIds.length} (deleted=${report.droppedDeletedElementIds.length}) droppedKeys=${report.totalDroppedKeys} changedKeys=${report.totalChangedKeys} addedKeys=${report.totalAddedKeys}`,
        );
        if (report.totalDroppedKeys > 0) {
          console.log(`       dropped: ${formatKeyMap(report.droppedKeysByType)}`);
        }
        if (report.totalChangedKeys > 0) {
          console.log(`       changed: ${formatKeyMap(report.changedKeysByType)}`);
        }
      } catch (err) {
        errorFiles += 1;
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`ERROR | ${label} | ${msg}`);
      }
    }

    console.log("\n=== SUMMARY ===");
    console.log(
      `files=${files.length} clean=${cleanFiles} diff=${files.length - cleanFiles - errorFiles} errors=${errorFiles} elements=${totalElements}`,
    );
    console.log(
      `droppedLiveElements=${totalDroppedLive} droppedDeletedElements=${totalDroppedDeleted} droppedKeys=${totalDroppedKeys} changedKeys=${totalChangedKeys} addedKeys=${totalAddedKeys}`,
    );
    console.log(`aggregate dropped keys: ${formatKeyMap(aggDropped)}`);
    console.log(`aggregate changed keys: ${formatKeyMap(aggChanged)}`);
    if (changeSamples.size > 0) {
      console.log("changed value shapes:");
      for (const [k, v] of Array.from(changeSamples.entries()).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        console.log(`  ${k}: ${v}`);
      }
    }
    console.log(`aggregate added keys:   ${formatKeyMap(aggAdded)}`);

    if (
      strict &&
      (errorFiles > 0 ||
        totalDroppedLive > 0 ||
        totalDroppedKeys > 0 ||
        totalChangedKeys > 0)
    ) {
      process.exitCode = 1;
    }
  } finally {
    await server.close();
    await win.close();
  }
}

await main();
