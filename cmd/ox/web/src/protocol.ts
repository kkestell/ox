// Types for the oxd protocol described in docs/dev/protocol.md.

export type Option = { id: string; name: string };
export type Model = Option & { efforts: Option[] };
export type Harness = { models: Model[]; skills: boolean };
export type Defaults = { harness: string; model: string; effort: string; permission_mode: string };

// Catalog is harness/list's result: the choices a new or configured session
// may take.
export type Catalog = {
  harnesses: Record<string, Harness>;
  permission_modes: Option[];
  defaults: Defaults;
  ox_tools: { server: string; names: string[] };
};

export type SessionState = "parked" | "running" | "requires_action" | "idle" | "background";

// Child makes a session a child of the session parent_id.
export type Child = { parent_id: string; name: string; title: string };

// ListedSession is a session as workspace/list gives it.
export type ListedSession = {
  session_id: string;
  label: string;
  harness: string;
  created_at: string;
  directory: string;
  worktree?: string;
  child?: Child;
  archived?: boolean;
  pinned?: boolean;
  state: SessionState;
  // unread is the history position of the latest turn the user has not read.
  unread?: number;
};

export type Workspace = { workspace_id: string; path: string; created_at: string; sessions: ListedSession[] };

type Empty = Record<string, never>;

export type Update =
  | ({ type: "prompt"; text?: string } & (
      | { from?: never; reports?: never }
      | { from: string; reports?: never }
      | { from?: never; reports: unknown[] }
    ))
  | { type: "text_delta"; text: string; message_id?: string }
  | { type: "state"; state: Exclude<SessionState, "parked"> }
  | { type: "approval"; request_id: string; request: unknown }
  | { type: "reasoning_delta" | "tool_use" | "tool_result" | "result" | "exited" | "parked" }
  | { type: "prompt_queued" | "prompt_cancelled" | "approval_answered" | "approval_cancelled" | "usage" | "context" };

// Methods maps each method to its params and result.
export type Methods = {
  "workspace/list": [Empty, { workspaces: Workspace[] }];
  "harness/list": [Empty, Catalog];
  "session/get": [{ session_id: string }, { history: Update[] }];
  "session/pin": [{ session_id: string }, Empty];
  "session/unpin": [{ session_id: string }, Empty];
  "session/rename": [{ session_id: string; title: string }, Empty];
  "session/archive": [{ session_id: string; discard_changes?: boolean }, Empty];
  "session/unarchive": [{ session_id: string }, Empty];
  "session/destroy": [{ session_id: string }, Empty];
  "session/mark_read": [{ session_id: string; through: number }, Empty];
  "workspace/create": [{ path: string }, { workspace_id: string }];
  "workspace/remove": [{ workspace_id: string }, Empty];
};

// Notifications maps each notification the client handles to its params.
export type Notifications = {
  "workspace/created": Omit<Workspace, "sessions">;
  "workspace/removed": { workspace_id: string };
  "session/created": ListedSession & { workspace_id: string };
  "session/destroyed": { session_id: string };
  "session/archived": { session_id: string };
  "session/unarchived": { session_id: string };
  "session/pinned": { session_id: string };
  "session/unpinned": { session_id: string };
  "session/labeled": { session_id: string; label: string };
  "session/unread": { session_id: string; unread: number };
  "session/read": { session_id: string };
  "session/update": { session_id: string } & Update;
};

// Notification is any notification oxd sends. A method in Notifications
// carries that method's params.
export type Notification = { method: string; params: unknown };
