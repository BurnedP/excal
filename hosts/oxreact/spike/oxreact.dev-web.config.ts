// `oxreact dev` against the prebuilt runtime, without the native module (a
// native dev session compiles a second, dev-profile runtime first).
import { defineConfig } from "@oxreact/cli";

export default defineConfig({
  name: "excal-spike-devweb",
  window: { title: "excal spike (dev, no native)", width: 1280, height: 800 },
  distribution: { identifier: "dev.excal.spikedevweb" },
});
