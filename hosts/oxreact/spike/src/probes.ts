// Reports which web APIs Excalidraw might lean on exist in this runtime.
import { log } from "./native";

export function runProbes(): void {
  const g = globalThis as Record<string, unknown>;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  log("probes", {
    clipboard: typeof navigator.clipboard,
    clipboardReadText: typeof navigator.clipboard?.readText,
    clipboardRead: typeof navigator.clipboard?.read,
    clipboardWrite: typeof navigator.clipboard?.write,
    ClipboardItem: typeof g.ClipboardItem,
    showOpenFilePicker: typeof g.showOpenFilePicker,
    showSaveFilePicker: typeof g.showSaveFilePicker,
    FileReader: typeof g.FileReader,
    blobText: typeof Blob.prototype.text,
    createObjectURL: typeof URL.createObjectURL,
    documentFonts: typeof document.fonts,
    FontFace: typeof g.FontFace,
    OffscreenCanvas: typeof g.OffscreenCanvas,
    Path2D: typeof g.Path2D,
    ctx2d: ctx ? "ok" : "null",
    roundRect: typeof (ctx as unknown as Record<string, unknown> | null)?.roundRect,
    canvasToBlob: typeof canvas.toBlob,
    canvasToDataURL: typeof canvas.toDataURL,
    createImageBitmap: typeof g.createImageBitmap,
    devicePixelRatio: window.devicePixelRatio,
    href: location.href,
  });
}

// Opt-in probes driven by extra launch operands, for checks that need the real
// system clipboard and dialogs (test-control swaps both for in-memory fakes).
//   -- file.excalidraw --probe-clipboard-write=TEXT
//   -- file.excalidraw --probe-clipboard-read
//   -- file.excalidraw --probe-image-read
//   -- file.excalidraw --probe-dialog-open
export async function runArgvProbes(argv: string[], pickOpen: () => Promise<string | null>): Promise<void> {
  for (const arg of argv) {
    try {
      if (arg.startsWith("--probe-clipboard-write=")) {
        const text = arg.slice("--probe-clipboard-write=".length);
        await navigator.clipboard.writeText(text);
        log("probe-clipboard-write", { ok: true, length: text.length });
      } else if (arg === "--probe-clipboard-read") {
        const text = await navigator.clipboard.readText();
        log("probe-clipboard-read", { ok: true, text: text.slice(0, 60) });
      } else if (arg === "--probe-image-read") {
        const items = await navigator.clipboard.read();
        const types = items.flatMap((item) => [...item.types]);
        const png = items.find((item) => item.types.includes("image/png"));
        const size = png ? (await png.getType("image/png")).size : 0;
        log("probe-image-read", { ok: true, types, pngBytes: size });
      } else if (arg === "--probe-dialog-open") {
        log("probe-dialog-open", { result: await pickOpen() });
      }
    } catch (error) {
      log("probe-error", { arg: arg.split("=")[0], error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
    }
  }
}
