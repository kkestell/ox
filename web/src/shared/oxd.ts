// oxd's wire types, as `crates/ox-protocol` defines them. Its tests pin their
// JSON. Those the web client does not use are left out.

/** `Attachments::LIMIT` in `crates/ox-protocol/src/attachments.rs`, in bytes. */
export const imagesLimit = 10 * 2 ** 20;

export type HarnessInfo = { id: string; name: string };

export type Choice = { value: string; name: string };

/** A model an agent offers. */
export type Model = {
  /** The value of the setting `model` that picks it. */
  id: string;
  name: string;
  /** The values the setting `effort` takes on it, or none if it takes no effort. */
  efforts: readonly Choice[];
};

/**
 * What the user chooses models for: to pick from for a session of their own,
 * or to allow child sessions besides their parent's.
 */
export type Purpose = "sessions" | "children";

/** A model of one of the agents, with only the efforts it can be used at. */
export type HarnessModel = Model & {
  /** The ID of the agent that offers it. */
  harness: string;
};

/** An MCP server of the user's. */
export type McpServer = {
  name: string;
  command: string;
  args: readonly string[];
  /** The names of the variables set for it. oxd keeps their values to itself. */
  env: readonly string[];
  /** Whether agents get its tools. */
  on: boolean;
};

/** An MCP server to save. */
export type McpServerDraft = {
  name: string;
  command: string;
  args: readonly string[];
  /** All its variables by name. Null keeps the value one has. */
  env: Readonly<Record<string, string | null>>;
};

/** A skill the user can run by sending `/`, its name and any arguments. */
export type Skill = {
  name: string;
  /** What it does and when to use it, empty if it doesn't say. */
  description: string;
  /** The arguments it takes, empty if it doesn't say. */
  hint: string;
};

/** A setting as the session's agent reports it. */
export type Setting = {
  id: string;
  name: string;
  value: string;
  choices: readonly Choice[];
};

/** How a process ended. */
export type Exit = { code: number } | { signal: number };

export type Stop =
  "Parked" | "Interrupted" | { Failed: string } | { Exited: Exit };

export type SessionState =
  | "Starting"
  | "Ready"
  | "Stopping"
  | { Working: { work: number } }
  | { Interrupting: number }
  | { Stopped: Stop };

/** When a session's agent needs the user's approval to use Ox's tools. */
export type ApprovalMode = "manual" | "yolo";

/** A tool call waiting for the user's approval. */
export type Approval = {
  id: string;
  /** The ID of its `Tool` item in the turn under way, which can come later. */
  call: string;
  tool: string;
  /** The file or directory it would use, with symlinks resolved. */
  path: string;
  arguments: Record<string, unknown>;
};

/** A shell command of a session's. Times are in milliseconds since the Unix epoch. */
export type ProcessInfo = {
  id: string;
  command: string;
  description: string;
  started: number;
  state:
    | "waiting"
    | "background"
    | "stopping"
    | {
        ended: {
          at: number;
          exit: Exit;
          stopped: boolean;
        };
      };
};

/**
 * A command that a session's agent scheduled. Times are in milliseconds since
 * the Unix epoch.
 */
export type JobInfo = {
  id: number;
  description: string;
  command: string;
  directory: string;
  /** The five fields of cron. */
  schedule: string;
  /** When that next comes. The job doesn't run then if it holds. */
  next: number;
  /** When the run under way started, if there is one. */
  running: number | null;
  /** How its last run ended, if one has. */
  last: { at: number; exit: Exit } | null;
};

/** A folder the user starts sessions in. */
export type Workspace = {
  /** Its absolute path, with symlinks resolved. */
  path: string;
  /** What the user calls it, or null to go by its folder's name. */
  name: string | null;
};

/** The newest message of a session's conversation to have the words of a search. */
export type Passage = {
  session: number;
  /** The position of the message's item. */
  position: number;
  /** Whether the user wrote it. */
  user: boolean;
  /** The part of it around the words, on one line. */
  excerpt: string;
};

/** An item of a conversation that has the phrase of a find, `count` times. */
export type FoundItem = { position: number; count: number };

