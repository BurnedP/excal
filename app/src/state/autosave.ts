export const DEFAULT_AUTOSAVE_DELAY_MS = 1500;

export interface TimerClock {
  setTimeout: (callback: () => void, delayMs: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface AutosaveOptions {
  delayMs?: number;
  clock?: TimerClock;
}

export interface AutosaveScheduler {
  schedule(): void;
  cancel(): void;
  flush(): void;
  isPending(): boolean;
  dispose(): void;
}

const defaultClock: TimerClock = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createAutosaveScheduler(
  onTrigger: () => void,
  options: AutosaveOptions = {},
): AutosaveScheduler {
  const delayMs = options.delayMs ?? DEFAULT_AUTOSAVE_DELAY_MS;
  const clock = options.clock ?? defaultClock;

  let timerHandle: unknown = null;
  let disposed = false;

  function cancel(): void {
    if (timerHandle !== null) {
      clock.clearTimeout(timerHandle);
      timerHandle = null;
    }
  }

  function schedule(): void {
    if (disposed) {
      return;
    }
    cancel();
    timerHandle = clock.setTimeout(() => {
      timerHandle = null;
      if (!disposed) {
        onTrigger();
      }
    }, delayMs);
  }

  function flush(): void {
    if (disposed || timerHandle === null) {
      return;
    }
    cancel();
    onTrigger();
  }

  function isPending(): boolean {
    return timerHandle !== null;
  }

  function dispose(): void {
    disposed = true;
    cancel();
  }

  return {
    schedule,
    cancel,
    flush,
    isPending,
    dispose,
  };
}
