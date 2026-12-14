// app/vite.config.ts plus one redirect: every import of "@excalidraw/excalidraw"
// in app/ resolves to the bench shim, which imports the real package.
// Bare imports resolve from app/ (resolve.dedupe), so React and Excalidraw
// are app/'s pinned copies.
//
// EXCAL_BENCH_PROFILE=1 builds the CPU-profile variant: no minification, and
// the shim's import of the package goes to Excalidraw's own development build
// (dist/dev), the only one that keeps function names. React stays the
// production build. Use it to attribute time, not for absolute timings.
import { fileURLToPath } from "node:url";
import appConfig from "../../../app/vite.config";

const SHIM = fileURLToPath(new URL("./excalidraw-bench-shim.tsx", import.meta.url));
const EXCALIDRAW_DEV = fileURLToPath(
  new URL("../../../app/node_modules/@excalidraw/excalidraw/dist/dev/index.js", import.meta.url),
);
const PROFILE = process.env.EXCAL_BENCH_PROFILE === "1";

export default {
  ...appConfig,
  plugins: [
    ...(appConfig.plugins ?? []),
    {
      name: "excal-bench-shim",
      enforce: "pre" as const,
      resolveId(id: string, importer?: string) {
        if (id !== "@excalidraw/excalidraw") return null;
        if (importer !== SHIM) return SHIM;
        return PROFILE ? EXCALIDRAW_DEV : null;
      },
    },
  ],
  build: { ...appConfig.build, ...(PROFILE ? { minify: false } : {}) },
  resolve: { dedupe: ["react", "react-dom", "@excalidraw/excalidraw"] },
};
