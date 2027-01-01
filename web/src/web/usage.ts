// How much of a subscription is used, and how that compares with the time
// gone. No DOM here, so tests run it under Bun.

import type { Setting, Usage, UsageLimit } from "../shared/oxd";
import type { AgentId, SessionSummary } from "./session";

/**
 * How use compares with the time gone: `under` leaves some unused at the
 * reset, and `over` runs out before it.
 */
export type Pace = "very-under" | "under" | "even" | "over" | "very-over";

/** The limits of what pays for `agent` on the model in `settings`, if known. */
export function limitsOf(
  usage: readonly Usage[],
  agent: AgentId,
  settings: readonly Setting[],
  pending: Readonly<Record<string, string>> = {},
) {
  const model =
    pending["model"] ?? settings.find(({ id }) => id === "model")?.value ?? "";
  return usage.find(
    ({ harness, models }) => harness === agent && model.startsWith(models),
  )?.limits;
}

/** The share of its context window that `session` uses, unless it is to change models. */
export function contextOf({
  context,
  pending,
}: Pick<SessionSummary, "context" | "pending">) {
  return pending["model"] === undefined ? context : null;
}

/** The limit that lasts the shortest, if there are any. */
export function shortest(limits: readonly UsageLimit[]) {
  return limits.toSorted((a, b) => a.seconds - b.seconds)[0];
}

/** What a limit is called: how long it lasts, such as "5h". */
export function limitName({ seconds }: UsageLimit) {
  return compact(seconds, 1);
}

/** A limit at `now`, or null if it has reset since it was read. */
export function limitAt({ seconds, used, resets }: UsageLimit, now: number) {
  const left = Math.ceil((resets - now) / 1000);
  if (left <= 0) return null;
  /** The percentage of its time gone. */
  const elapsed = (100 * Math.max(seconds - left, 0)) / seconds;
  return {
    elapsed,
    pace: paceOf(used - elapsed),
    left: compact(Math.max(left, 60), 2),
  };
}

function paceOf(ahead: number): Pace {
  if (ahead <= -25) return "very-under";
  if (ahead <= -10) return "under";
  if (ahead >= 25) return "very-over";
  if (ahead >= 10) return "over";
  return "even";
}

/** The largest units of `seconds`, at most `count` of them, such as "6d 9h". */
function compact(seconds: number, count: number) {
  const units: [number, string][] = [
    [Math.floor(seconds / 86400), "d"],
    [Math.floor((seconds % 86400) / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "m"],
  ];
  const first = units.findIndex(([value]) => value > 0);
  return units
    .slice(first, first + count)
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value}${unit}`)
    .join(" ");
}
