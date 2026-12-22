// urd's wire types, as `crates/ur-protocol` defines them. Its tests pin their
// JSON. Those the page does not use are left out.

/** `PROTOCOL` in `crates/ur-protocol/src/message.rs`. */
export const protocol = 13;

export type Hello = {
  protocol: number;
  name: string;
  build: string;
  pid: number;
};

/** The first line urd sends. */
export type HelloReply =
  | { type: "welcome"; protocol: number; build: string; pid: number }
  | { type: "error"; message: string };

export type HarnessInfo = { id: string; name: string };

export type Choice = { value: string; name: string };

/** A setting as the session's agent reports it. */
export type Setting = {
  id: string;
  name: string;
  value: string;
  choices: readonly Choice[];
};

export type Stop =
  | "Parked"
  | "User"
  | "Interrupted"
  | { Failed: string }
  | { Exited: { code: number } | { signal: number } };

export type SessionState =
  | "Starting"
  | "Ready"
  | "Stopping"
  | { Working: { work: number } }
  | { Interrupting: number }
  | { Stopped: Stop };

export type SessionInfo = {
  id: number;
  directory: string;
  /** The name of its agent, not its ID. */
  harness: string;
  /** Empty before the first prompt. */
  title: string;
  settings: readonly Setting[];
  archived: boolean;
  state: SessionState;
};

export type Item =
  | { User: string }
  | { Text: { text: string; thinking: boolean; complete: boolean } }
  | {
      Tool: {
        name: string;
        arguments: unknown;
        status:
          "Pending" | "Running" | "Succeeded" | "Failed" | "NotRun" | "Unknown";
        result: readonly unknown[];
      };
    }
  | {
      Outcome: "Completed" | "Interrupted" | "Truncated" | { Failed: string };
    };

export type RequestBody =
  | { type: "list_harnesses" }
  | { type: "watch_sessions" }
  | { type: "open_conversation"; session: number }
  | { type: "start_session"; directory: string; harness: string }
  | { type: "send"; session: number; text: string }
  | { type: "configure"; session: number; setting: string; value: string }
  | { type: "interrupt"; session: number; work: number }
  | { type: "stop_session"; session: number }
  | { type: "archive_session"; session: number; archived: boolean };

/** Every response carries the ID of the request it answers. */
export type Response = { id: number } & (
  | { type: "harnesses"; harnesses: HarnessInfo[] }
  | { type: "session"; session: SessionInfo }
  | { type: "snapshot_end" }
  | { type: "item"; position: number; item: Item }
  | { type: "append"; position: number; text: string; complete: boolean }
  | { type: "queued"; texts: string[] }
  | { type: "session_started"; session: number }
  | { type: "accepted" }
  | { type: "error"; message: string }
);
