import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    server: {
      deps: {
        inline: [/@excalidraw/],
      },
    },
    coverage: {
      provider: "v8",
      include: ["src/state/**/*.ts", "src/input/**/*.ts"],
      exclude: ["src/state/**/*.test.ts", "src/input/**/*.test.ts"],
    },
  },
});
