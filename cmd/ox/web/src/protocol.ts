// Types for the oxd protocol described in docs/dev/protocol.md.

export type Option = { id: string; name: string };
export type Model = Option & { efforts: Option[] | null };
export type Harness = { models: Model[]; skills: boolean };
export type ModelEffort = { model: string; effort: string };
export type Settings = ModelEffort & { permission_mode: string };
export type SettingsPatch = Partial<Settings>;
export type Defaults = Settings & { harness: string };
export type Skill = { name: string; description?: string; argument_hint?: string };

// Catalog is harness/list's result: the choices a new or configured session
// may take.
export type Catalog = {
  harnesses: Record<string, Harness>;
  permission_modes: Option[];
  defaults: Defaults;
  commands: { name: string; description: string }[];
  ox_tools: { server: string; names: string[] };
};

export type SessionState = "parked" | "running" | "requires_action" | "idle" | "background";

export const working = (state: SessionState) => state === "running" || state === "requires_action";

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
  paused?: boolean;
  pending?: ModelEffort;
  state: SessionState;
  turn_started_at?: string;
  sidebar_recency?: number;
  process_starts?: string[];
  // unread is the history position of the latest turn the user has not read.
  unread?: number;
};

export type Workspace = {
  workspace_id: string;
  path: string;
  name?: string;
  created_at: string;
  sessions: ListedSession[];
};

type Empty = Record<string, never>;

export type Approval = { request_id: string; request: unknown };
export type ApprovalResponse =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message?: string };
export type FollowUp = { message_id: string; text: string; images?: string[] };
export type FollowUpPatch = { text?: string; remove_image_ids?: string[]; images?: string[] };
type Termination = { exit_code: number; signal?: never } | { signal: number; exit_code?: never };
export type ShellCompletion = { process_id: string; command: string; output: string; stopped?: boolean } & Termination;
export type ShellProcess = { process_id: string; command: string; description?: string; started_at: string } & (
  | { state: "waiting" | "background" | "stopping" }
  | { state: "exited"; finished_at: string; exit_code: number; stopped?: boolean }
  | { state: "signaled"; finished_at: string; signal: number; stopped?: boolean }
);
export type SessionSnapshot = Settings & {
  processes: ShellProcess[];
  follow_ups?: FollowUp[];
  state: SessionState;
  pending?: ModelEffort;
  history: Update[];
  approvals: Approval[];
  queued: Input[];
};

export type UsageWindow = { interval_seconds: number; used_percent: number; resets_at: string };
export type ContextUsage = { tokens: number; window: number };

export type Sender = { from: string; from_label: string; from_name?: string };
export type Report = Sender & { text: string };

type Input = { message_id: string; text?: string } & (
  | { from?: never; reports?: never; images?: string[]; shell_completion?: never }
  | (Sender & { reports?: never; images?: never; shell_completion?: never })
  | { from?: never; reports: Report[]; images?: never; shell_completion?: never }
  | { from?: never; reports?: never; images?: never; shell_completion: ShellCompletion }
);

export type Update = { time?: string } & (
  | ({ type: "prompt"; turn_started_at?: string; sidebar_recency?: number } & Input)
  | ({ type: "prompt_queued" } & Input)
  | ({ type: "prompt_cancelled"; error?: string } & Input)
  | { type: "text_delta" | "reasoning_delta"; text: string; message_id?: string }
  | { type: "state"; state: Exclude<SessionState, "parked">; turn_started_at?: string }
  | ({ type: "approval" } & Approval)
  | { type: "approval_answered" | "approval_cancelled"; request_id: string }
  | { type: "tool_use"; tool_use_id: string; tool_name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; images?: string[]; result: { text: string; is_error: boolean } }
  | {
      type: "result";
      result: { text: string; is_error: boolean; interrupted?: boolean; stopped_by?: "user" | "parent" };
    }
  | { type: "exited"; error?: string }
  | { type: "usage"; usage: readonly UsageWindow[] }
  | { type: "context"; context?: ContextUsage }
  | { type: "processes"; processes: ShellProcess[] }
  | { type: "parked" }
);

export type ImageData = { mime_type: string; data: string };
export type FileContent = { text: string; image?: never } | { image: ImageData; text?: never };
export type FolderEntry = { name: string; folder: boolean };
export type ChangedFile = { path: string; status: "added" | "modified" | "deleted"; added: number; removed: number };
export type Changes = { branch?: string; files: ChangedFile[] };

