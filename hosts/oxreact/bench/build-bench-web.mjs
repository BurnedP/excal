// Builds app/ with the bench shim into hosts/oxreact/web-bench (or the
// directory given as the first argument, relative to hosts/oxreact), using
// app/'s own vite (app/ owns the dependency pins).
//   node bench/build-bench-web.mjs [outDir]
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "../../../app");
const outDir = resolve(join(here, ".."), process.argv[2] ?? "web-bench");
execFileSync("node", [join(app, "scripts/copy-fonts.mjs")], { stdio: "inherit" });
execFileSync(
  join(app, "node_modules/.bin/vite"),
  ["build", app, "--config", join(here, "vite.bench.config.ts"), "--outDir", outDir, "--emptyOutDir"],
  { stdio: "inherit", cwd: app },
);
