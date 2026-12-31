import { expect, test } from "bun:test";
import type { Exit, ProcessInfo } from "../../src/shared/oxd";
import {
  badgeDelayMs,
  formatElapsed,
  processBadge,
  processDetail,
  processFailed,
  processGroups,
} from "../../src/web/processRows";

const started = Date.parse("2026-01-01T00:00:00.000Z");

function row(change: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    id: "p",
    command: "sleep 30",
    description: "Sleep",
    started,
    state: "background",
    ...change,
  };
}

function ended(after: number, exit: Exit = { code: 0 }, stopped = false) {
  return row({ state: { ended: { at: started + after, exit, stopped } } });
}

test("a command counts toward a badge once it has run a while", () => {
  const starts = [started, started + 2000];
  expect(processBadge(starts, started)).toEqual({
    count: 0,
    next: started + badgeDelayMs,
  });
  expect(processBadge(starts, started + badgeDelayMs)).toEqual({
    count: 1,
    next: started + 2000 + badgeDelayMs,
  });
  expect(processBadge(starts, started + 60_000)).toEqual({
    count: 2,
    next: null,
  });
  expect(processBadge([], started)).toEqual({ count: 0, next: null });
});

test("running commands keep the server's order; finished ones show the latest first", () => {
  const first = ended(1000);
  const later = ended(3000);
  const running = row({ id: "running" });
  const stopping = row({ id: "stopping", state: "stopping" });
  expect(processGroups([first, running, later, stopping])).toEqual({
    running: [running, stopping],
    finished: [later, first],
  });
});

test("only a command that ended badly unasked has failed", () => {
  expect(processFailed(row())).toBeFalse();
  expect(processFailed(ended(1))).toBeFalse();
  expect(processFailed(ended(1, { code: 2 }))).toBeTrue();
  expect(processFailed(ended(1, { signal: 9 }))).toBeTrue();
  expect(processFailed(ended(1, { signal: 15 }, true))).toBeFalse();
});

test("the detail gives the state and how long it ran", () => {
  expect(processDetail(row(), started + 500)).toBe("Background · <1s");
  expect(processDetail(row({ state: "waiting" }), started + 7000)).toBe(
    "Running · 7s",
  );
  expect(processDetail(ended(187_000, { code: 1 }), 0)).toBe("Exit 1 · 3m 7s");
  expect(processDetail(ended(2000, { signal: 15 }, true), 0)).toBe(
    "Stopped · Signal 15 · 2s",
  );
  expect(formatElapsed(3_787_000)).toBe("1h 3m 7s");
});
