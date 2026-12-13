import { expect, it } from "vitest";
import { processBadge, processGroups, processStatus, unfinishedStarts } from "./processes.ts";
import type { ShellProcess } from "./protocol.ts";

const base = { command: "sleep 1", started_at: "2026-01-01T00:00:00Z" };
const running = (process_id: string): ShellProcess => ({ ...base, process_id, state: "background" });
const ended = (process_id: string, finished_at: string): ShellProcess => ({
  ...base,
  process_id,
  state: "exited",
  finished_at,
  exit_code: 0,
});

it("counts each process only after five seconds and ignores finished processes", () => {
  const start = Date.parse(base.started_at);
  const foreground: ShellProcess = {
    ...base,
    process_id: "foreground",
    state: "waiting",
    started_at: new Date(start + 1_000).toISOString(),
  };
  const starts = unfinishedStarts([
    foreground,
    running("background"),
    { ...base, process_id: "stopping", state: "stopping" },
    ended("quick", "2026-01-01T00:00:01Z"),
  ]);
  expect(processBadge(starts, start + 4_999)).toEqual({ count: 0, nextAt: start + 5_000 });
  expect(processBadge(starts, start + 5_000)).toEqual({ count: 2, nextAt: start + 6_000 });
  expect(processBadge(starts, start + 6_000)).toEqual({ count: 3, nextAt: undefined });
  expect(processBadge(unfinishedStarts([ended("background", "2026-01-01T00:00:07Z")]), start + 7_000)).toEqual({
    count: 0,
    nextAt: undefined,
  });
});

const ids = (processes: ShellProcess[]) => processes.map((p) => p.process_id);

it("groups running processes in the given order and finished ones latest first", () => {
  const processes = [
    ended("early", "2026-01-01T00:01:00Z"),
    running("a"),
    ended("late", "2026-01-01T00:03:00Z"),
    { ...base, process_id: "b", state: "waiting" },
    { ...base, process_id: "c", state: "stopping" },
    { ...base, process_id: "killed", state: "signaled", finished_at: "2026-01-01T00:02:00Z", signal: 9 },
  ] satisfies ShellProcess[];
  const groups = processGroups(processes);
  expect(ids(groups.running)).toEqual(["a", "b", "c"]);
  expect(ids(groups.finished)).toEqual(["late", "killed", "early"]);
});

it("orders finishes within one second by their fractional seconds", () => {
  const processes = [ended("tenth", "2026-01-01T00:00:00.1Z"), ended("eleven", "2026-01-01T00:00:00.11Z")];
  expect(ids(processGroups(processes).finished)).toEqual(["eleven", "tenth"]);
});

it("leaves its input unchanged", () => {
  const processes = [ended("early", "2026-01-01T00:01:00Z"), ended("late", "2026-01-01T00:03:00Z")];
  processGroups(processes);
  expect(processes.map((p) => p.process_id)).toEqual(["early", "late"]);
});

it.each([
  [{ state: "waiting" }, "running"],
  [{ state: "background" }, "running"],
  [{ state: "stopping" }, "stopping"],
  [{ state: "exited", finished_at: base.started_at, exit_code: 0 }, "exited"],
  [{ state: "exited", finished_at: base.started_at, exit_code: 2 }, "failed"],
  [{ state: "exited", finished_at: base.started_at, exit_code: 143, stopped: true }, "stopped"],
  [{ state: "signaled", finished_at: base.started_at, signal: 9 }, "failed"],
  [{ state: "signaled", finished_at: base.started_at, signal: 15, stopped: true }, "stopped"],
] as const)("gives %o the status %s", (state, status) =>
  expect(processStatus({ ...base, process_id: "p", ...state } as ShellProcess)).toBe(status),
);
