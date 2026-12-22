// How the page shows a session's shell commands. No DOM here, so tests run
// it under Bun.

import type { ProcessRow } from "./session";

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

/**
 * The commands still running, stopping included, in the server's order,
 * and those finished, the latest to finish first.
 */
export function processGroups(processes: readonly ProcessRow[]) {
  const running = processes.filter((row) => row.finishedAt === undefined);
  const finished = processes
    .filter((row) => row.finishedAt !== undefined)
    .sort(
      (a, b) => Date.parse(b.finishedAt ?? "") - Date.parse(a.finishedAt ?? ""),
    );
  return { running, finished };
}

/** Whether a command ended badly: by a signal or a nonzero exit, unasked. */
export function processFailed(row: ProcessRow) {
  if (row.finishedAt === undefined || row.stopped) return false;
  return row.state === "signaled" || row.exitCode !== 0;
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
export function processDetail(row: ProcessRow, now: number) {
  const end = row.finishedAt === undefined ? now : Date.parse(row.finishedAt);
  const elapsed = end - Date.parse(row.startedAt);
  const duration = elapsed < 1000 ? "<1s" : formatElapsed(elapsed);
  return `${processState(row)} · ${duration}`;
}

function processState(row: ProcessRow) {
  switch (row.state) {
    case "waiting":
      return "Running";
    case "background":
      return "Background";
    case "stopping":
      return "Stopping";
    case "exited":
    case "signaled": {
      const result =
        row.state === "exited"
          ? `Exit ${row.exitCode ?? 0}`
          : `Signal ${row.signal ?? 0}`;
      return row.stopped ? `Stopped · ${result}` : result;
    }
  }
}
