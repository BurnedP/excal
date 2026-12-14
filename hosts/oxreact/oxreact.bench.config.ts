import { defineConfig } from "@oxreact/cli";
import base from "./oxreact.config.ts";

// Bench and test builds run under their own app ID. Single instance is keyed
// by the ID, so with the shared `dev.excal.app` a test launch while the user
// has excal open was handed to the user's running app (2026-12-13).
export default defineConfig({
  ...base,
  name: "excal-bench",
  distribution: {
    ...base.distribution,
    identifier: "dev.excal.app.bench",
    displayName: "excal (bench)",
  },
});
