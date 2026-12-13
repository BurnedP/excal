// app/vite.config.ts plus one redirect: every import of "@excalidraw/excalidraw"
// in app/ resolves to the bench shim, which imports the real package.
// Bare imports resolve from app/ (resolve.dedupe), so React and Excalidraw
// are app/'s pinned copies.
import { fileURLToPath } from "node:url";
import appConfig from "../../../app/vite.config";

const SHIM = fileURLToPath(new URL("./excalidraw-bench-shim.tsx", import.meta.url));

export default {
  ...appConfig,
  plugins: [
    ...(appConfig.plugins ?? []),
    {
      name: "excal-bench-shim",
      enforce: "pre" as const,
      resolveId(id: string, importer?: string) {
        if (id === "@excalidraw/excalidraw" && importer !== SHIM) return SHIM;
        return null;
      },
    },
  ],
  resolve: { dedupe: ["react", "react-dom", "@excalidraw/excalidraw"] },
};
