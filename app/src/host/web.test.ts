import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isScratchPath } from "../state/title";
import { HostError, type FileDoc } from "./types";
import { createWebHost } from "./web";

const SAMPLE_JSON = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "excal",
  elements: [],
  appState: {},
  files: {},
});

const UPDATED_JSON = JSON.stringify({
  type: "excalidraw",
  version: 2,
  source: "excal",
  elements: [{ id: "r1", type: "rectangle" }],
  appState: {},
  files: {},
});

describe("createWebHost", () => {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<(event?: { preventDefault: () => void }) => void>>();
  const mockWindow = {
    location: {
      search: "?file=demo.excalidraw",
      origin: "http://localhost:5173",
      pathname: "/",
    },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
    prompt: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn((event: string, fn: (event?: { preventDefault: () => void }) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
    }),
    removeEventListener: vi.fn((event: string, fn: (event?: { preventDefault: () => void }) => void) => {
      listeners.get(event)?.delete(fn);
    }),
    __excalSimulateExternalChange: undefined as
      | ((contents: string, targetPath?: string) => Promise<void>)
      | undefined,
  };
  const mockDocument = { title: "" };

  beforeEach(() => {
    storage.clear();
    listeners.clear();
    mockWindow.location.search = "?file=demo.excalidraw";
    mockWindow.prompt.mockReset();
    mockWindow.open.mockReset();
    mockWindow.close.mockReset();
    mockWindow.addEventListener.mockClear();
    mockWindow.removeEventListener.mockClear();
    mockWindow.__excalSimulateExternalChange = undefined;
    mockDocument.title = "";
    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", mockDocument);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolves initialPath from ?file query param", async () => {
    const host = createWebHost();
    expect(await host.initialPath()).toBe("/fixtures/demo.excalidraw");

    mockWindow.location.search = "";
    expect(await host.initialPath()).toBeNull();
  });

  it("saves with real sha256, persists to localStorage, and detects conflicts", async () => {
    const host = createWebHost();
    const doc1 = await host.save("/fixtures/a.excalidraw", SAMPLE_JSON, null);
    expect(doc1.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(storage.has("excal:file:/fixtures/a.excalidraw")).toBe(true);

    const doc2 = await host.save(
      "/fixtures/a.excalidraw",
      UPDATED_JSON,
      doc1.hash,
    );
    expect(doc2.hash).not.toBe(doc1.hash);

    await expect(
      host.save("/fixtures/a.excalidraw", SAMPLE_JSON, doc1.hash),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof HostError &&
        err.kind === "Conflict" &&
        err.disk?.hash === doc2.hash
      );
    });
  });

  it("rejects invalid JSON on save", async () => {
    const host = createWebHost();
    await expect(
      host.save("/fixtures/bad.excalidraw", "{not json", null),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof HostError && err.kind === "Invalid",
    );
  });

  it("delivers simulated external changes and initial knownHash drift to watchers", async () => {
    const host = createWebHost();
    const saved = await host.save("/fixtures/demo.excalidraw", SAMPLE_JSON, null);
    const received: FileDoc[] = [];
    const unwatch = await host.watch("/fixtures/demo.excalidraw", "stale-hash", (doc) => {
      received.push(doc);
    });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0].hash).toBe(saved.hash);

    await mockWindow.__excalSimulateExternalChange!(UPDATED_JSON);
    expect(received).toHaveLength(2);
    expect(received[1].path).toBe("/fixtures/demo.excalidraw");
    expect(received[1].contents).toBe(UPDATED_JSON);

    unwatch();
    await mockWindow.__excalSimulateExternalChange!(SAMPLE_JSON);
    expect(received).toHaveLength(2);
  });

  it("sets document title and opens new windows", async () => {
    const host = createWebHost();
    host.setTitle("demo.excalidraw · excal");
    expect(mockDocument.title).toBe("demo.excalidraw · excal");

    await host.openWindow("/fixtures/demo.excalidraw");
    expect(mockWindow.open).toHaveBeenCalledWith(
      "http://localhost:5173/?file=demo.excalidraw",
      "_blank",
    );

    await host.openWindow(null);
    expect(mockWindow.open).toHaveBeenCalledWith(
      "http://localhost:5173/",
      "_blank",
    );
  });

  it("returns unique scratch paths without creating files in storage", async () => {
    const host = createWebHost();
    const p1 = await host.scratchPath();
    const p2 = await host.scratchPath();

    expect(p1).toMatch(/^\/scratch\/untitled-\d{8}-\d{6}-\d+-[0-9a-f]{4}\.excalidraw$/);
    expect(p2).toMatch(/^\/scratch\/untitled-\d{8}-\d{6}-\d+-[0-9a-f]{4}\.excalidraw$/);
    expect(isScratchPath(p1)).toBe(true);
    expect(isScratchPath(p2)).toBe(true);
    expect(p2).not.toBe(p1);
    expect(storage.size).toBe(0);
  });

  it("hooks beforeunload in onCloseRequested, calls preventDefault on false, and calls window.close on closeWindow", async () => {
    const host = createWebHost();
    let allowClose = false;
    const handler = vi.fn(async () => allowClose);

    const unsubscribe = host.onCloseRequested(handler);
    expect(mockWindow.addEventListener).toHaveBeenCalledWith(
      "beforeunload",
      expect.any(Function),
    );

    const registered = listeners.get("beforeunload");
    expect(registered?.size).toBe(1);
    const vetoEvent = { preventDefault: vi.fn() };
    for (const fn of registered ?? []) {
      fn(vetoEvent);
    }
    expect(handler).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(vetoEvent.preventDefault).toHaveBeenCalledTimes(1);
    });

    allowClose = true;
    const allowEvent = { preventDefault: vi.fn() };
    for (const fn of registered ?? []) {
      fn(allowEvent);
    }
    await Promise.resolve();
    expect(allowEvent.preventDefault).not.toHaveBeenCalled();

    await host.closeWindow();
    expect(mockWindow.close).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(mockWindow.removeEventListener).toHaveBeenCalledWith(
      "beforeunload",
      expect.any(Function),
    );
    expect(listeners.get("beforeunload")?.size).toBe(0);
  });
});