export type SessionInfo = {
  id: number;
  /** The session that started it, if one did. */
  parent: number | null;
  /** Permanent, and unique among its parent's children. */
  name: string;
  /** Where it started, and its agent program always runs. */
  origin: string;
  /** Where its tools work: its origin until its agent moves it. */
  directory: string;
  /** The ID of its agent. */
  harness: string;
  /** Empty before the first prompt. */
  title: string;
  settings: readonly Setting[];
  /**
   * The values the user chose since for the settings with these IDs. Its agent
   * applies them once idle, before it begins work on another message.
   */
  pending: Readonly<Record<string, string>>;
  /**
   * Why its agent didn't apply a choice, until the user's next one, the agent's
   * next start or oxd's.
   */
  refused: string | null;
  /**
   * The percentage of its context window that the conversation takes up, as of
   * the latest response of the model in `settings`. The window is the one its
   * agent works to, past which it summarizes the conversation. Null before the
   * agent tells.
   */
  context: number | null;
  archived: boolean;
  /** Whether the user stopped it and has not prompted it since. */
  paused: boolean;
  mode: ApprovalMode;
  /** Whether one of its tool calls waits for approval. */
  asking: boolean;
  /**
   * The ID of what the user has yet to see, if anything: the end of a turn, or
   * a failure that kept a message from its agent.
   */
  unread: string | null;
  /** In the order they started. */
  processes: readonly ProcessInfo[];
  /** In the order they were created. */
  jobs: readonly JobInfo[];
  state: SessionState;
};

/** One limit of a subscription. */
export type UsageLimit = {
  /** How long it counts use before it resets. */
  seconds: number;
  /** The percentage of it used. */
  used: number;
  /** When it resets, in milliseconds since the Unix epoch. */
  resets: number;
};

/** How much of a subscription is used, as its provider last told an agent. */
export type Usage = {
  /** The ID of the agent that runs on the subscription. */
  harness: string;
  /** What the IDs of the models it pays for begin with. */
  models: string;
  /** The shortest first. */
  limits: readonly UsageLimit[];
};

/** A directory that a repository's files are checked out in. */
export type Checkout = {
  /** The directory, with symlinks resolved. */
  path: string;
  /** Its branch or, if it is on none, the short ID of its commit. */
  head: string;
  /** Whether it has uncommitted changes, untracked files among them. */
  changed: boolean;
  /**
   * How many of its commits are not in the base branch, or 0 if merging them
   * would change nothing.
   */
  unmerged: number;
};

export type Repository = {
  /** Its Git directory, which its checkouts share. */
  id: string;
  /** The branch that work merges into, if it has one. */
  base: string | null;
  /** The main one first, unless it is bare. None once it is gone. */
  checkouts: readonly Checkout[];
};

/** A checkout's files with its last commit, or that with where it left the base. */
export type Comparison = "uncommitted" | "branch";

/** A file that differs. Its paths start at the top of its checkout. */
export type ChangedFile = {
  path: string;
  /** The path it had before, if it moved. */
  from: string | null;
  change: "added" | "deleted" | "modified";
  /** How many lines differ, or null if it is binary. */
  lines: { added: number; removed: number } | null;
};

/** Lines in a row, some of which differ. */
export type Hunk = {
  /** The number of its first line in the file as it was, from 1. */
  old: number;
  /** The number of its first line in the file as it is, from 1. */
  new: number;
  /**
   * Each line after a space if both have it, `-` if only the file as it was
   * does, or `+` if only the file as it is does.
   */
  lines: readonly string[];
};

/** How a file differs. */
export type Diff = {
  hunks: readonly Hunk[];
  /** Whether it is too long and its end is left out. */
  cut: boolean;
};

/** A file or folder in a folder. */
export type FolderEntry = {
  name: string;
  /** Whether it is a folder, or a symlink to one. */
  folder: boolean;
};

/** An image of a message or a tool call, whose contents `read_image` gets. */
export type Image = { id: string };

export type Message = {
  /**
   * The user, Ox itself, a parent or child by its name, or Ox telling of the
   * end of a shell command or of a scheduled job.
   */
  from:
    | "User"
    | "Ox"
    | { Session: string }
    | {
        Command: {
          work: number;
          description: string;
          exit: Exit;
          /** Whether it was asked to stop. */
          stopped: boolean;
        };
      }
    /** What a run of the job printed, or without an `exit`, why Ox deleted it. */
    | { Job: { job: number; description: string; exit: Exit | null } };
  text: string;
  images: readonly Image[];
};

/** A message the agent has yet to take. */
export type Prompt = {
  /** Names it to `edit_prompt` and `remove_prompt`, if it is queued. */
  id: number;
  message: Message;
  /**
   * Whether it waits to begin a turn of its own. The agent takes any other as
   * soon as it can, which steers a turn under way.
   */
  queued: boolean;
};

