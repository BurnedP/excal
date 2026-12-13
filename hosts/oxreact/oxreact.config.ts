import { defineConfig } from "@oxreact/cli";

// The shared frontend in ../../app, packed with the native module `excal`.
export default defineConfig({
  name: "excal",
  window: { title: "Untitled · excal", width: 1280, height: 800 },
  distribution: {
    identifier: "dev.excal.app",
    displayName: "excal",
    version: "0.1.0",
    categories: ["Graphics"],
  },
  build: {
    // app/ owns its dependencies and pins; this only redirects its output.
    command: "npm run build:web",
    distDir: "web",
  },
  // The page sees argv only when the app handles desktop launches. A file
  // association turns that on and makes the app single instance: a second
  // `excal -- file` hands the file to the running process, which opens (or
  // focuses) a window for it. Launch with `excal -- %F`.
  shell: {
    fileAssociations: [
      {
        name: "Excalidraw drawing",
        extensions: ["excalidraw"],
        mimeType: "application/vnd.excalidraw+json",
        role: "Editor",
      },
    ],
  },
  native: {
    crate: "native",
    modules: ["excal"],
  },
});
