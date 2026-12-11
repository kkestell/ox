import type { ShellProcess } from "./protocol.ts";

export const finished = (p: ShellProcess) => p.state === "exited" || p.state === "signaled";

// Wait long enough for transient commands to finish before putting them in the header.
const badgeDelay = 5_000;

export function processBadge(processes: readonly ShellProcess[], now: number) {
  let count = 0;
  let nextAt: number | undefined;
  for (const process of processes) {
    if (finished(process)) continue;
    const at = Date.parse(process.started_at) + badgeDelay;
    if (at <= now) count++;
    else if (nextAt === undefined || at < nextAt) nextAt = at;
  }
  return { count, nextAt };
}

// Running processes come first, in the order oxd gives; finished ones are latest first.
export function processOrder(processes: readonly ShellProcess[]): ShellProcess[] {
  const ended = (p: ShellProcess) => ("finished_at" in p ? Date.parse(p.finished_at) : 0);
  return [...processes.filter((p) => !finished(p)), ...processes.filter(finished).sort((a, b) => ended(b) - ended(a))];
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