/** A line that a search found. */
export type Match = { path: string; line: number; text: string };

/** A page that a web search found. */
export type Page = { url: string; title: string; excerpt: string };

/** What a tool call did. */
export type Output =
  | {
      type: "read";
      /** The number of the first line, from 1. */
      first: number;
      lines: readonly string[];
      /** Whether the only line is too long and its end is left out. */
      cut: boolean;
      /** The number of the next line, if there are more. */
      next: number | null;
    }
  | { type: "written"; path: string; created: boolean }
  | {
      type: "edited";
      path: string;
      /** The number of the first line `before` and `after` show, from 1. */
      line: number;
      /** The whole lines around the text replaced, as they were and are now. */
      before: string;
      after: string;
    }
  | {
      type: "files";
      paths: readonly string[];
      more: boolean;
      /** Why part was not searched, if any was not. */
      skipped: string | null;
    }
  | {
      type: "matches";
      matches: readonly Match[];
      more: boolean;
      skipped: string | null;
    }
  /** The agent saw an image, a copy of its file as it was then. */
  | { type: "viewed"; image: Image }
  /** The user was shown an image, a copy of its file as it was then. */
  | { type: "shown"; image: Image; caption: string }
  | { type: "pages"; pages: readonly Page[] }
  | {
      type: "fetched";
      /** After any redirects. */
      url: string;
      /** In Markdown if the page was HTML. */
      text: string;
      /** Where the next part starts, if there is more. */
      next: number | null;
    }
  /** A shell command as its call returned, and what it had printed. */
  | { type: "ran"; process: ProcessInfo; printed: string }
  | { type: "checked"; process: ProcessInfo; printed: string }
  | { type: "commands"; processes: readonly ProcessInfo[] }
  | { type: "sent"; description: string }
  | { type: "stopping"; description: string }
  | { type: "scheduled"; job: JobInfo }
  | { type: "jobs"; jobs: readonly JobInfo[] }
  | { type: "unscheduled"; description: string }
  | { type: "moved"; directory: string }
  | { type: "started"; session: number };

