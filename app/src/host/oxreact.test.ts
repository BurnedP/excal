import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOSE_GRACE_MS,
  CLOSE_REQUESTED_EVENT,
  createOxreactHost,
  FILE_CHANGED_EVENT,
  initialPathFromSearch,
  isOxreactRuntime,
  OXREACT_NATIVE_KEY,
  type OxreactActivation,
  type OxreactNative,
} from "./oxreact";
import { getHost, resetHostForTesting } from "./index";
import { HostError, type FileDoc } from "./types";

type Invoke = (module: string, command: string, args?: Record<string, unknown>) => Promise<unknown>;

function makeNative(options: { activation?: OxreactActivation } = {}) {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const invoke = vi.fn<Invoke>(async () => undefined);
  const setTitle = vi.fn(async (_title: string) => undefined);
  const close = vi.fn(async () => undefined);
  const native: OxreactNative = {
    modules: ["excal"],
    invoke,
    listen(event, callback) {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set);
      set.add(callback);
      return () => set.delete(callback);
    },
    window: { setTitle, close },
    activation: { getInitial: async () => options.activation ?? launch([]) },
  };
  const emit = (event: string, payload: unknown) => {
    for (const fn of Array.from(listeners.get(event) ?? [])) fn(payload);
  };
  const listenerCount = (event: string) => listeners.get(event)?.size ?? 0;
  return { native, invoke, setTitle, close, emit, listenerCount };
}

function launch(paths: string[]): OxreactActivation {
  return {
    source: "initial",
    cwd: "/work",
    argv: ["--", ...paths],
    targets: paths.map((path) => ({ kind: "file" as const, path })),
  };
}

const DOC: FileDoc = {
  path: "/tmp/a.excalidraw",
  contents: '{"type":"excalidraw","elements":[]}',
  hash: "a".repeat(64),
  mtimeMs: 1700000000000,
};

const commandsCalled = (invoke: ReturnType<typeof makeNative>["invoke"]) =>
  invoke.mock.calls.map(([, command, args]) => [command, args]);

describe("initialPathFromSearch", () => {
  it("tells the primary window from host-opened ones", () => {
    expect(initialPathFromSearch("")).toBeUndefined();
    expect(initialPathFromSearch("?path=%2Ftmp%2Fmy%20file.excalidraw")).toBe("/tmp/my file.excalidraw");
    expect(initialPathFromSearch("?w=1")).toBeNull();
    expect(initialPathFromSearch("?path=")).toBeNull();
  });
});

describe("isOxreactRuntime and host selection", () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[OXREACT_NATIVE_KEY];
    resetHostForTesting();
    vi.unstubAllGlobals();
  });

  it("needs the native API with the excal module", () => {
    expect(isOxreactRuntime()).toBe(false);
    const { native } = makeNative();
    (globalThis as Record<symbol, unknown>)[OXREACT_NATIVE_KEY] = { ...native, modules: [] };
    expect(isOxreactRuntime()).toBe(false);
    (globalThis as Record<symbol, unknown>)[OXREACT_NATIVE_KEY] = native;
    expect(isOxreactRuntime()).toBe(true);
  });

  it("getHost picks the oxreact host when the runtime is present", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("location", { search: "" });
    (globalThis as Record<symbol, unknown>)[OXREACT_NATIVE_KEY] = makeNative().native;
    expect(getHost().name).toBe("oxreact");
  });
});

