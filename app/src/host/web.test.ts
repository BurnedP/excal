import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    __excalSimulateExternalChange: undefined as
      | ((contents: string, targetPath?: string) => Promise<void>)
      | undefined,
  };
  const mockDocument = { title: "" };

  beforeEach(() => {
    storage.clear();
    mockWindow.location.search = "?file=demo.excalidraw";
    mockWindow.prompt.mockReset();
    mockWindow.open.mockReset();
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

  it("delivers simulated external changes to watchers and stops after unsubscribe", async () => {
    const host = createWebHost();
    const received: FileDoc[] = [];
    const unwatch = await host.watch("/fixtures/demo.excalidraw", (doc) => {
      received.push(doc);
    });

    await mockWindow.__excalSimulateExternalChange!(UPDATED_JSON);
    expect(received).toHaveLength(1);
    expect(received[0].path).toBe("/fixtures/demo.excalidraw");
    expect(received[0].contents).toBe(UPDATED_JSON);

    unwatch();
    await mockWindow.__excalSimulateExternalChange!(SAMPLE_JSON);
    expect(received).toHaveLength(1);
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
});
