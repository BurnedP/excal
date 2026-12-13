import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTauriHost, isTauriRuntime, toHostError, type TauriGlobal } from "./tauri";
import { HostError, type FileDoc } from "./types";

function makeMockTauri() {
  const listeners = new Map<string, Set<(event: { event: string; id: number; payload: unknown }) => void>>();
  const invoke = vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>();
  const listen = vi.fn<TauriGlobal["event"]["listen"]>(async (eventName, handler) => {
    let set = listeners.get(eventName);
    if (!set) {
      set = new Set();
      listeners.set(eventName, set);
    }
    const wrapped = handler as (event: { event: string; id: number; payload: unknown }) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  });

  const emit = (eventName: string, payload: unknown) => {
    const set = listeners.get(eventName);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn({ event: eventName, id: 1, payload });
    }
  };

  const tauri: TauriGlobal = {
    core: {
      invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) =>
        (args === undefined ? invoke(cmd) : invoke(cmd, args)) as Promise<T>,
    },
    event: { listen },
  };
  return { tauri, invoke, listen, emit };
}

const SAMPLE_DOC: FileDoc = {
  path: "/tmp/diagram.excalidraw",
  contents: '{"type":"excalidraw","elements":[]}',
  hash: "a".repeat(64),
  mtimeMs: 1700000000000,
};

describe("toHostError", () => {
  it("maps structured CoreError objects including Conflict disk payload", () => {
    const err = toHostError({
      kind: "Conflict",
      message: "file changed on disk",
      disk: SAMPLE_DOC,
    });
    expect(err).toBeInstanceOf(HostError);
    expect(err.kind).toBe("Conflict");
    expect(err.message).toBe("file changed on disk");
    expect(err.disk).toEqual(SAMPLE_DOC);
    expect(err.disk).not.toBe(SAMPLE_DOC);
  });

  it("maps plain strings and unknown values to Io HostError", () => {
    expect(toHostError("boom")).toMatchObject({ kind: "Io", message: "boom" });
    expect(toHostError(new Error("fail"))).toMatchObject({ kind: "Io", message: "fail" });
  });
});

describe("isTauriRuntime", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("detects window.__TAURI__ with invoke and listen", () => {
    vi.stubGlobal("window", {});
    expect(isTauriRuntime()).toBe(false);

    const { tauri } = makeMockTauri();
    vi.stubGlobal("window", { __TAURI__: tauri });
    expect(isTauriRuntime()).toBe(true);
  });
});

