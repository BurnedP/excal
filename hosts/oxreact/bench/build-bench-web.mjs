// Builds app/ with the bench shim into hosts/oxreact/web-bench, using app/'s
// own vite (app/ owns the dependency pins).
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "../../../app");
execFileSync("node", [join(app, "scripts/copy-fonts.mjs")], { stdio: "inherit" });
execFileSync(
  join(app, "node_modules/.bin/vite"),
  ["build", app, "--config", join(here, "vite.bench.config.ts"), "--outDir", join(here, "../web-bench"), "--emptyOutDir"],
  { stdio: "inherit", cwd: app },
);
