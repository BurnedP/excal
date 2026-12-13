import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(__dirname, "..");
const sourceDir = resolve(
  appRoot,
  "node_modules/@excalidraw/excalidraw/dist/prod/fonts",
);
const targetDir = resolve(appRoot, "public/fonts");

if (!existsSync(sourceDir)) {
  console.error(
    `[copy-fonts] Missing Excalidraw fonts at ${sourceDir}. Run npm install first.`,
  );
  process.exit(1);
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });
cpSync(sourceDir, targetDir, { recursive: true });