describe("createTauriHost", () => {
  const mockDocument = { title: "" };

  beforeEach(() => {
    mockDocument.title = "";
    vi.stubGlobal("document", mockDocument);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("forwards file operations and converts rejected invokes into HostError", async () => {
    const { tauri, invoke } = makeMockTauri();
    invoke.mockImplementation(async (cmd, args) => {
      switch (cmd) {
        case "initial_path":
          return "/tmp/start.excalidraw";
        case "open":
          return SAMPLE_DOC;
        case "save":
          if (args?.expectedHash === "stale") {
            throw { kind: "Conflict", message: "changed", disk: SAMPLE_DOC };
          }
          return SAMPLE_DOC;
        case "pick_open_path":
          return "/tmp/picked.excalidraw";
        case "pick_save_path":
          return "/tmp/saved.excalidraw";
        case "scratch_path":
          return "/home/u/.local/share/excal/scratch/untitled-20261213-160000.excalidraw";
        default:
          return undefined;
      }
    });

    const host = createTauriHost(tauri);
    expect(host.name).toBe("tauri");
    expect(await host.initialPath()).toBe("/tmp/start.excalidraw");
    expect(await host.open("/tmp/diagram.excalidraw")).toEqual(SAMPLE_DOC);
    expect(await host.save("/tmp/diagram.excalidraw", SAMPLE_DOC.contents, null)).toEqual(
      SAMPLE_DOC,
    );
    expect(invoke).toHaveBeenCalledWith("save", {
      path: "/tmp/diagram.excalidraw",
      contents: SAMPLE_DOC.contents,
      expectedHash: null,
    });

    await expect(
      host.save("/tmp/diagram.excalidraw", SAMPLE_DOC.contents, "stale"),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof HostError && err.kind === "Conflict" && err.disk?.hash === SAMPLE_DOC.hash,
    );

    expect(await host.pickOpenPath()).toBe("/tmp/picked.excalidraw");
    expect(await host.pickSavePath("demo.excalidraw")).toBe("/tmp/saved.excalidraw");
    expect(invoke).toHaveBeenCalledWith("pick_save_path", { suggested: "demo.excalidraw" });
    expect(await host.scratchPath()).toContain("untitled-20261213-160000.excalidraw");

    host.setTitle("diagram.excalidraw · excal");
    expect(mockDocument.title).toBe("diagram.excalidraw · excal");
    expect(invoke).toHaveBeenCalledWith("set_title", { title: "diagram.excalidraw · excal" });

    await host.openWindow("/tmp/other.excalidraw");
    expect(invoke).toHaveBeenCalledWith("open_window", { path: "/tmp/other.excalidraw" });

    await host.closeWindow();
    expect(invoke).toHaveBeenCalledWith("close_force");
  });

  it("delivers excal://changed events, passes knownHash, and calls unwatch on unsubscribe", async () => {
    const { tauri, invoke, emit } = makeMockTauri();
    invoke.mockResolvedValue(undefined);
    const host = createTauriHost(tauri);

    const received: FileDoc[] = [];
    const unwatch = await host.watch(SAMPLE_DOC.path, SAMPLE_DOC.hash, (doc) => received.push(doc));
    expect(invoke).toHaveBeenCalledWith("watch", {
      path: SAMPLE_DOC.path,
      knownHash: SAMPLE_DOC.hash,
    });

    emit("excal://changed", SAMPLE_DOC);
    expect(received).toEqual([SAMPLE_DOC]);

    unwatch();
    expect(invoke).toHaveBeenCalledWith("unwatch");

    emit("excal://changed", SAMPLE_DOC);
    expect(received).toHaveLength(1);
  });

  it("invokes close_ready when handler returns true", async () => {
    const { tauri, invoke, emit } = makeMockTauri();
    invoke.mockResolvedValue(undefined);
    const host = createTauriHost(tauri);

    let finishedFlush = false;
    host.onCloseRequested(async () => {
      await Promise.resolve();
      finishedFlush = true;
      return true;
    });

    emit("excal://close-requested", null);
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("close_ready");
    });
    expect(finishedFlush).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("close_veto");
  });

  it("invokes close_veto when handler returns false and allows a later close attempt", async () => {
    const { tauri, invoke, emit } = makeMockTauri();
    invoke.mockResolvedValue(undefined);
    const host = createTauriHost(tauri);

    let allow = false;
    host.onCloseRequested(async () => allow);

    emit("excal://close-requested", null);
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("close_veto");
    });
    expect(invoke).not.toHaveBeenCalledWith("close_ready");

    allow = true;
    emit("excal://close-requested", null);
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("close_ready");
    });
  });

  it("invokes close_veto when handler throws", async () => {
    const { tauri, invoke, emit } = makeMockTauri();
    invoke.mockResolvedValue(undefined);
    const host = createTauriHost(tauri);

    host.onCloseRequested(async () => {
      throw new Error("save failed");
    });

    emit("excal://close-requested", null);
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("close_veto");
    });
    expect(invoke).not.toHaveBeenCalledWith("close_ready");
  });

  it("retries close_veto once after 100 ms when the first attempt rejects and succeeds on retry", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { tauri, invoke, emit } = makeMockTauri();
      let vetoCalls = 0;
      invoke.mockImplementation(async (cmd) => {
        if (cmd === "close_veto") {
          vetoCalls += 1;
          if (vetoCalls === 1) throw new Error("ipc busy");
        }
      });
      const host = createTauriHost(tauri);
      const onVetoFailed = vi.fn();
      host.onCloseRequested(async () => false, onVetoFailed);

      await vi.advanceTimersByTimeAsync(0);
      emit("excal://close-requested", null);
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
      const { tauri, invoke, emit } = makeMockTauri();
      invoke.mockRejectedValue(new Error("ipc dead"));
      const host = createTauriHost(tauri);
      const onVetoFailed = vi.fn();
      host.onCloseRequested(async () => false, onVetoFailed);

      await vi.advanceTimersByTimeAsync(0);
      emit("excal://close-requested", null);
      await vi.advanceTimersByTimeAsync(0);
      expect(invoke.mock.calls.filter(([c]) => c === "close_veto")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(100);
      expect(invoke.mock.calls.filter(([c]) => c === "close_veto")).toHaveLength(2);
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
