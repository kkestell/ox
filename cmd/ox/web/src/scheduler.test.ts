// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScheduler } from "./scheduler.ts";

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createScheduler", () => {
  it("runs once on the next frame while visible", () => {
    const run = vi.fn();
    const scheduler = createScheduler(run);
    scheduler.schedule();
    scheduler.schedule();
    scheduler.schedule();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs once after 50 ms while hidden", () => {
    visibility = "hidden";
    const run = vi.fn();
    const scheduler = createScheduler(run);
    scheduler.schedule();
    scheduler.schedule();
    vi.advanceTimersByTime(49);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("moves a run scheduled for a frame to the timer when the page hides", () => {
    const run = vi.fn();
    const scheduler = createScheduler(run);
    scheduler.schedule();
    visibility = "hidden";
    scheduler.visibilityChanged();
    vi.advanceTimersByTime(49);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("replaces a scheduled run with one in a task of its own on soon", () => {
    visibility = "hidden";
    const run = vi.fn();
    const scheduler = createScheduler(run);
    scheduler.schedule();
    scheduler.soon();
    vi.advanceTimersByTime(0);
    expect(run).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("drops a scheduled run on cancel", () => {
    const run = vi.fn();
    const scheduler = createScheduler(run);
    scheduler.schedule();
    scheduler.cancel();
    vi.runAllTimers();
    expect(run).not.toHaveBeenCalled();
  });
});
