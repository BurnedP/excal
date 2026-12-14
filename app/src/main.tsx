import "./excalidrawAssetPath";
import "./excalidrawFlags";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installWheelNormalizer } from "./input/wheel";
import { isOxreactRuntime } from "./host/oxreact";
import { installHairlineWorkaround } from "./host/oxreactCanvasWorkaround";

installWheelNormalizer(window);

// Oxreact 0.6.1 loses element bitmaps after 1 px selection outlines are
// stroked during a pan; see host/oxreactCanvasWorkaround.ts.
if (isOxreactRuntime() && typeof CanvasRenderingContext2D !== "undefined") {
  installHairlineWorkaround(CanvasRenderingContext2D.prototype as never);
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
