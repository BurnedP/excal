import { defineConfig } from "@oxreact/cli";

export default defineConfig({
  name: "excal-spike",
  window: { title: "excal spike", width: 1280, height: 800 },
  distribution: { identifier: "dev.excal.spike" },
  // argv only reaches the page when the app handles desktop launches. That
  // turns on singleInstance: a second launch is forwarded to the running
  // process, which opens a new window for it.
  shell: {
    fileAssociations: [
      { name: "Excalidraw drawing", extensions: ["excalidraw"], mimeType: "application/vnd.excalidraw+json", role: "Editor" },
    ],
  },
  native: {
    crate: "native",
    modules: ["excal"],
  },
});