describe("createOxreactHost", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { title: "" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads the first file operand in the primary window and the query in others", async () => {
    const { native } = makeNative({ activation: launch(["/work/a.excalidraw", "/work/b.excalidraw"]) });
    expect(await createOxreactHost(native, "").initialPath()).toBe("/work/a.excalidraw");
    expect(await createOxreactHost(native, "?path=%2Ftmp%2Fb.excalidraw").initialPath()).toBe("/tmp/b.excalidraw");
    expect(await createOxreactHost(native, "?w=1").initialPath()).toBeNull();
    const bare = makeNative({ activation: launch([]) }).native;
    expect(await createOxreactHost(bare, "").initialPath()).toBeNull();
  });

  it("forwards file commands to the excal module", async () => {
    const { native, invoke } = makeNative();
    invoke.mockImplementation(async (_module, command) => {
      if (command === "pick_open") return "/tmp/picked.excalidraw";
      if (command === "pick_save") return null;
      if (command === "scratch_path") return "/d/excal/scratch/untitled-20261213-160000.excalidraw";
      if (command === "open" || command === "save") return DOC;
      return { label: "doc-1", focused: false };
    });
    const host = createOxreactHost(native, "");
    expect(host.name).toBe("oxreact");
    expect(await host.open(DOC.path)).toEqual(DOC);
    expect(await host.save(DOC.path, DOC.contents, null)).toEqual(DOC);
    expect(await host.pickOpenPath()).toBe("/tmp/picked.excalidraw");
    expect(await host.pickSavePath("a.excalidraw")).toBeNull();
    expect(await host.scratchPath()).toMatch(/untitled-20261213-160000\.excalidraw$/);
    await host.openWindow("/tmp/b.excalidraw");
    await host.openWindow(null);
    expect(invoke.mock.calls.every(([module]) => module === "excal")).toBe(true);
    expect(commandsCalled(invoke)).toEqual([
      ["open", { path: DOC.path }],
      ["save", { path: DOC.path, contents: DOC.contents, expectedHash: null }],
      ["pick_open", undefined],
      ["pick_save", { suggestedName: "a.excalidraw" }],
      ["scratch_path", undefined],
      ["open_window", { path: "/tmp/b.excalidraw" }],
      ["open_window", { path: null }],
    ]);
  });

  it("turns rejected commands into HostError, keeping the Conflict disk", async () => {
    const { native, invoke } = makeNative();
    invoke.mockImplementation(async (_module, command) => {
      if (command === "save") throw { kind: "Conflict", message: "changed", disk: DOC };
      if (command === "open") throw { kind: "NotFound", message: "file not found: /x" };
      throw "native module \"excal\" is not available";
    });
    const host = createOxreactHost(native, "");
    const conflict = await host.save(DOC.path, DOC.contents, "b".repeat(64)).catch((e: unknown) => e);
    expect(conflict).toBeInstanceOf(HostError);
    expect(conflict).toMatchObject({ kind: "Conflict", disk: DOC });
    await expect(host.open("/x")).rejects.toMatchObject({ kind: "NotFound" });
    await expect(host.scratchPath()).rejects.toMatchObject({ kind: "Io" });
  });

  it("sets the native title and document.title", () => {
    const { native, setTitle } = makeNative();
    createOxreactHost(native, "").setTitle("● a.excalidraw · excal");
    expect(setTitle).toHaveBeenCalledWith("● a.excalidraw · excal");
    expect(document.title).toBe("● a.excalidraw · excal");
  });
});

describe("createOxreactHost watch", () => {
  it("delivers only events of its own watch id, passes knownHash, and stops on unsubscribe", async () => {
    const { native, invoke, emit, listenerCount } = makeNative();
    invoke.mockResolvedValue("w7");
    const host = createOxreactHost(native, "");
    const seen: FileDoc[] = [];
    const stop = await host.watch(DOC.path, DOC.hash, (doc) => seen.push(doc));
    expect(invoke).toHaveBeenCalledWith("excal", "watch", { path: DOC.path, knownHash: DOC.hash });

    emit(FILE_CHANGED_EVENT, { watchId: "w8", doc: { ...DOC, hash: "other" } });
    emit(FILE_CHANGED_EVENT, { watchId: "w7", doc: DOC });
    emit(FILE_CHANGED_EVENT, { watchId: "w7", doc: { path: 1 } });
    expect(seen).toEqual([DOC]);
    expect(seen[0]).not.toBe(DOC);

    stop();
    stop();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("excal", "unwatch", { watchId: "w7" }));
    expect(invoke.mock.calls.filter(([, c]) => c === "unwatch")).toHaveLength(1);
    expect(listenerCount(FILE_CHANGED_EVENT)).toBe(0);
    emit(FILE_CHANGED_EVENT, { watchId: "w7", doc: DOC });
    expect(seen).toHaveLength(1);
  });

  it("keeps an event that arrives before the watch id is known", async () => {
    const { native, invoke, emit } = makeNative();
    invoke.mockImplementation(async () => {
      emit(FILE_CHANGED_EVENT, { watchId: "w1", doc: DOC });
      return "w1";
    });
    const seen: FileDoc[] = [];
    await createOxreactHost(native, "").watch(DOC.path, null, (doc) => seen.push(doc));
    expect(seen).toEqual([DOC]);
  });

  it("sends watch and unwatch in call order, so a re-watch is never undone", async () => {
    const { native, invoke } = makeNative();
    let next = 0;
    const gates: (() => void)[] = [];
    invoke.mockImplementation(async (_module, command) => {
      if (command !== "watch") return true;
      const id = `w${++next}`;
      await new Promise<void>((resolve) => gates.push(resolve));
      return id;
    });
    const host = createOxreactHost(native, "");
    const first = host.watch(DOC.path, "h1", () => undefined);
    const second = host.watch(DOC.path, "h2", () => undefined);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates[0]();
    (await first)();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]();
    await second;
    await vi.waitFor(() =>
      expect(commandsCalled(invoke)).toEqual([
        ["watch", { path: DOC.path, knownHash: "h1" }],
        ["watch", { path: DOC.path, knownHash: "h2" }],
        ["unwatch", { watchId: "w1" }],
      ]),
    );
  });

  it("rejects with HostError and drops its listener when watch fails", async () => {
    const { native, invoke, listenerCount } = makeNative();
    invoke.mockRejectedValue({ kind: "NotFound", message: "gone" });
    await expect(createOxreactHost(native, "").watch("/gone", null, () => undefined)).rejects.toMatchObject({
      kind: "NotFound",
    });
    expect(listenerCount(FILE_CHANGED_EVENT)).toBe(0);
  });
});

