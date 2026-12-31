// How the page shows a session's shell commands. No DOM here, so tests run
// it under Bun.

import type { ProcessInfo } from "../shared/oxd";

/**
 * Keeps short commands out of the badges: a command counts once it has run
 * this long, so one that ends at once never flashes one.
 */
export const badgeDelayMs = 5000;

/**
 * How many of the commands that started at `starts` have run at least
 * `badgeDelayMs` by `now`, and when the next of the others will have, if any.
 */
export function processBadge(starts: readonly number[], now: number) {
  const crossings = starts.map((start) => start + badgeDelayMs);
  const upcoming = crossings.filter((at) => at > now);
  return {
    count: crossings.length - upcoming.length,
    next: upcoming.length > 0 ? Math.min(...upcoming) : null,
  };
}

/** How a command ended, or null while it runs, stopping included. */
export function endOf({ state }: ProcessInfo) {
  return typeof state === "string" ? null : state.ended;
}

/**
 * The commands still running, stopping included, in the server's order,
 * and those finished, the latest to finish first.
 */
export function processGroups(processes: readonly ProcessInfo[]) {
  const running = processes.filter((process) => endOf(process) === null);
  const finished = processes
    .filter((process) => endOf(process) !== null)
    .sort((a, b) => (endOf(b)?.at ?? 0) - (endOf(a)?.at ?? 0));
  return { running, finished };
}

/** Whether a command ended badly: by a signal or a nonzero exit, unasked. */
export function processFailed(process: ProcessInfo) {
  const end = endOf(process);
  if (end === null || end.stopped) return false;
  return "signal" in end.exit || end.exit.code !== 0;
}

/** Whole seconds as "7s", "3m 7s", or "1h 3m 7s". */
export function formatElapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const tail = `${seconds % 60}s`;
  if (minutes === 0) return tail;
  const rest = `${minutes % 60}m ${tail}`;
  return minutes < 60 ? rest : `${Math.floor(minutes / 60)}h ${rest}`;
}

/** A command's state and how long it ran, or has run by `now`. */
export function processDetail(process: ProcessInfo, now: number) {
  const elapsed = (endOf(process)?.at ?? now) - process.started;
  const duration = elapsed < 1000 ? "<1s" : formatElapsed(elapsed);
  return `${stateLabel(process)} · ${duration}`;
}

function stateLabel({ state }: ProcessInfo) {
  switch (state) {
    case "waiting":
      return "Running";
    case "background":
      return "Background";
    case "stopping":
      return "Stopping";
    default: {
      const { exit, stopped } = state.ended;
      const result =
        "code" in exit ? `Exit ${exit.code}` : `Signal ${exit.signal}`;
      return stopped ? `Stopped · ${result}` : result;
    }
  }
}
