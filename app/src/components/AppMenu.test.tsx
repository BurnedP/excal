// @vitest-environment happy-dom
import { Excalidraw } from "@excalidraw/excalidraw";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App, EXCALIDRAW_UI_OPTIONS } from "../App";
import { resetHostForTesting, type FileDoc, type Host } from "../host";

const EMPTY_DOC_JSON = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "https://excalidraw.com",
  elements: [],
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
});

interface FakeHostBundle {
  readonly host: Host;
  readonly openWindow: ReturnType<typeof vi.fn>;
  readonly pickOpenPath: ReturnType<typeof vi.fn>;
  readonly pickSavePath: ReturnType<typeof vi.fn>;
  readonly save: ReturnType<typeof vi.fn>;
  readonly open: ReturnType<typeof vi.fn>;
}

function createFakeHost(initialPath: string | null = null): FakeHostBundle {
  const doc: FileDoc = {
    path: initialPath ?? "/tmp/board.excalidraw",
    contents: EMPTY_DOC_JSON,
    hash: "initial-hash",
    mtimeMs: 1000,
  };

  const openWindow = vi.fn(async (_path: string | null) => {});
  const pickOpenPath = vi.fn(async () => "/tmp/picked.excalidraw");
  const pickSavePath = vi.fn(async () => "/tmp/saved-as.excalidraw");
  const save = vi.fn(
    async (
      path: string,
      contents: string,
      _expectedHash: string | null,
    ): Promise<FileDoc> => ({
      path,
      contents,
      hash: "saved-hash",
      mtimeMs: 2000,
    }),
  );
  const open = vi.fn(async (_path: string): Promise<FileDoc> => doc);

  const host: Host = {
    name: "web",
    initialPath: vi.fn(async () => initialPath),
    open,
    save,
    watch: vi.fn(async () => () => {}),
    pickOpenPath,
    pickSavePath,
    setTitle: vi.fn(),
    openWindow,
    scratchPath: vi.fn(
      async () => "/tmp/excal/scratch/untitled-20261214-101010-1-abcd.excalidraw",
    ),
    onCloseRequested: vi.fn(() => () => {}),
    closeWindow: vi.fn(async () => {}),
  };

  return { host, openWindow, pickOpenPath, pickSavePath, save, open };
}

function installCanvasShim() {
  const noop = () => {};
  const ctx2dStub = {
    canvas: null,
    save: noop,
    restore: noop,
    scale: noop,
    rotate: noop,
    translate: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    setLineDash: noop,
    getLineDash: () => [],
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
    putImageData: noop,
    measureText: (text: string) => ({
      width: text.length * 8,
      actualBoundingBoxAscent: 10,
      actualBoundingBoxDescent: 2,
      fontBoundingBoxAscent: 12,
      fontBoundingBoxDescent: 3,
    }),
  };

  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ctx2dStub,
  });

  if (typeof globalThis.Path2D === "undefined") {
    globalThis.Path2D = class Path2D {} as unknown as typeof Path2D;
  }

  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

beforeAll(() => {
  installCanvasShim();
});

beforeEach(() => {
  resetHostForTesting();
});

afterEach(() => {
  cleanup();
  delete window.__excalHost;
  resetHostForTesting();
  vi.unstubAllGlobals();
});

async function openMainMenu() {
  const trigger = await screen.findByTestId("main-menu-trigger");
  fireEvent.click(trigger);
  return await screen.findByTestId("excal-menu-new");
}

describe("EXCALIDRAW_UI_OPTIONS", () => {
  it("disables browser file load/save actions and keeps image export and safe canvas actions", () => {
    expect(EXCALIDRAW_UI_OPTIONS.canvasActions).toEqual({
      loadScene: false,
      saveToActiveFile: false,
      export: { saveFileToDisk: false },
      saveAsImage: true,
      toggleTheme: true,
      changeViewBackgroundColor: true,
      clearCanvas: true,
    });
  });

  it("disables Excalidraw's built-in Ctrl+O and Ctrl+S shortcuts even without useShortcuts", async () => {
    render(
      <Excalidraw
        UIOptions={EXCALIDRAW_UI_OPTIONS}
        handleKeyboardGlobally
        autoFocus
      />,
    );
    await screen.findByTestId("main-menu-trigger");

    const ctrlO = new KeyboardEvent("keydown", {
      key: "o",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlO);
    expect(ctrlO.defaultPrevented).toBe(false);

    const ctrlS = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlS);
    expect(ctrlS.defaultPrevented).toBe(false);
  });
});

