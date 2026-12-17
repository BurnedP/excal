import { defineConfig } from "@oxreact/cli";

// The shared frontend in ../../app, packed with the native module `excal`.
export default defineConfig({
  name: "excal",
  // Relative to this config file; 512x512 PNG converts to AppIcon.icns on macOS.
  icon: "../../desktop/icons/excal-512.png",
  window: { title: "Untitled · excal", width: 1280, height: 800 },
  distribution: {
    identifier: "dev.excal.app",
    displayName: "excal",
    // Full SemVer. Installers and the Windows uninstall entry carry it as is;
    // macOS shows 0.1.0 (CFBundleShortVersionString takes major.minor.patch).
    version: "0.1.0-alpha.1",
    licenseFile: "../../LICENSE",
    categories: ["Graphics"],
    macOS: {
      // CFBundleVersion: one to three numeric parts, no prerelease tag.
      buildNumber: "0.1.0",
    },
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
  // Omit `uti` on purpose: Oxreact emits UTExportedTypeDeclarations for
  // `.excalidraw` only when `uti` is unset (setting `uti` assumes an existing
  // system UTI and skips the exported declaration, breaking Finder Open With).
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
