// The status line's usage readings, the port of OxKit's UsageWindow reading
// and ContextUsage.
import type { ContextUsage, UsageWindow } from "./protocol";

// Pace is how a window's use compares with the share of it that has passed:
// under leaves allowance unused at the reset, and over runs out before it.
export type Pace = "very-under" | "under" | "over" | "very-over";

// Reading is a window at a moment: its use, pace, and time left, or reset once
// the reset has passed and the reading is out of date.
export type Reading = { kind: "current"; percent: number; pace?: Pace; left: string } | { kind: "reset" };

// compact is seconds in days, hours, and minutes, at most units of them
// starting from the largest nonzero one, such as "6d 9h" or "44m".
function compact(seconds: number, units: number): string {
  const parts: [number, string][] = [
    [Math.floor(seconds / 86400), "d"],
    [Math.floor((seconds % 86400) / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "m"],
  ];
  const first = parts.findIndex(([n]) => n > 0);
  if (first < 0) return "0m";
  return parts
    .slice(first, first + units)
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n}${unit}`)
    .join(" ");
}

// windowName is a window's length, such as "5h" or "7d".
export const windowName = (window: UsageWindow) => compact(window.interval_seconds, 1);

// reading is a window at now, in milliseconds. Use within 10 points of the
// share of time passed has no pace, and use 25 points or more off it is very
// under or very over.
export function reading(window: UsageWindow, now: number): Reading {
  const left = Math.ceil((Date.parse(window.resets_at) - now) / 1000);
  if (left <= 0) return { kind: "reset" };
  const passed = (100 * Math.max(window.interval_seconds - left, 0)) / window.interval_seconds;
  const ahead = window.used_percent - passed;
  const pace: Pace | undefined =
    ahead <= -25 ? "very-under" : ahead <= -10 ? "under" : ahead >= 25 ? "very-over" : ahead >= 10 ? "over" : undefined;
  return { kind: "current", percent: Math.round(window.used_percent), pace, left: compact(Math.max(left, 60), 2) };
}

// contextFraction is the share of the context window in use, from 0 to 1.
export const contextFraction = (context: ContextUsage) => Math.min(Math.max(context.tokens / context.window, 0), 1);

// contextSummary is the context ring's description.
export const contextSummary = (context: ContextUsage) =>
  `${Math.round(contextFraction(context) * 100)}% of ${context.window.toLocaleString("en-US")} tokens used`;
