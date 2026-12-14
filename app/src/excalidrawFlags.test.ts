import { describe, expect, it } from "vitest";
import { enableRenderThrottling, type ExcalidrawFlagTarget } from "./excalidrawFlags";

describe("enableRenderThrottling", () => {
  it("turns on Excalidraw's render throttling flag", () => {
    const target: ExcalidrawFlagTarget = {};
    enableRenderThrottling(target);
    expect(target.EXCALIDRAW_THROTTLE_RENDER).toBe(true);
  });
});
