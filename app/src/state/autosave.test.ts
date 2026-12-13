import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAutosaveScheduler,
  DEFAULT_AUTOSAVE_DELAY_MS,
  type TimerClock,
} from "./autosave";

describe("createAutosaveScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("triggers once after 1.5s default delay", () => {
    const onTrigger = vi.fn();
    const scheduler = createAutosaveScheduler(onTrigger);

    expect(scheduler.isPending()).toBe(false);
    scheduler.schedule();
    expect(scheduler.isPending()).toBe(true);

    vi.advanceTimersByTime(DEFAULT_AUTOSAVE_DELAY_MS - 1);
    expect(onTrigger).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(scheduler.isPending()).toBe(false);
  });

  it("debounces repeated schedule calls", () => {
    const onTrigger = vi.fn();
    const scheduler = createAutosaveScheduler(onTrigger);

    scheduler.schedule();
    vi.advanceTimersByTime(1000);
    scheduler.schedule();
    vi.advanceTimersByTime(1000);
    expect(onTrigger).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it("cancels pending autosave", () => {
    const onTrigger = vi.fn();
    const scheduler = createAutosaveScheduler(onTrigger);

    scheduler.schedule();
    scheduler.cancel();
    expect(scheduler.isPending()).toBe(false);

    vi.advanceTimersByTime(5000);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("flushes a pending autosave immediately and no-ops when idle", () => {
    const onTrigger = vi.fn();
    const scheduler = createAutosaveScheduler(onTrigger);

    scheduler.flush();
    expect(onTrigger).not.toHaveBeenCalled();

    scheduler.schedule();
    scheduler.flush();
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(scheduler.isPending()).toBe(false);

    vi.advanceTimersByTime(5000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it("prevents firing after dispose", () => {
    const onTrigger = vi.fn();
    const scheduler = createAutosaveScheduler(onTrigger);

    scheduler.schedule();
    scheduler.dispose();
    scheduler.schedule();
    scheduler.flush();
    vi.advanceTimersByTime(5000);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("supports an injected custom clock", () => {
    const onTrigger = vi.fn();
    let storedCallback: (() => void) | null = null;
    let cleared = 0;

    const clock: TimerClock = {
      setTimeout(cb) {
        storedCallback = cb;
        return 42;
      },
      clearTimeout() {
        cleared += 1;
        storedCallback = null;
      },
    };

    const scheduler = createAutosaveScheduler(onTrigger, {
      delayMs: 500,
      clock,
    });

    scheduler.schedule();
    scheduler.schedule();
    expect(cleared).toBe(1);
    expect(storedCallback).not.toBeNull();

    storedCallback!();
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });
});
