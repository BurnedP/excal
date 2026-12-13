import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusBar, type StatusBarProps } from "./StatusBar";

function renderBar(overrides: Partial<StatusBarProps> = {}): string {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(StatusBar, {
      status: "clean",
      error: null,
      errorKind: null,
      onLoadFromDisk: noop,
      onKeepMine: noop,
      onRetry: noop,
      onSaveHereAgain: noop,
      onSaveAs: noop,
      onDiscardAndClose: noop,
      ...overrides,
    }),
  );
}

describe("StatusBar", () => {
  it("renders conflict bar before NotFound bar when both conflict status and NotFound errorKind are present", () => {
    const html = renderBar({
      status: "conflict",
      errorKind: "NotFound",
      error: "This file was moved or deleted.",
    });
    expect(html).toContain("Load from disk");
    expect(html).toContain("Keep mine");
    expect(html).not.toContain("Save here again");
  });

  it("renders NotFound bar when status is dirty and errorKind is NotFound", () => {
    const html = renderBar({
      status: "dirty",
      errorKind: "NotFound",
      error: "This file was moved or deleted.",
    });
    expect(html).toContain("Save here again");
    expect(html).toContain("Save as…");
  });
});