describe("AppMenu and AppWelcome inside App with fake host", () => {
  it("renders our main menu items first and safe defaults without Excalidraw load/save/export/socials items", async () => {
    const fake = createFakeHost("/tmp/board.excalidraw");
    window.__excalHost = fake.host;

    render(<App />);
    await openMainMenu();

    // Our file items are present
    const menuNew = screen.getByTestId("excal-menu-new");
    const menuOpen = screen.getByTestId("excal-menu-open");
    const menuSave = screen.getByTestId("excal-menu-save");
    const menuSaveAs = screen.getByTestId("excal-menu-save-as");

    expect(menuNew.textContent).toContain("New board");
    expect(menuOpen.textContent).toContain("Open…");
    expect(menuSave.textContent).toContain("Save");
    expect(menuSaveAs.textContent).toContain("Save as…");

    // Safe Excalidraw defaults are present
    const imageExport = screen.getByTestId("image-export-button");
    expect(imageExport).toBeTruthy();
    expect(screen.getByTestId("search-menu-button")).toBeTruthy();
    expect(screen.getByTestId("help-menu-item")).toBeTruthy();
    expect(screen.getByTestId("clear-canvas-button")).toBeTruthy();
    expect(screen.getByTestId("toggle-dark-mode")).toBeTruthy();
    expect(screen.getByTestId("canvas-background-label")).toBeTruthy();

    // Our items appear before Excalidraw's default items
    expect(
      menuSaveAs.compareDocumentPosition(imageExport) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Dangerous / removed Excalidraw items are absent
    expect(screen.queryByTestId("load-button")).toBeNull();
    expect(screen.queryByTestId("save-button")).toBeNull();
    expect(screen.queryByTestId("json-export-button")).toBeNull();
    expect(screen.queryByText("Save to current file")).toBeNull();
    expect(screen.queryByText("Save to...")).toBeNull();
    expect(screen.queryByText("Excalidraw links")).toBeNull();
    expect(screen.queryByText("Live collaboration")).toBeNull();
    expect(screen.queryByText(/^Open$/)).toBeNull();
  });

  it("wires clicking each menu item to the fake host handlers", async () => {
    const fake = createFakeHost("/tmp/board.excalidraw");
    window.__excalHost = fake.host;

    render(<App />);

    await openMainMenu();
    fireEvent.click(screen.getByTestId("excal-menu-new"));
    await waitFor(() => {
      expect(fake.openWindow).toHaveBeenCalledWith(null);
    });

    await openMainMenu();
    fireEvent.click(screen.getByTestId("excal-menu-open"));
    await waitFor(() => {
      expect(fake.pickOpenPath).toHaveBeenCalledTimes(1);
      expect(fake.openWindow).toHaveBeenCalledWith("/tmp/picked.excalidraw");
    });

    await openMainMenu();
    fireEvent.click(screen.getByTestId("excal-menu-save"));
    await waitFor(() => {
      expect(fake.save).toHaveBeenCalledWith(
        "/tmp/board.excalidraw",
        expect.any(String),
        "initial-hash",
      );
    });

    await openMainMenu();
    fireEvent.click(screen.getByTestId("excal-menu-save-as"));
    await waitFor(() => {
      expect(fake.pickSavePath).toHaveBeenCalledTimes(1);
      expect(fake.save).toHaveBeenCalledWith(
        "/tmp/saved-as.excalidraw",
        expect.any(String),
        null,
      );
    });
  });

  it("routes keyboard shortcuts through the same host handlers", async () => {
    const fake = createFakeHost("/tmp/board.excalidraw");
    window.__excalHost = fake.host;

    render(<App />);
    await screen.findByTestId("main-menu-trigger");

    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    await waitFor(() => {
      expect(fake.openWindow).toHaveBeenCalledWith(null);
    });

    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    await waitFor(() => {
      expect(fake.pickOpenPath).toHaveBeenCalledTimes(1);
      expect(fake.openWindow).toHaveBeenCalledWith("/tmp/picked.excalidraw");
    });

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => {
      expect(fake.save).toHaveBeenCalledWith(
        "/tmp/board.excalidraw",
        expect.any(String),
        "initial-hash",
      );
    });

    fireEvent.keyDown(window, { key: "s", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(fake.pickSavePath).toHaveBeenCalledTimes(1);
      expect(fake.save).toHaveBeenCalledWith(
        "/tmp/saved-as.excalidraw",
        expect.any(String),
        null,
      );
    });
  });

  it("renders custom WelcomeScreen with New board, Open…, Help, hints, and no MenuItemLoadScene", async () => {
    const fake = createFakeHost(null);
    window.__excalHost = fake.host;

    render(<App />);

    const welcomeNew = await screen.findByTestId("excal-welcome-new");
    const welcomeOpen = screen.getByTestId("excal-welcome-open");

    expect(welcomeNew.textContent).toContain("New board");
    expect(welcomeOpen.textContent).toContain("Open…");

    const center = welcomeNew.closest(".welcome-screen-center");
    expect(center).not.toBeNull();
    const centerQueries = within(center as HTMLElement);
    expect(centerQueries.getByText("Diagrams. Made. Simple.")).toBeTruthy();
    expect(centerQueries.getByText("Help")).toBeTruthy();
    expect(centerQueries.queryByText(/^Open$/)).toBeNull();
    expect(centerQueries.queryByTestId("load-button")).toBeNull();

    // Default hints remain rendered
    expect(screen.getByText("Export, preferences, and more...")).toBeTruthy();
    expect(screen.getByText("Pick a tool & Start drawing!")).toBeTruthy();
    expect(screen.getByText("Shortcuts & help")).toBeTruthy();

    // Clicking WelcomeScreen items invokes our host handlers
    fireEvent.click(welcomeNew);
    await waitFor(() => {
      expect(fake.openWindow).toHaveBeenCalledWith(null);
    });

    fireEvent.click(welcomeOpen);
    await waitFor(() => {
      expect(fake.pickOpenPath).toHaveBeenCalledTimes(1);
      expect(fake.openWindow).toHaveBeenCalledWith("/tmp/picked.excalidraw");
    });
  });

  it("displays macOS or Ctrl shortcut labels in the menu and welcome screen according to platform", async () => {
    const fake = createFakeHost(null);
    window.__excalHost = fake.host;

    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });

    const { unmount } = render(<App />);
    const welcomeNewMac = await screen.findByTestId("excal-welcome-new");
    expect(welcomeNewMac.textContent).toContain("⌘N");
    expect(screen.getByTestId("excal-welcome-open").textContent).toContain(
      "⌘O",
    );

    await openMainMenu();
    expect(screen.getByTestId("excal-menu-new").textContent).toContain("⌘N");
    expect(screen.getByTestId("excal-menu-open").textContent).toContain("⌘O");
    expect(screen.getByTestId("excal-menu-save").textContent).toContain("⌘S");
    expect(screen.getByTestId("excal-menu-save-as").textContent).toContain(
      "⇧⌘S",
    );
    unmount();

    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "Linux x86_64",
    });

    render(<App />);
    const welcomeNewLinux = await screen.findByTestId("excal-welcome-new");
    expect(welcomeNewLinux.textContent).toContain("Ctrl+N");
    expect(screen.getByTestId("excal-welcome-open").textContent).toContain(
      "Ctrl+O",
    );

    await openMainMenu();
    expect(screen.getByTestId("excal-menu-new").textContent).toContain("Ctrl+N");
    expect(screen.getByTestId("excal-menu-open").textContent).toContain(
      "Ctrl+O",
    );
    expect(screen.getByTestId("excal-menu-save").textContent).toContain(
      "Ctrl+S",
    );
    expect(screen.getByTestId("excal-menu-save-as").textContent).toContain(
      "Ctrl+Shift+S",
    );
  });
});
