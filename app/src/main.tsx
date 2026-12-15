import "./excalidrawAssetPath";
import "./excalidrawFlags";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installWheelNormalizer } from "./input/wheel";
import { isOxreactRuntime } from "./host/oxreact";
import { installHairlineWorkaround } from "./host/oxreactCanvasWorkaround";
import { installScaledClearWorkaround, needsScaledClearWorkaround } from "./host/oxreactClearWorkaround";

installWheelNormalizer(window);

// Oxreact 0.6.1 loses element bitmaps after 1 px selection outlines are
// stroked during a pan; see host/oxreactCanvasWorkaround.ts.
if (isOxreactRuntime() && typeof CanvasRenderingContext2D !== "undefined") {
  installHairlineWorkaround(CanvasRenderingContext2D.prototype as never);
  // At a display scale above 1, Oxreact 0.6.1 drops element bitmaps (shapes
  // lose their outlines) and copies every window-sized canvas into Vello's
  // image atlas each frame; see host/oxreactClearWorkaround.ts. Our fork
  // fixes this in the runtime.
  if (needsScaledClearWorkaround(import.meta.env)) {
    installScaledClearWorkaround(CanvasRenderingContext2D.prototype as never);
  }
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