describe("createOxreactHost close", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for handlers returning true, then reports close_ready once", async () => {
    const { native, invoke, emit } = makeNative();
    const host = createOxreactHost(native, "");
    const order: string[] = [];
    host.onCloseRequested(async () => {
      await Promise.resolve();
      order.push("flushed");
      return true;
    });
    invoke.mockImplementation(async (_m, command) => {
      order.push(command);
    });
    emit(CLOSE_REQUESTED_EVENT, null);
    emit(CLOSE_REQUESTED_EVENT, null);
    await vi.waitFor(() => expect(order).toEqual(["flushed", "close_ready"]));
  });

  it("invokes close_veto when a handler returns false and allows retry on next close", async () => {
    const { native, invoke, emit } = makeNative();
    const host = createOxreactHost(native, "");
    let allow = false;
    host.onCloseRequested(async () => allow);

    emit(CLOSE_REQUESTED_EVENT, null);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("excal", "close_veto", undefined));
    expect(invoke).not.toHaveBeenCalledWith("excal", "close_ready", undefined);

    allow = true;
    emit(CLOSE_REQUESTED_EVENT, null);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("excal", "close_ready", undefined));
  });

  it("invokes close_veto when a handler throws, and skips unsubscribed handlers", async () => {
    const { native, invoke, emit } = makeNative();
    const host = createOxreactHost(native, "");
    const removed = vi.fn(async () => true);
    host.onCloseRequested(async () => {
      throw new Error("save failed");
    });
    host.onCloseRequested(removed)();
    emit(CLOSE_REQUESTED_EVENT, null);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("excal", "close_veto", undefined));
    expect(invoke).not.toHaveBeenCalledWith("excal", "close_ready", undefined);
    expect(removed).not.toHaveBeenCalled();
  });

  it("gives a hung handler at most the 10 s grace period before close_ready", async () => {
    expect(CLOSE_GRACE_MS).toBe(10_000);
    vi.useFakeTimers();
    const { native, invoke, emit } = makeNative();
    const host = createOxreactHost(native, "");
    host.onCloseRequested(() => new Promise<boolean>(() => undefined));
    emit(CLOSE_REQUESTED_EVENT, null);
    await vi.advanceTimersByTimeAsync(CLOSE_GRACE_MS - 1);
    expect(invoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(invoke).toHaveBeenCalledWith("excal", "close_ready", undefined);
  });

  it("falls back to window.close when close_ready fails", async () => {
    const { native, invoke, close, emit } = makeNative();
    invoke.mockRejectedValue("no module");
    createOxreactHost(native, "");
    emit(CLOSE_REQUESTED_EVENT, null);
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it("calls close_force on closeWindow and falls back to window.close on error", async () => {
    const { native, invoke, close } = makeNative();
    const host = createOxreactHost(native, "");
    await host.closeWindow();
    expect(invoke).toHaveBeenCalledWith("excal", "close_force", undefined);
    expect(close).not.toHaveBeenCalled();

    invoke.mockRejectedValueOnce("no module");
    await host.closeWindow();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("retries close_veto once after 100 ms when the first attempt rejects and succeeds on retry", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { native, invoke, emit } = makeNative();
      let vetoCalls = 0;
      invoke.mockImplementation(async (_m, command) => {
        if (command === "close_veto") {
          vetoCalls += 1;
          if (vetoCalls === 1) throw new Error("ipc busy");
        }
      });
      const host = createOxreactHost(native, "");
      const onVetoFailed = vi.fn();
      host.onCloseRequested(async () => false, onVetoFailed);

      emit(CLOSE_REQUESTED_EVENT, null);
      await vi.advanceTimersByTimeAsync(0);
      expect(vetoCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(99);
      expect(vetoCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(vetoCalls).toBe(2);
      expect(onVetoFailed).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("logs and surfaces the close-veto failure message when close_veto rejects twice", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { native, invoke, emit } = makeNative();
      invoke.mockRejectedValue(new Error("ipc dead"));
      const host = createOxreactHost(native, "");
      const onVetoFailed = vi.fn();
      host.onCloseRequested(async () => false, onVetoFailed);

      emit(CLOSE_REQUESTED_EVENT, null);
      await vi.advanceTimersByTimeAsync(0);
      expect(invoke.mock.calls.filter(([, c]) => c === "close_veto")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(100);
      expect(invoke.mock.calls.filter(([, c]) => c === "close_veto")).toHaveLength(2);
      expect(onVetoFailed).toHaveBeenCalledWith(
        "Window may close in 10 s: could not cancel the close",
      );
      expect(errorSpy).toHaveBeenCalledWith(
        "Window may close in 10 s: could not cancel the close",
        expect.anything(),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });
});
