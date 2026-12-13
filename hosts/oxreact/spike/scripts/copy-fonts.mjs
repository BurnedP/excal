// Copies Excalidraw's font files next to the built app so the runtime never
// fetches them from a CDN. window.EXCALIDRAW_ASSET_PATH = "/" points at them.
// Run before `vite` (dev) and after `vite build` (into dist/).
import { cpSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const target = join(root, process.argv[2] ?? "public", "fonts");

if (!existsSync(source)) {
  console.error(`copy-fonts: ${source} is missing; run npm install`);
  process.exit(1);
}
cpSync(source, target, { recursive: true });
console.log(`copy-fonts: ${source} -> ${target}`);
