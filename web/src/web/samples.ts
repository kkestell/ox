// Stand-ins for what the page shows and urd does not have yet: a draft's
// settings and shell commands. They live in this page and never
// reach urd. Each goes when urd gains the real thing.

import type { ProcessRow, SessionId } from "./session";
import type { Setting } from "./urd";

/**
 * A draft's settings. urd learns an agent's settings only from a session on
 * it, so picks here are not sent.
 */
export const sampleSettings: readonly Setting[] = [
  {
    id: "model",
    name: "Model",
    value: "sample",
    choices: [
      { value: "sample", name: "Sample Model" },
      { value: "sample-mini", name: "Sample Model Mini" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    value: "medium",
    choices: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
];

/** This page's sample commands, by session. */
export class Samples {
  private readonly began = Date.now();
  /** When the user stopped each session's running command. */
  private readonly stops = new Map<SessionId, number>();

  /** One command running until stopped, and one finished. */
  processes(session: SessionId): ProcessRow[] {
    const at = (time: number) => new Date(time).toISOString();
    const stopped = this.stops.get(session);
    return [
      {
        processId: "sample-finished",
        command: "echo 'sample data'",
        description: "Sample: finished command",
        startedAt: at(this.began - 90_000),
        state: "exited",
        finishedAt: at(this.began - 60_000),
        exitCode: 0,
      },
      {
        processId: "sample-running",
        command: "sleep 86400 # sample data",
        description: "Sample: running command",
        startedAt: at(this.began - 30_000),
        ...(stopped === undefined
          ? { state: "background" }
          : {
              state: "signaled",
              finishedAt: at(stopped),
              signal: 15,
              stopped: true,
            }),
      },
    ];
  }

  stopProcess(session: SessionId) {
    this.stops.set(session, Date.now());
  }
}
