import { useEffect, useReducer } from "react";
import type { ShellProcess } from "./protocol.ts";

export const finished = (p: ShellProcess) => p.state === "exited" || p.state === "signaled";

export const unfinishedStarts = (processes: readonly ShellProcess[]) =>
  processes.filter((p) => !finished(p)).map((p) => p.started_at);

// Keep transient commands out of both the header badge and the sidebar.
const badgeDelay = 5_000;

export function processBadge(starts: readonly string[] | undefined, now: number) {
  let count = 0;
  let nextAt: number | undefined;
  for (const start of starts ?? []) {
    const at = Date.parse(start) + badgeDelay;
    if (at <= now) count++;
    else if (nextAt === undefined || at < nextAt) nextAt = at;
  }
  return { count, nextAt };
}

export function useProcessBadge(starts?: readonly string[]) {
  const [, refresh] = useReducer((tick: number) => tick + 1, 0);
  const { count, nextAt } = processBadge(starts, Date.now());
  useEffect(() => {
    if (nextAt === undefined) return;
    const timer = setTimeout(refresh, Math.max(0, nextAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextAt]);
  return count;
}

// Running processes keep the order oxd gives; finished ones are latest first.
export function processGroups(processes: readonly ShellProcess[]): {
  running: ShellProcess[];
  finished: ShellProcess[];
} {
  const ended = (p: ShellProcess) => ("finished_at" in p ? Date.parse(p.finished_at) : 0);
  return {
    running: processes.filter((p) => !finished(p)),
    finished: processes.filter(finished).sort((a, b) => ended(b) - ended(a)),
  };
}

export type Status = "running" | "stopping" | "exited" | "failed" | "stopped";

export function processStatus(p: ShellProcess): Status {
  switch (p.state) {
    case "waiting":
    case "background":
      return "running";
    case "stopping":
      return "stopping";
    case "exited":
      return p.stopped ? "stopped" : p.exit_code === 0 ? "exited" : "failed";
    case "signaled":
      return p.stopped ? "stopped" : "failed";
  }
}