// Methods maps each method to its params and result.
export type Methods = {
  "workspace/list": [Empty, { workspaces: Workspace[] }];
  "harness/list": [Empty, Catalog];
  "skill/list": [Empty, { skills: Skill[] }];
  "remote/pairing": [Empty, { code?: string }];
  "remote/unpair": [Empty, { code: string }];
  "openrouter/get": [Empty, { key_set: boolean }];
  "openrouter/set": [{ key: string }, Empty];
  "openrouter/clear": [Empty, Empty];
  "session/configure": [SettingsPatch & { session_id: string }, Empty];
  "session/list_folder": [{ session_id: string; path: string }, { entries: FolderEntry[] }];
  "session/list_changes": [{ session_id: string }, Changes];
  "session/read_file": [{ session_id: string; path: string }, FileContent];
  "session/image": [{ session_id: string; image_id: string }, ImageData];
  "session/get": [{ session_id: string }, SessionSnapshot];
  "session/send": [{ session_id: string; text: string; images?: string[] }, { message_id: string }];
  "session/queue_follow_up": Methods["session/send"];
  "session/stop_and_send": Methods["session/send"];
  "session/edit_follow_up": [{ session_id: string; message_id: string } & FollowUpPatch, Empty];
  "session/remove_follow_up": [{ session_id: string; message_id: string }, Empty];
  "workspace/get": [{ workspace_id: string }, { repository: boolean }];
  "session/create": [
    Defaults & { workspace_id: string; worktree?: true; text: string; images?: string[] },
    { session_id: string; message_id: string },
  ];
  "session/approve": [{ session_id: string; request_id: string; response: ApprovalResponse }, Empty];
  "session/stop_process": [{ session_id: string; process_id: string }, Empty];
  "session/interrupt": [{ session_id: string }, Empty];
  "session/pin": [{ session_id: string }, Empty];
  "session/resume": [{ session_id: string }, Empty];
  "session/unpin": [{ session_id: string }, Empty];
  "session/rename": [{ session_id: string; title: string }, Empty];
  "session/archive": [{ session_id: string; discard_changes?: boolean }, { worktree_warning?: string }];
  "session/unarchive": [{ session_id: string }, Empty];
  "session/destroy": [{ session_id: string }, Empty];
  "session/mark_read": [{ session_id: string; through: number }, Empty];
  "workspace/create": [{ path: string }, { workspace_id: string }];
  "workspace/remove": [{ workspace_id: string }, Empty];
  "workspace/rename": [{ workspace_id: string; name: string }, Empty];
};

// Notifications maps each notification the client handles to its params.
export type Notifications = {
  "workspace/created": Omit<Workspace, "sessions" | "name">;
  "workspace/removed": { workspace_id: string };
  "workspace/renamed": { workspace_id: string; name?: string };
  "session/created": ListedSession & { workspace_id: string };
  "session/destroyed": { session_id: string };
  "session/archived": { session_id: string };
  "session/unarchived": { session_id: string };
  "session/pinned": { session_id: string };
  "session/unpinned": { session_id: string };
  "session/paused": { session_id: string };
  "session/resumed": { session_id: string };
  "session/labeled": { session_id: string; label: string };
  "session/unread": { session_id: string; unread: number };
  "session/read": { session_id: string };
  "session/update": { session_id: string } & Update;
  "session/follow_ups": { session_id: string; follow_ups: FollowUp[]; error?: string };
  "session/configured": Settings & { session_id: string; pending?: ModelEffort; error?: string };
};

export type Notification = { [M in keyof Notifications]: { method: M; params: Notifications[M] } }[keyof Notifications];

export type WireNotification = { method: string; params: unknown };

const knownMethods = {
  "workspace/created": true,
  "workspace/removed": true,
  "workspace/renamed": true,
  "session/created": true,
  "session/destroyed": true,
  "session/archived": true,
  "session/unarchived": true,
  "session/pinned": true,
  "session/unpinned": true,
  "session/paused": true,
  "session/resumed": true,
  "session/labeled": true,
  "session/unread": true,
  "session/read": true,
  "session/update": true,
  "session/configured": true,
  "session/follow_ups": true,
} satisfies Record<keyof Notifications, true>;

export function isKnownNotification(notification: WireNotification): notification is Notification {
  return Object.hasOwn(knownMethods, notification.method);
}
