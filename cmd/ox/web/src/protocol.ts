// Types for the oxd protocol described in docs/protocol.md.

export type Option = { id: string; name: string };
export type Model = Option & { efforts: Option[] };
export type Harness = { models: Model[] };
export type Defaults = { harness: string; model: string; effort: string; permission_mode: string };

export type Settings = { model: string; effort: string; permission_mode: string };
export type SettingsPatch = {
  [K in keyof Settings]: Pick<Settings, K> & Partial<Omit<Settings, K>>;
}[keyof Settings];

export const notFound = -32001;

// notRepository is workspace/list_changes's error for a directory outside a
// Git repository.
export const notRepository = "not a git repository";

// Child makes a session a child of the session parent_id.
export type Child = { parent_id: string; name: string; title: string };

export type SessionState = "parked" | "running" | "requires_action" | "idle" | "background";

// settled is a state in which a session is idle, so its settings can change
// and it can be archived.
export const settled = (state: SessionState) => state === "idle" || state === "background" || state === "parked";

export type ToolResult = { text: string; is_error: boolean };

export type ApprovalRequest = { tool_name: string; input: Record<string, unknown> };

export type ApprovalResponse =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string; interrupt?: boolean };

// Prompt is a client prompt, named by the message ID the page chose or
// session/send returned, with the IDs of its images, a message from the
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
  | { type: "tool_use"; tool_use_id: string; tool_name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; result: ToolResult; images?: string[] }
  | { type: "result"; result: ToolResult }
  | { type: "state"; state: Exclude<SessionState, "parked"> }
  | { type: "parked" }
  | { type: "approval"; request_id: string; request: ApprovalRequest }
  | { type: "approval_answered"; request_id: string }
  | { type: "approval_cancelled"; request_id: string }
  | { type: "exited"; error: string }
  | { type: "usage"; usage: UsageWindow[] };

// UsageWindow is one window of a harness's subscription usage.
export type UsageWindow = { interval_seconds: number; used_percent: number; resets_at: string };

export type FolderEntry = { name: string; folder: boolean };

// FileRoot names the directory a file request reads beneath: a session's
// directory, or a workspace's.
export type FileRoot = { session_id: string; workspace_id?: never } | { workspace_id: string; session_id?: never };

// Hunk is one section of a file's diff. Each line keeps git's one-character
// prefix: a space for context, - for a removed line, + for an added one.
export type Hunk = { old_start: number; new_start: number; lines: string[] };

// ChangedFile is a file that differs from where its session's branch left the
// workspace's branch: the lines it adds and removes, when Git counts them, and
// its hunks, or the reason they cannot be shown.
export type ChangedFile = {
  path: string;
  status: "added" | "modified" | "deleted";
  counts?: { added: number; removed: number };
} & ({ hunks: Hunk[]; reason?: never } | { hunks: null; reason: string });

// Head is what a repository's HEAD is: a branch, or, when HEAD is detached,
// a commit, named by its short hash.
export type Head = { type: "branch" | "commit"; name: string };

export type Changes = { head: Head; files: ChangedFile[] };

// Account is a gh account on github.com; error says why its pull requests
// could not be read.
export type Account = { login: string; error?: never } | { login: string; error: string };

export type PullRequestGroup = "attention" | "review" | "authored";

export type PullRequestReason =
  | "conflicts"
  | "checks_failed"
  | "changes_requested"
  | "behind"
  | "ready_to_merge"
  | "checks_running"
  | "waiting_for_review";

export type PullRequest = {
  account: string;
  url: string;
  repository: string;
  number: number;
  title: string;
  author: string;
  draft: boolean;
  group: PullRequestGroup;
  reason?: PullRequestReason;
};

export type Notification =
  | { method: "session/update"; params: Update & { session_id: string } }
  | { method: "workspace/created"; params: { workspace_id: string; path: string; created_at: string } }
  | { method: "workspace/removed"; params: { workspace_id: string } }
  | {
      method: "session/created";
      params: {
        session_id: string;
        workspace_id: string;
        label: string;
        harness: string;
        created_at: string;
        directory: string;
        worktree?: string;
        child?: Child;
        state: SessionState;
      };
    }
  | { method: "session/labeled"; params: { session_id: string; label: string } }
  | { method: "session/configured"; params: Settings & { session_id: string } }
  | { method: "session/destroyed"; params: { session_id: string } }
  | { method: "session/archived"; params: { session_id: string } }
  | { method: "session/unarchived"; params: { session_id: string } }
  | { method: "session/pinned"; params: { session_id: string } }
  | { method: "session/unpinned"; params: { session_id: string } };

type Empty = Record<string, never>;

export type Methods = {
  "harness/list": [
    Empty,
    { harnesses: Record<string, Harness>; permission_modes: Option[]; defaults: Defaults; os: string },
  ];
  "workspace/create": [{ path: string }, { workspace_id: string }];
  "workspace/list": [
    Empty,
    {
      workspaces: {
        workspace_id: string;
        path: string;
        created_at: string;
        sessions: {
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
        }[];
      }[];
    },
  ];
  "workspace/remove": [{ workspace_id: string }, Empty];
  "workspace/list_folder": [FileRoot & { path: string }, { entries: FolderEntry[] }];
  "workspace/read_file": [FileRoot & { path: string }, { text: string } | { image_version: string }];
  "workspace/reveal": [FileRoot & { path: string }, Empty];
  "workspace/list_changes": [FileRoot, Changes];
  "github/list_pull_requests": [Empty, { accounts: Account[]; pull_requests: PullRequest[] }];
  "session/create": [
    Omit<Settings, "effort"> & {
      effort?: string;
      session_id?: string;
      workspace_id: string;
      harness: string;
      worktree?: boolean;
    },
    { session_id: string; existing?: boolean },
  ];
  "session/get": [
    { session_id: string },
    Settings & {
      state: SessionState;
      approvals: { request_id: string; request: ApprovalRequest }[];
      queued: Prompt[];
      history: Update[];
    },
  ];
  "session/send": [
    { session_id: string; message_id?: string; text: string; images?: string[] },
    { message_id: string },
  ];
  "session/interrupt": [{ session_id: string }, Empty];
  "session/configure": [SettingsPatch & { session_id: string }, Empty];
  "session/approve": [{ session_id: string; request_id: string; response: ApprovalResponse }, Empty];
  "session/destroy": [{ session_id: string }, Empty];
  "session/archive": [{ session_id: string }, Empty];
  "session/unarchive": [{ session_id: string }, Empty];
  "session/pin": [{ session_id: string }, Empty];
  "session/unpin": [{ session_id: string }, Empty];
};
