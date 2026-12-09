import type { TextFragment } from "./scripts.ts";

export type Unavailable = { unavailable: string };
export type Browser = "chromium" | "webkit";
export type Mode = "production" | "profiling";
export type Arrival = { fragment: TextFragment; at: number };
export type Checkpoint = { fragment: number; at: number };
export type Interval = { start: number; end: number };
export type Counters = Record<"TaskDuration" | "ScriptDuration" | "LayoutDuration" | "RecalcStyleDuration", number>;
export type Observation = {
  start: number;
  end: number;
  arrivals: Arrival[];
  checkpoints: Checkpoint[];
  frames: number[];
  longTasks: Interval[] | Unavailable;
  commits: Interval[] | Unavailable;
  mountCommits: number;
  history: Record<string, number> | undefined;
  errors: string[];
  resultReceived: boolean;
};
export type Sample = {
  browser: Browser;
  mode: Mode;
  sends: number[];
  acknowledgments: number;
  elapsed: number;
  page: Observation;
  counters: Counters | Unavailable;
};