export type Item =
  | { Message: Message }
  | { Text: { text: string; thinking: boolean; complete: boolean } }
  | {
      Tool: {
        /** The agent's ID for the call, unique within the turn. */
        id: string;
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
  | { type: "list_models"; harness: string }
  /** Asks which skills the user can run in a directory. */
  | { type: "list_skills"; directory: string }
  /** Asks which models the user chose. */
  | { type: "read_chosen_models"; purpose: Purpose }
  /** Replaces them. */
  | {
      type: "choose_models";
      purpose: Purpose;
      models: readonly HarnessModel[];
    }
  | { type: "read_pairing" }
  | { type: "unpair_devices" }
  /**
   * Finds what the user, the agents and their children said in the sessions no
   * other started. Each word of `text` is in the same message, in any order
   * and case.
   */
  | { type: "search"; text: string }
  /**
   * Finds the phrase `text`, in any case, in what the user, the agent and its
   * children said in a session, as the reader sees it.
   */
  | { type: "find"; session: number; text: string }
  /** Asks whether the user saved a key for Brave Search. */
  | { type: "read_search_key" }
  /** Replaces it, once a search with it works. */
  | { type: "save_search_key"; key: string }
  | { type: "remove_search_key" }
  | { type: "mcp_servers"; request: "read" }
  /** Adds a server, or replaces one, once it starts and lists its tools. */
  | {
      type: "mcp_servers";
      request: "save";
      replaces: string | null;
      server: McpServerDraft;
    }
  | { type: "mcp_servers"; request: "switch"; name: string; on: boolean }
  | { type: "mcp_servers"; request: "remove"; name: string }
  | { type: "watch_sessions" }
  /** Adds the directory at an absolute path, unless it is a workspace already. */
  | { type: "workspace"; request: "add"; path: string }
  | { type: "workspace"; request: "rename"; path: string; name: string | null }
  /** Refused while a session of the user's, archived or not, started there. */
  | { type: "workspace"; request: "remove"; path: string }
  /**
   * Sends at most `newest` of a conversation's items and then every change, or
   * at most `count` of those before position `before` as they are.
   */
  | {
      type: "open_conversation";
      session: number;
      span: { newest: number } | { earlier: { before: number; count: number } };
    }
  | {
      type: "start_session";
      directory: string;
      harness: string;
      /** Values by setting ID, over the agent's own. */
      settings: Record<string, string>;
      mode: ApprovalMode;
      text: string;
      /** Files in base64. */
      images: readonly string[];
    }
  | {
      type: "send";
      session: number;
      text: string;
      images: readonly string[];
      queued: boolean;
    }
  | {
      type: "edit_prompt";
      session: number;
      prompt: number;
      text: string;
      images: readonly string[];
    }
  | { type: "remove_prompt"; session: number; prompt: number }
  | { type: "read_image"; image: string }
  | { type: "configure"; session: number; setting: string; value: string }
  | {
      type: "answer_approval";
      session: number;
      approval: string;
      decision: "allow" | { deny: { reason: string } };
    }
  | { type: "set_approval_mode"; session: number; mode: ApprovalMode }
  /** Refused for a child, and for a title of over 80 characters. */
  | { type: "set_title"; session: number; title: string }
  | { type: "mark_read"; session: number; unread: string }
  | { type: "stop_process"; session: number; process: string }
  | { type: "delete_job"; session: number; job: number }
  | { type: "interrupt"; session: number; work: number }
  | { type: "archive_session"; session: number; archived: boolean }
  /** Its children go too. Refused when archiving is. */
  | { type: "delete_session"; session: number }
  /** Sends what is known of repositories, and then every change. */
  | { type: "git"; request: "watch" }
  /** Has oxd look again at the repositories that directories are in. */
  | { type: "git"; request: "refresh"; directories: readonly string[] }
  | {
      type: "git";
      request: "list_changes";
      directory: string;
      comparison: Comparison;
    }
  | {
      type: "git";
      request: "read_diff";
      directory: string;
      comparison: Comparison;
      path: string;
      from: string | null;
    }
  /** Lists what is in the folder at an absolute path. */
  | { type: "files"; request: "list"; path: string }
  /** Reads the file at an absolute path, which is text or an image. */
  | { type: "files"; request: "read"; path: string }
  /**
   * Finds the files that `paths` name to the agent of a session in
   * `directory`. One that leads nowhere can be the end of a longer one.
   */
  | {
      type: "files";
      request: "find";
      directory: string;
      paths: readonly string[];
    };

/** Every response carries the ID of the request it answers. */
export type Response = { id: number } & (
  | { type: "harnesses"; harnesses: HarnessInfo[] }
  | { type: "models"; models: Model[] }
  | { type: "skills"; skills: Skill[] }
  | { type: "harness_models"; models: HarnessModel[] }
  /** The code for a device to read; null if oxd has no port for devices. */
  | { type: "pairing"; code: string | null }
  /** At most one per session, the newest session's first. */
  | { type: "passages"; passages: readonly Passage[] }
  /** Newest first. */
  | { type: "found"; items: readonly FoundItem[] }
  /** Whether the user has a key for Brave Search. */
  | { type: "search_key"; saved: boolean }
  /** The user's MCP servers, by name. */
  | { type: "mcp_servers"; servers: readonly McpServer[] }
  | { type: "session"; session: SessionInfo }
  | { type: "sessions_deleted"; sessions: readonly number[] }
  /** Every workspace, in no order. */
  | { type: "workspaces"; workspaces: Workspace[] }
  /** The one added, or already there. */
  | { type: "workspace"; path: string }
  /** Replaces what was said of the same `harness` and `models`. */
  | { type: "usage"; usage: Usage }
  | { type: "snapshot_end" }
  /** `work` is the turn it belongs to, the session's first being 1. */
  | {
      type: "item";
      position: number;
      work: number;
      prompt?: number;
      item: Item;
    }
  | { type: "append"; position: number; text: string; complete: boolean }
  | { type: "waiting"; prompts: Prompt[] }
  /** An image's file in base64. */
  | { type: "image"; data: string }
  /** What is in a folder, in no order. */
  | { type: "folder"; entries: FolderEntry[] }
  /** The absolute path of the file that each path names, if it names just one. */
  | { type: "found_files"; files: (string | null)[] }
  | { type: "text"; text: string }
  | { type: "approvals"; approvals: Approval[] }
  /**
   * What the call with the ID `call` did in `work`, the session's first being
   * 1. It can come before the call's item.
   */
  | { type: "called"; work: number; call: string; output: Output }
  /** `scan` grows each time oxd looks at one. */
  | { type: "repository"; repository: Repository; scan: number }
  | { type: "changes"; files: ChangedFile[] }
  | { type: "diff"; diff: Diff }
  | { type: "session_started"; session: number }
  | { type: "accepted" }
  | { type: "error"; message: string }
);
