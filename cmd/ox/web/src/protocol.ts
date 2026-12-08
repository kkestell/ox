// Types for the oxd protocol described in docs/dev/protocol.md.

export type Option = { id: string; name: string };
export type Model = Option & { efforts: Option[] };
export type Harness = { models: Model[]; skills: boolean };
export type Defaults = { harness: string; model: string; effort: string; permission_mode: string };

export type Settings = { model: string; effort: string; permission_mode: string };
export type SettingsPatch = {
  [K in keyof Settings]: Pick<Settings, K> & Partial<Omit<Settings, K>>;
}[keyof Settings];

// ModelEffort is a model and effort change the harness has not applied yet.
export type ModelEffort = { model: string; effort: string };

export const notFound = -32001;

// worktreeHasWork is the error of an archive or destroy that would lose work
// in the session's worktree.
export const worktreeHasWork = -32004;

// Child makes a session a child of the session parent_id.
export type Child = { parent_id: string; name: string; title: string };

export type SessionState = "parked" | "running" | "requires_action" | "idle" | "background";

// settled is a state in which a session is idle, so its settings can change
// and it can be archived.
export const settled = (state: SessionState) => state === "idle" || state === "background" || state === "parked";

export type ToolResult = { text: string; is_error: boolean };

export type ApprovalRequest = { tool_name: string; input: Record<string, unknown>; tool_use_id?: string };

export type ApprovalResponse =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

// Prompt is a client prompt, named by the message ID oxd assigned it, with the IDs of its images, a message from the
// session from, or the reports of the session's children. A prompt with only
// images has no text.
export type Prompt = { message_id: string; text?: string } & (
  | { from?: never; from_label?: never; images?: string[]; reports?: never }
  | { from: string; from_label: string; images?: never; reports?: never }
  | { from?: never; from_label?: never; images?: never; reports: Report[] }
);

// Report is the account of one of its turns that a session sends the session
// that started it, as a child or a session another session started.
export type Report = { from: string; from_label: string; text: string };

export type Update = { time: string } & (
  | ({ type: "prompt" | "prompt_queued" | "prompt_cancelled" } & Prompt)
  | (OtherUpdate & { message_id?: string })
);

type OtherUpdate =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_use"; tool_use_id: string; tool_name: string; input?: unknown }
  | { type: "tool_result"; tool_use_id: string; result: ToolResult; images?: string[] }
  | { type: "result"; result: ToolResult }
  | { type: "state"; state: Exclude<SessionState, "parked"> }
  | { type: "parked" }
  | { type: "approval"; request_id: string; request: ApprovalRequest }
  | { type: "approval_answered"; request_id: string }
  | { type: "approval_cancelled"; request_id: string }
  | { type: "exited"; error: string }
  | { type: "usage"; usage: UsageWindow[] }
  | { type: "context"; context?: ContextUsage };

// ContextUsage is the tokens in the model's context and its context window.
export type ContextUsage = { tokens: number; window: number };

// UsageWindow is one window of a harness's subscription usage.
export type UsageWindow = { interval_seconds: number; used_percent: number; resets_at: string };

export type FolderEntry = { name: string; folder: boolean };

// ChangedFile is a file that differs from where its session's branch left the
// workspace's branch, with the lines its change adds and removes.
export type ChangedFile = {
  path: string;
  status: "added" | "modified" | "deleted";
  added: number;
  removed: number;
};

// Changes is a session directory's branch, absent when HEAD is detached, and
// its changed files.
export type Changes = { branch?: string; files: ChangedFile[] };

// ListedSession is a session as workspace/list and session/created give it.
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

export type Notification =
  | { method: "session/update"; params: Update & { session_id: string } }
  | { method: "workspace/created"; params: { workspace_id: string; path: string; created_at: string } }
  | { method: "workspace/removed"; params: { workspace_id: string } }
  | { method: "session/created"; params: Omit<ListedSession, "archived" | "pinned"> & { workspace_id: string } }
  | { method: "session/labeled"; params: { session_id: string; label: string } }
  | {
      method: "session/configured";
      params: Settings & { session_id: string; pending?: ModelEffort; error?: string };
    }
  | { method: "session/destroyed"; params: { session_id: string } }
  | { method: "session/archived"; params: { session_id: string } }
  | { method: "session/unarchived"; params: { session_id: string } }
  | { method: "session/pinned"; params: { session_id: string } }
  | { method: "session/unpinned"; params: { session_id: string } }
  | { method: "session/unread"; params: { session_id: string; unread: number } }
  | { method: "session/read"; params: { session_id: string } };

type Empty = Record<string, never>;

// Prompted is a prompt's text and images, the images as base64.
type Prompted = { text: string; images?: string[] };

export type Skill = { name: string; description?: string; argument_hint?: string };

export type Methods = {
  "harness/list": [
    Empty,
    {
      harnesses: Record<string, Harness>;
      permission_modes: Option[];
      defaults: Defaults;
      ox_tools: { server: string; names: string[] };
    },
  ];
  "skill/list": [Empty, { skills: Skill[] }];
  "iphone/pairing": [Empty, { code?: string }];
  "iphone/unpair": [Empty, { code?: string }];
  "openrouter/get": [Empty, { key_set: boolean }];
  "openrouter/set": [{ key: string }, Empty];
  "openrouter/clear": [Empty, Empty];
  "workspace/create": [{ path: string }, { workspace_id: string }];
  "workspace/list": [
    Empty,
    { workspaces: { workspace_id: string; path: string; created_at: string; sessions: ListedSession[] }[] },
  ];
  "workspace/remove": [{ workspace_id: string }, Empty];
  "workspace/get": [{ workspace_id: string }, { repository: boolean }];
  "session/list_folder": [{ session_id: string; path: string }, { entries: FolderEntry[] }];
  "session/read_file": [{ session_id: string; path: string }, { text: string }];
  "session/list_changes": [{ session_id: string }, Changes];
  "session/create": [
    Omit<Settings, "effort"> &
      Prompted & {
        effort?: string;
        workspace_id: string;
        harness: string;
        worktree?: boolean;
      },
    { session_id: string; message_id: string },
  ];
  "session/get": [
    { session_id: string },
    Settings & {
      pending?: ModelEffort;
      state: SessionState;
      approvals: { request_id: string; request: ApprovalRequest }[];
      queued: Prompt[];
      history: Update[];
    },
  ];
  "session/send": [{ session_id: string } & Prompted, { message_id: string }];
  "session/interrupt": [{ session_id: string }, Empty];
  "session/configure": [SettingsPatch & { session_id: string }, Empty];
  "session/approve": [{ session_id: string; request_id: string; response: ApprovalResponse }, Empty];
  "session/destroy": [{ session_id: string }, Empty];
  "session/archive": [{ session_id: string; discard_changes?: boolean }, Empty];
  "session/unarchive": [{ session_id: string }, Empty];
  "session/pin": [{ session_id: string }, Empty];
  "session/unpin": [{ session_id: string }, Empty];
  "session/rename": [{ session_id: string; title: string }, Empty];
  "session/mark_read": [{ session_id: string; through: number }, Empty];
  "session/image": [{ session_id: string; image_id: string }, { mime_type: string; data: string }];
};
