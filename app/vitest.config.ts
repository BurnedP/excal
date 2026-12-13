import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/state/**/*.ts"],
      exclude: ["src/state/**/*.test.ts"],
    },
  },
});
