// How the page shows a session's scheduled jobs. No DOM here, so tests run it
// under Bun.

import type { JobInfo } from "../shared/oxd";

/** Why a session's jobs don't run, if they don't. */
export type Hold = "archived" | "stopped" | null;

/** `at`, in milliseconds since the Unix epoch, to the minute. */
function timeOf(at: number) {
  return new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function nextOf({ next }: JobInfo, hold: Hold) {
  switch (hold) {
    case "archived":
      return "On hold while archived";
    case "stopped":
      return "On hold until you send a prompt";
    case null:
      return `Next run ${timeOf(next)}`;
  }
}

function lastOf({ running, last }: JobInfo) {
  if (running !== null) return "Running now";
  if (last === null) return "No run yet";
  const { at, exit } = last;
  const how = "code" in exit ? `Exit ${exit.code}` : `Signal ${exit.signal}`;
  return `Last run ${timeOf(at)} · ${how}`;
}

/** When a job runs, next runs and last ran, a line for each. */
export function jobDetails(job: JobInfo, hold: Hold) {
  return [job.schedule, nextOf(job, hold), lastOf(job)];
}
