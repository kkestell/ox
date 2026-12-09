import type { ContextUsage, Update, UsageWindow } from "./protocol.ts";

export type UsageStatus = { usage: readonly UsageWindow[]; context?: ContextUsage };
export const emptyUsage: UsageStatus = { usage: [] };
export function projectUsage(status: UsageStatus, updates: readonly Update[]): UsageStatus {
  for (const update of updates) {
    if (update.type === "usage") status = { ...status, usage: update.usage };
    if (update.type === "context") status = { ...status, context: update.context };
  }
  return status;
}

export type Pace = "very-under" | "under" | "over" | "very-over";
export type Reading = { kind: "current"; percent: number; pace?: Pace; left: string } | { kind: "reset" };

function compact(seconds: number, units: number): string {
  const parts: [number, string][] = [
    [Math.floor(seconds / 86400), "d"],
    [Math.floor((seconds % 86400) / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "m"],
  ];
  return (
    parts
      .filter(([n]) => n > 0)
      .slice(0, units)
      .map(([n, unit]) => `${n}${unit}`)
      .join(" ") || "0m"
  );
}

export const windowName = (window: UsageWindow) => compact(window.interval_seconds, 1);

export function reading(window: UsageWindow, now: number): Reading {
  const left = (Date.parse(window.resets_at) - now) / 1000;
  if (left <= 0) return { kind: "reset" };
  const passed = (100 * Math.max(window.interval_seconds - left, 0)) / window.interval_seconds;
  const ahead = window.used_percent - passed;
  const pace: Pace | undefined =
    ahead <= -25 ? "very-under" : ahead <= -10 ? "under" : ahead >= 25 ? "very-over" : ahead >= 10 ? "over" : undefined;
  return {
    kind: "current",
    percent: Math.round(window.used_percent),
    pace,
    left: compact(Math.max(Math.ceil(left), 60), 2),
  };
}

export const contextFraction = (context: ContextUsage) => Math.min(Math.max(context.tokens / context.window, 0), 1);
export const contextSummary = (context: ContextUsage) =>
  `${Math.round(contextFraction(context) * 100)}% of ${context.window.toLocaleString("en-US")} tokens used`;
