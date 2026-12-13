import type { ContextUsage, Update, UsageWindow } from "./protocol.ts";

export type UsageStatus = { usage: readonly UsageWindow[]; usageAt?: string; context?: ContextUsage };
export const emptyUsage: UsageStatus = { usage: [] };
export function projectUsage(status: UsageStatus, updates: readonly Update[]): UsageStatus {
  for (const update of updates) {
    if (update.type === "usage") status = { ...status, usage: update.usage, usageAt: update.time };
    if (update.type === "context") status = { ...status, context: update.context };
  }
  return status;
}

function duration(seconds: number) {
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400}d`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [hours && `${hours}h`, minutes && `${minutes}m`].filter(Boolean).join(" ") || "1m";
}

const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const hourMinute = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function reading(window: UsageWindow, now: number) {
  const end = Date.parse(window.resets_at);
  const left = (end - now) / 1000;
  const short = duration(window.interval_seconds);
  const label = short === "7d" ? "Weekly" : short.replace(/^(\d+)h$/, "$1-hour");
  if (left <= 0) return { short, label, kind: "reset" } as const;
  const tick = Math.max(0, (100 * (window.interval_seconds - left)) / window.interval_seconds);
  const ahead = window.used_percent - tick;
  const percent = Math.round(window.used_percent);
  const soon = left < 86400;
  const until = soon ? duration(Math.ceil(left)) : `${weekday.format(end)} ${hourMinute.format(end)}`;
  return {
    short,
    label,
    kind: "current",
    percent,
    tick,
    pace: ahead > 0 ? "ahead of pace" : ahead < 0 ? "behind pace" : "even pace",
    until,
    reset: soon ? `resets in ${until}` : `resets ${until}`,
    risk: percent >= 90 || ahead >= 25,
  } as const;
}

export function meter(status: UsageStatus, now: number) {
  const context = status.context;
  const percent = context && Math.round(100 * Math.min(1, Math.max(0, context.tokens / context.window)));
  const windows = status.usage.map((window) => reading(window, now));
  return {
    context: context && percent !== undefined ? { ...context, percent, warning: percent >= 85 } : undefined,
    windows,
    risks: windows.filter((w) => w.kind === "current" && w.risk),
  };
}

export function usageAge(time: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(time)) / 60_000);
  if (minutes < 1) return "updated just now";
  if (minutes < 60) return `updated ${minutes} min ago`;
  return `updated ${duration(minutes * 60)} ago`;
}
