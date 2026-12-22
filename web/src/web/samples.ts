// Stand-ins for what the page shows and urd does not have yet: a draft's
// settings, approvals, shell commands, and child sessions. They live in this
// page and never reach urd. Each goes when urd gains the real thing.

import type {
  Approval,
  ApprovalMode,
  ProcessRow,
  SessionId,
  SessionSummary,
} from "./session";
import type { Entry } from "./entries";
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

/** The ID of the one child session. */
export const sampleChildId: SessionId = "sample";

/** A child of `parent`, which shows what only a child or a stopped session does. */
export function sampleChild(parent: SessionSummary): SessionSummary {
  return {
    ...parent,
    id: sampleChildId,
    title: null,
    label: "Sample: child session",
    parent: parent.id,
    phase: "stored",
    failure: null,
    stopped: true,
  };
}

export const sampleEntries: readonly Entry[] = [
  { id: 0, kind: "user", text: "Show me what a child session looks like." },
  {
    id: 1,
    kind: "agent",
    text: "This session is sample data. urd has no child sessions yet, so nothing sent here goes anywhere.",
  },
];

export const sampleSteers: readonly string[] = ["Sample steer"];

/** This page's sample approvals and commands, by session. */
export class Samples {
  private readonly began = Date.now();
  private readonly modes = new Map<SessionId, ApprovalMode>([
    [sampleChildId, "manual"],
  ]);
  private readonly answered = new Set<SessionId>();
  /** When the user stopped each session's running command. */
  private readonly stops = new Map<SessionId, number>();

  /** YOLO unless picked otherwise, since urd's agents run every call. */
  mode(session: SessionId): ApprovalMode {
    return this.modes.get(session) ?? "yolo";
  }

  setMode(session: SessionId, mode: ApprovalMode) {
    this.modes.set(session, mode);
  }

  /** One call, waiting in Manual until answered. */
  approvals(session: SessionId, directory: string): Approval[] {
    if (this.mode(session) === "yolo" || this.answered.has(session)) return [];
    const note =
      "Sample data. urd does not ask for approval yet: agents run every call.";
    return [
      {
        id: `sample-${session}`,
        tool: "sample",
        directory,
        input: JSON.stringify({ note }, null, 2),
      },
    ];
  }

  answer(session: SessionId) {
    this.answered.add(session);
  }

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
