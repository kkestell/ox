import { expect, test } from "bun:test";
import type { ProcessRow } from "../../src/web/session";
import {
  badgeDelayMs,
  formatElapsed,
  processBadge,
  processDetail,
  processFailed,
  processGroups,
} from "../../src/web/processRows";

const started = Date.parse("2026-01-01T00:00:00.000Z");

function row(change: Partial<ProcessRow> = {}): ProcessRow {
  return {
    processId: "p",
    command: "sleep 30",
    description: "Sleep",
    startedAt: new Date(started).toISOString(),
    state: "background",
    ...change,
  };
}

function ended(at: number, change: Partial<ProcessRow> = {}): ProcessRow {
  return row({
    state: "exited",
    exitCode: 0,
    finishedAt: new Date(started + at).toISOString(),
    ...change,
  });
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
  const first = ended(1000, { processId: "first" });
  const later = ended(3000, { processId: "later" });
  const running = row({ processId: "running" });
  const stopping = row({ processId: "stopping", state: "stopping" });
  expect(processGroups([first, running, later, stopping])).toEqual({
    running: [running, stopping],
    finished: [later, first],
  });
});

test("only a command that ended badly unasked has failed", () => {
  expect(processFailed(row())).toBeFalse();
  expect(processFailed(ended(1))).toBeFalse();
  expect(processFailed(ended(1, { exitCode: 2 }))).toBeTrue();
  expect(processFailed(ended(1, { state: "signaled", signal: 9 }))).toBeTrue();
  expect(
    processFailed(ended(1, { state: "signaled", signal: 15, stopped: true })),
  ).toBeFalse();
});

test("the detail gives the state and how long it ran", () => {
  expect(processDetail(row(), started + 500)).toBe("Background · <1s");
  expect(processDetail(row({ state: "waiting" }), started + 7000)).toBe(
    "Running · 7s",
  );
  expect(processDetail(ended(187_000, { exitCode: 1 }), 0)).toBe(
    "Exit 1 · 3m 7s",
  );
  expect(
    processDetail(
      ended(2000, { state: "signaled", signal: 15, stopped: true }),
      0,
    ),
  ).toBe("Stopped · Signal 15 · 2s");
  expect(formatElapsed(3_787_000)).toBe("1h 3m 7s");
});
