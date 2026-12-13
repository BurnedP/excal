// Must run before @excalidraw/excalidraw evaluates, so main.tsx imports it first.
// Fonts are served from /fonts/ inside the pack (copied by scripts/copy-fonts.mjs).
declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
window.EXCALIDRAW_ASSET_PATH = "/";
export {};
