use std::collections::BTreeMap;

use ox_harness::{ChildExit, Image, Item, Message, Model, Setting, Usage};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    Attachments, ChangedFile, ChildName, CronCall, Diff, GitRequest, JobInfo, McpCall, McpServer,
    McpServerInfo, McpServersRequest, Repository, SessionTitle,
};

/// A folder that the user starts sessions in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Workspace {
    /// Its absolute path, with symlinks resolved.
    pub path: String,
    /// What the user calls it, if not by its folder's name.
    pub name: Option<String>,
}

/// A change of the workspaces.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "request", rename_all = "snake_case")]
pub enum WorkspaceRequest {
    /// Add a directory, if it isn't one, in answer to which `ResponseBody::Workspace` names it.
    Add {
        /// Its absolute path.
        path: String,
    },
    /// Change what the user calls one.
    Rename {
        /// Its path.
        path: String,
        /// The name, or none to go by its folder's.
        name: Option<String>,
    },
    /// Take one out. Refused while a session of the user's, archived or not, started there.
    Remove {
        /// Its path.
        path: String,
    },
}

/// A skill the user can run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillInfo {
    /// What its command has after the `/`.
    pub name: String,
    /// What it does and when to use it, empty if it doesn't say.
    pub description: String,
    /// The arguments it takes, empty if it doesn't say.
    pub hint: String,
}

/// An agent program `oxd` can run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessInfo {
    /// ID to start a session with.
    pub id: String,
    /// Name to show.
    pub name: String,
}

/// What the user chooses models for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    /// To pick from for a session of their own. Clients offer every model while none is chosen,
    /// and `oxd` refuses no other.
    Sessions,
    /// To allow every child session, from the next one started on, besides its parent's own.
    Children,
}

/// A model of one of the agent programs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessModel {
    /// ID of the agent program that offers it.
    pub harness: String,
    /// The model, with only the efforts it can be used at.
    #[serde(flatten)]
    pub model: Model,
}

/// When a session's agent needs the user's approval to use Ox's tools.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalMode {
    /// To write or edit a file, to run, write to or stop a shell command, to schedule a job, and
    /// to read, search, move or start a child outside the session's current directory.
    Manual,
    /// Never.
    Yolo,
}

/// A call of one of Ox's file and search tools. A relative path starts at the session's
/// directory, which is also where a search without one starts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "name",
    content = "arguments",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum ToolCall {
    /// Read numbered lines of a text file, or an image file whole.
    Read {
        /// The file.
        path: String,
        /// The first line to read, counted from 1, if not the first.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offset: Option<usize>,
        /// The most lines to read, if not as many as fit.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<usize>,
    },
    /// Create a file, with any missing parent directories, or replace all of one.
    Write {
        /// The file.
        path: String,
        /// Its new contents.
        content: String,
    },
    /// Replace text that occurs once in a file.
    Edit {
        /// The file.
        path: String,
        /// The text to replace.
        old_string: String,
        /// The text to put there.
        new_string: String,
    },
    /// List files whose paths match a glob.
    Glob {
        /// The glob, as ripgrep takes it.
        pattern: String,
        /// The directory to search.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
    },
    /// List lines that match a regular expression.
    Grep {
        /// The regular expression, as ripgrep takes it.
        pattern: String,
        /// The file or directory to search.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        /// The glob that the files' paths match, if not all are searched.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        glob: Option<String>,
    },
    /// Show the user an image file.
    ShowImage {
        /// The file.
        path: String,
        /// What it shows, for the user.
        caption: String,
    },
}

/// A call of one of Ox's web tools.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "name",
    content = "arguments",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum WebCall {
    /// Search the web.
    WebSearch {
        /// What to find.
        query: String,
        /// The only domains to search, or none for all.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        domains: Vec<String>,
    },
    /// Read a page.
    WebFetch {
        /// Its URL.
        url: String,
        /// Where in its text to start, in bytes, if not at the beginning.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offset: Option<usize>,
    },
}

/// A change of title by the session's agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenameCall {
    /// The new title.
    pub title: SessionTitle,
    /// Whether the user asked the agent for it, which makes it theirs.
    #[serde(default)]
    pub asked: bool,
}

/// A shell command to run in the session's directory.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShellCall {
    /// What Bash runs.
    pub command: String,
    /// Short label for it.
    pub description: String,
    /// Whether to return without waiting for it to end.
    #[serde(default)]
    pub background: bool,
    /// Whether it reads what `Write` sends, rather than nothing.
    #[serde(default)]
    pub stdin: bool,
}

/// What to do with a session's shell commands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProcessCall {
    /// List them.
    List,
    /// Read the state and output of one.
    Read {
        /// Its ID.
        process_id: String,
    },
    /// Write to the standard input of one.
    Write {
        /// Its ID.
        process_id: String,
        /// The text, to which nothing is added.
        #[serde(default)]
        text: String,
        /// Whether to close its input after the text.
        #[serde(default)]
        close_stdin: bool,
    },
    /// Stop one and what it started.
    Stop {
        /// Its ID.
        process_id: String,
    },
}

/// A shell command of a session's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProcessInfo {
    /// Its ID, never used for another.
    pub id: String,
    /// What Bash runs.
    pub command: String,
    /// The agent's label for it.
    pub description: String,
    /// When it started, in milliseconds since the Unix epoch.
    pub started: u64,
    /// How it is going.
    pub state: ProcessState,
}

/// How a shell command is going.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessState {
    /// Running while its call waits for it.
    Waiting,
    /// Running on its own. A message tells the agent of its end.
    Background,
    /// Asked to stop.
    Stopping,
    /// Over.
    Ended {
        /// When, in milliseconds since the Unix epoch.
        at: u64,
        /// How.
        exit: ChildExit,
        /// Whether it was asked to stop.
        stopped: bool,
    },
}

/// What a tool call did.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Output {
    /// Lines of a file.
    Read {
        /// The number of the first, counted from 1.
        first: usize,
        /// Each without its newline. None if the file is empty.
        lines: Vec<String>,
        /// Whether the only line is too long and its end is left out.
        cut: bool,
        /// The number of the next line, if there are more.
        next: Option<usize>,
    },
    /// A file was written.
    Written {
        /// The file, with symlinks resolved.
        path: String,
        /// Whether there was none before.
        created: bool,
    },
    /// Text in a file was replaced.
    Edited {
        /// The file, with symlinks resolved.
        path: String,
        /// The number of the first line that `before` and `after` show, counted from 1.
        line: usize,
        /// The whole lines around the text replaced, as they were.
        before: String,
        /// Those lines as they are now.
        after: String,
    },
    /// The files a search found.
    Files {
        /// Their paths, in order.
        paths: Vec<String>,
        /// Whether there are more.
        more: bool,
        /// Why part was not searched, if any was not.
        skipped: Option<String>,
    },
    /// The lines a search found.
    Matches {
        /// Each line, in order.
        matches: Vec<Match>,
        /// Whether there are more.
        more: bool,
        /// Why part was not searched, if any was not.
        skipped: Option<String>,
    },
    /// An image file was read, which the agent sees.
    Viewed {
        /// The file, with symlinks resolved.
        path: String,
        /// A copy of the file as it was then.
        image: Image,
    },
    /// The user was shown an image.
    Shown {
        /// A copy of the file as it was then.
        image: Image,
        /// What it shows.
        caption: String,
    },
    /// The pages a web search found.
    Pages {
        /// Each page, the best first.
        pages: Vec<Page>,
    },
    /// Text of a web page.
    Fetched {
        /// Its URL, after any redirects.
        url: String,
        /// The part asked for, in Markdown if the page was HTML.
        text: String,
        /// Where the next part starts, if there is more.
        next: Option<usize>,
    },
    /// A shell command ran, and may run on.
    Ran {
        /// The command as the call returned.
        process: ProcessInfo,
        /// What it had printed. The middle of a long output is left out.
        printed: String,
    },
    /// A shell command was looked at.
    Checked {
        /// The command as it was then.
        process: ProcessInfo,
        /// What it had printed. The middle of a long output is left out.
        printed: String,
    },
    /// The session's shell commands.
    Commands {
        /// Each as it was then.
        processes: Vec<ProcessInfo>,
    },
    /// A shell command got input.
    Sent {
        /// The command's label.
        description: String,
    },
    /// A shell command was asked to stop.
    Stopping {
        /// The command's label.
        description: String,
    },
    /// A job was scheduled.
    Scheduled {
        /// The job.
        job: JobInfo,
    },
    /// The session's scheduled jobs.
    Jobs {
        /// Each as it was then.
        jobs: Vec<JobInfo>,
    },
    /// A scheduled job was deleted.
    Unscheduled {
        /// The job's label.
        description: String,
    },
    /// The session works in another directory.
    Moved {
        /// The directory, with symlinks resolved.
        directory: String,
    },
    /// A child session started.
    Started {
        /// Its ID.
        session: i64,
    },
}

/// A line that a search found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Match {
    /// Its file.
    pub path: String,
    /// Its number, counted from 1.
    pub line: u64,
    /// What it says, ending in an ellipsis if it is cut.
    pub text: String,
}

/// A page that a web search found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Page {
    /// Its URL.
    pub url: String,
    /// Its title, or empty.
    pub title: String,
    /// What it says about the query.
    pub excerpt: String,
}

/// The tool call that a request of an agent's carries out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Caller {
    /// The secret of the agent process that asks.
    pub token: String,
    /// The ID of the call's `Item::Tool`.
    pub call: String,
}

/// A tool call waiting for the user's approval.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Approval {
    /// ID to answer it by, never used for another.
    pub id: String,
    /// The ID of the call's `Item::Tool` in the turn under way, which can come later than this.
    pub call: String,
    /// The tool's name.
    pub tool: String,
    /// The file or directory it would use, with symlinks resolved, or empty if it uses none.
    pub path: String,
    /// The call's arguments, with the command and its description if they only name a process.
    pub arguments: Value,
}

/// The user's answer to an [`Approval`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    /// Run the call.
    Allow,
    /// Refuse it.
    Deny {
        /// What to tell the agent, empty for no reason.
        reason: String,
    },
}

/// A message a session accepted and its agent has not taken.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prompt {
    /// ID to edit or remove it by, if it is queued.
    pub id: i64,
    /// What it says.
    pub message: Message,
    /// Whether it waits to begin a turn of its own, after any other messages. The agent takes
    /// one that doesn't as soon as it can, which steers a turn under way.
    pub queued: bool,
}

/// One session in the list, including the state that controls its actions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionInfo {
    /// Ox's permanent session ID.
    pub id: i64,
    /// The session that started it, if one did.
    pub parent: Option<i64>,
    /// Permanent name, unique among the sessions with its parent. Messages carry it.
    pub name: String,
    /// Canonical directory it started in, where its agent program always runs.
    pub origin: String,
    /// Canonical directory its tools work in: its origin until its agent moves it.
    pub directory: String,
    /// ID of its agent program.
    pub harness: String,
    /// The title that the user, its agent or Ox gave it, or else the start of the user's first
    /// prompt. Empty before any.
    pub title: String,
    /// Settings as the agent last reported them, in its order. Empty before it first starts.
    pub settings: Vec<Setting>,
    /// The values the user chose since for the settings with these IDs, which the agent has yet
    /// to apply. It does once idle, before it begins work on another message.
    pub pending: BTreeMap<String, String>,
    /// Why the agent didn't apply a choice, until the user's next one, the agent's next start or
    /// `oxd`'s.
    pub refused: Option<String>,
    /// The percentage of its context window that the conversation takes up, as of the latest
    /// response of the model in `settings`. The window is the one its agent works to, past which
    /// it summarizes the conversation. None before the agent tells.
    pub context: Option<u32>,
    /// Hidden from the sidebar; readable, and refuses Send.
    pub archived: bool,
    /// The user stopped its work and has not prompted it since: it refuses other
    /// sessions' messages, and those waiting stay until the user does.
    pub paused: bool,
    /// When its agent's tool calls need approval.
    pub mode: ApprovalMode,
    /// Whether one of its tool calls waits for approval.
    pub asking: bool,
    /// What the user has yet to see, if anything: the end of the latest turn that concerned
    /// them, or a failure that kept a message from its agent. An ID for `MarkRead`, never used
    /// for another.
    pub unread: Option<String>,
    /// Its shell commands, in the order they started. They run on without an agent, and only
    /// the latest are kept.
    pub processes: Vec<ProcessInfo>,
    /// Its scheduled jobs, in the order they were created. They stay until they are deleted.
    pub jobs: Vec<JobInfo>,
    /// Current state and available actions.
    pub state: SessionState,
}

/// What its agent is doing, if it has one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionState {
    /// Waiting for the agent.
    Starting,
    /// Waiting for a prompt.
    Ready,
    /// The agent is working.
    Working {
        /// Work ID to target with Interrupt.
        work: usize,
    },
    /// Waiting for this work to settle.
    Interrupting(usize),
    /// Draining the agent's output.
    Stopping,
    /// No agent; Send starts one unless the session is archived.
    Stopped(Stop),
}

/// Why a session has no agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Stop {
    /// Created, archived, or idle for the park period.
    Parked,
    /// The daemon stopped while the agent ran.
    Interrupted,
    /// Startup or communication failed.
    Failed(String),
    /// The agent exited on its own.
    Exited(ChildExit),
}

/// One request from a client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request {
    /// Client-chosen identifier echoed in each response.
    pub id: u64,
    /// Operation to perform.
    #[serde(flatten)]
    pub body: RequestBody,
}

/// A request of a user who browses files. None changes one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "request", rename_all = "snake_case")]
pub enum FilesRequest {
    /// List what is in a folder.
    List {
        /// The folder's absolute path.
        path: String,
    },
    /// Read a file: `Text`, or `Image` if it is one an agent can read.
    Read {
        /// The file's absolute path.
        path: String,
    },
    /// Find the files that an agent names.
    Find {
        /// The absolute path of the directory its session works in.
        directory: String,
        /// Paths as the agent wrote them. One that leads nowhere can be the end of a longer one.
        paths: Vec<String>,
    },
}

/// A session to start.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartRequest {
    /// Working directory for the agent.
    pub directory: String,
    /// ID of an agent program from `Harnesses`.
    pub harness: String,
    /// Values by setting ID, over the agent program's own.
    pub settings: BTreeMap<String, String>,
    /// When its agent's tool calls need approval.
    pub mode: ApprovalMode,
    /// The user's first prompt.
    pub text: String,
    /// The images attached to it.
    pub images: Attachments,
}

/// A file or folder in a folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderEntry {
    /// Its name.
    pub name: String,
    /// Whether it is a folder, or a symlink to one.
    pub folder: bool,
}

/// Which items of a conversation to send.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Span {
    /// The newest, at most this many of them if given.
    Newest(Option<usize>),
    /// The newest of those before others.
    Earlier {
        /// The position they come before.
        before: usize,
        /// The most to send.
        count: usize,
    },
}

/// The newest message of a session's conversation to have the words of a `Search`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Passage {
    /// Session ID.
    pub session: i64,
    /// The position of the message's item.
    pub position: usize,
    /// Whether the user wrote it.
    pub user: bool,
    /// The part of it around the words, on one line.
    pub excerpt: String,
}

/// An item of a conversation whose text has the phrase of a `Find`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoundItem {
    /// The item's position.
    pub position: usize,
    /// How many times it has the phrase, at least once.
    pub count: usize,
}

/// Operations accepted by `oxd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RequestBody {
    /// List the agent programs `oxd` can run.
    ListHarnesses,
    /// Ask an agent program which models it offers now. Other requests don't wait for the answer.
    ListModels {
        /// ID of an agent program from `Harnesses`.
        harness: String,
    },
    /// List the skills the user can run in a directory with a prompt of `/`, a skill's name and any
    /// arguments. `StartSession`, `Send` and `EditPrompt` refuse a prompt of that form without a
    /// skill.
    ListSkills {
        /// The directory. Its own skills take the place of the user's with the same names.
        directory: String,
    },
    /// Read which models the user chose.
    ReadChosenModels {
        /// What for.
        purpose: Purpose,
    },
    /// Replace the models the user chose.
    ChooseModels {
        /// What for.
        purpose: Purpose,
        /// Each model, once.
        models: Vec<HarnessModel>,
    },
    /// List the models a child of the session whose agent holds `token` can run on: the session's
    /// own, if its agent offers a choice, then the others the user allows.
    ListChildModels {
        /// The secret of the agent process that asks.
        token: String,
    },
    /// Read the code that pairs a device. A device's own connection is refused this and
    /// `UnpairDevices`, since one that is unpaired could otherwise learn the next code.
    ReadPairing,
    /// Disconnect every device and replace the code, so that none can return without the new one.
    UnpairDevices,
    /// Read whether the user saved a key for Brave Search, which agents search the web with. No
    /// reply has the key itself.
    ReadSearchKey,
    /// Replace that key, once a search with it works. Other requests don't wait for that.
    SaveSearchKey {
        /// The key.
        key: String,
    },
    /// Forget that key.
    RemoveSearchKey,
    /// Read or change the MCP servers whose tools agents get besides Ox's.
    McpServers(McpServersRequest),
    /// List the sessions, the workspaces and the usage of subscriptions, then report new and
    /// changed ones.
    WatchSessions,
    /// Change the workspaces.
    Workspace(WorkspaceRequest),
    /// Send items of a conversation, and what their calls did, up to a `SnapshotEnd`. The newest
    /// replace this connection's item stream, and updates follow them. Earlier ones leave it as it
    /// is, but the connection's next `OpenConversation` replaces them if they are still coming.
    OpenConversation {
        /// Session ID.
        session: i64,
        /// Which items.
        span: Span,
    },
    /// Find what the user, the agents and their children said in the sessions no other started,
    /// archived or not. Other requests don't wait for the answer.
    Search {
        /// Words, each of which the same message has, in any order and case. None finds nothing.
        text: String,
    },
    /// Find a phrase in what the user, the agent and its children said in a session, as the reader
    /// sees it, without the marks of Markdown. Other requests don't wait for the answer.
    Find {
        /// Session ID.
        session: i64,
        /// The phrase, in any case. Any space in it stands for any other, and for the end of a line.
        /// A blank one finds nothing.
        text: String,
    },
    /// Create a session in a trusted directory once its agent runs on `settings`, and give the
    /// agent its first prompt. If the agent doesn't start or apply them all, there is no session.
    /// Other requests don't wait for the answer, and the session doesn't need the connection.
    StartSession(StartRequest),
    /// Save a prompt for a session's agent, starting one if none runs. A ready agent begins
    /// work on it, a working one is steered unless the prompt is queued, and any other takes it
    /// once it can.
    Send {
        /// Session ID.
        session: i64,
        /// User's prompt.
        text: String,
        /// The images attached to it.
        images: Attachments,
        /// Whether it waits to begin a turn of its own. Queued prompts do in the order sent.
        queued: bool,
    },
    /// Replace a queued prompt, which keeps its place. Refused once the agent took it.
    EditPrompt {
        /// Session ID.
        session: i64,
        /// The prompt's ID.
        prompt: i64,
        /// What it says now.
        text: String,
        /// All the images attached to it now.
        images: Attachments,
    },
    /// Drop a queued prompt. Refused once the agent took it.
    RemovePrompt {
        /// Session ID.
        session: i64,
        /// The prompt's ID.
        prompt: i64,
    },
    /// Read the contents of an image of a message or a tool call.
    ReadImage {
        /// The image's ID.
        image: String,
    },
    /// Start a child of the session whose agent is `caller` and send it its first message.
    /// The child reports to its parent, whose approval mode it starts in. In `Manual` the user
    /// must first approve a directory outside the parent's.
    StartChild {
        /// The agent that asks, and its call.
        caller: Caller,
        /// The child's permanent name.
        name: ChildName,
        /// The child's first message.
        message: String,
        /// Working directory, if not the parent's. A relative one starts there.
        directory: Option<String>,
        /// ID of an agent program from `Harnesses`, if not the parent's.
        harness: Option<String>,
        /// Values by setting ID, over the parent's on the same agent program. Refused unless
        /// they leave the child on its parent's own model and effort or on ones the user allows.
        /// The child stops without taking its message if its agent doesn't apply them all.
        settings: BTreeMap<String, String>,
    },
    /// Send a message from the session whose agent holds `token`, as `Send` does. Refused
    /// while the recipient is paused.
    SendMessage {
        /// The secret of the agent process that asks.
        token: String,
        /// Name of the session's parent or of a child of it.
        to: String,
        /// What to say.
        text: String,
    },
    /// End the turn of a child of the session whose agent holds `token`, if it is working, drop
    /// the messages from its parent that its agent has not taken, then send it `message`. Unlike
    /// `Interrupt`, this pauses nothing. Refused while the child is paused.
    InterruptChild {
        /// The secret of the agent process that asks.
        token: String,
        /// The child's name.
        name: String,
        /// What to do instead, if anything.
        message: Option<String>,
    },
    /// Archive or unarchive a child of the session whose agent holds `token`, as
    /// `ArchiveSession` does.
    ArchiveChild {
        /// The secret of the agent process that asks.
        token: String,
        /// The child's name.
        name: String,
        /// Whether the child becomes archived.
        archived: bool,
    },
    /// Call a file or search tool for the session whose agent is `caller`, once the user
    /// approves it if the session's mode requires that. Refused unless the agent is working, and
    /// if its work ends before the user answers.
    CallTool {
        /// The agent that asks, and its call.
        caller: Caller,
        /// What to do.
        call: ToolCall,
    },
    /// Search the web or read a page for the session whose agent is `caller`, as `CallTool` does.
    /// In `Manual` the user must first approve either, as both send what they ask for elsewhere.
    CallWeb {
        /// The agent that asks, and its call.
        caller: Caller,
        /// What to do.
        call: WebCall,
    },
    /// Leave for the session's agent, `caller`, to call a tool of an MCP server, which its tool
    /// server then does itself. `Accepted` once the user allows it, which in `Manual` they must.
    /// Refused as `CallTool` is.
    PermitCall {
        /// The agent that asks, and its call.
        caller: Caller,
        /// What to do.
        call: McpCall,
    },
    /// Run a shell command for the session whose agent is `caller`, as `CallTool` does. The
    /// response comes once it ends, or with its ID once it runs on. Then a message tells the
    /// agent of its end.
    RunShell {
        /// The agent that asks, and its call.
        caller: Caller,
        /// The command.
        call: ShellCall,
    },
    /// Manage the shell commands of the session whose agent is `caller`, as `CallTool` does.
    ManageProcess {
        /// The agent that asks, and its call.
        caller: Caller,
        /// What to do.
        call: ProcessCall,
    },
    /// Manage the scheduled jobs of the session whose agent is `caller`, as `CallTool` does. In
    /// `Manual` the user must first approve a new one, but none of its runs.
    Cron {
        /// The agent that asks, and its call.
        caller: Caller,
        /// What to do.
        call: CronCall,
    },
    /// Move the session whose agent is `caller` to another directory, as `CallTool` does. In
    /// `Manual` the user must first approve one outside its current directory. Calls already made
    /// keep the directory they were made in, and so do shell commands.
    SetDirectory {
        /// The agent that asks, and its call.
        caller: Caller,
        /// The existing directory to work in. A relative one starts at the current one.
        directory: String,
    },
    /// Mark the session whose agent holds `token` unread when its turn ends, as a turn the user
    /// took part in does anyway. Refused unless the agent is working, and for a turn that
    /// answers the session's parent.
    NotifyUser {
        /// The secret of the agent process that asks.
        token: String,
    },
    /// Change the title of the session whose agent holds `token`. Refused for a child, which goes
    /// by its name, and if the user chose the title, unless they asked.
    RenameSession {
        /// The secret of the agent process that asks.
        token: String,
        /// What to change it to.
        call: RenameCall,
    },
    /// Change the title of a session for the user, for good: only they can have it changed again.
    /// Refused for a child, which goes by its name.
    SetTitle {
        /// Session ID.
        session: i64,
        /// The new title, a [`SessionTitle`].
        title: String,
    },
    /// Mark what the user has seen of a session read. What came since stays unread.
    MarkRead {
        /// Session ID.
        session: i64,
        /// The session's `unread` as the user saw it.
        unread: String,
    },
    /// Stop a shell command for the user.
    StopProcess {
        /// Session ID.
        session: i64,
        /// The command's ID.
        process: String,
    },
    /// Delete a scheduled job for the user, and stop any run of it. The agent isn't told.
    DeleteJob {
        /// Session ID.
        session: i64,
        /// The job's ID.
        job: i64,
    },
    /// Allow or deny a tool call waiting for approval.
    AnswerApproval {
        /// Session ID.
        session: i64,
        /// The approval's ID.
        approval: String,
        /// The answer.
        decision: Decision,
    },
    /// Change when a session's tool calls need approval, from the next call on.
    SetApprovalMode {
        /// Session ID.
        session: i64,
        /// The new mode.
        mode: ApprovalMode,
    },
    /// Choose a value for a setting, in place of any choice still pending. The agent applies it
    /// once it is idle, before it begins work on another message; a stopped session's, once it next
    /// starts.
    Configure {
        /// Session ID.
        session: i64,
        /// ID of one of the session's settings.
        setting: String,
        /// One of the setting's choices, or while a model is pending, of its choices on that.
        value: String,
    },
    /// Interrupt the specified work, stop the shell commands it started, drop the user's prompts
    /// waiting and pause the session.
    Interrupt {
        /// Session ID.
        session: i64,
        /// Work ID, so a late interrupt cannot stop the next answer.
        work: usize,
    },
    /// Archive or unarchive a session and its children, stopping the agents and shell
    /// commands of those archived.
    /// Archiving is refused while one of them works or has a message to take, and unarchiving
    /// while the session's parent is archived.
    ArchiveSession {
        /// Session ID.
        session: i64,
        /// Whether the session becomes archived.
        archived: bool,
    },
    /// Delete a session and its children for good, with the conversations their agents saved.
    /// Refused when archiving is. The files they worked on stay.
    DeleteSession {
        /// Session ID.
        session: i64,
    },
    /// Ask about Git repositories.
    Git(GitRequest),
    /// Browse folders and files.
    Files(FilesRequest),
}

/// One response from `oxd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response {
    /// Identifier of the request this response answers.
    pub id: u64,
    /// Result of the operation.
    #[serde(flatten)]
    pub body: ResponseBody,
}

/// Results sent by `oxd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ResponseBody {
    /// The agent programs `oxd` can run, the first one the default.
    Harnesses {
        /// One entry per program.
        harnesses: Vec<HarnessInfo>,
    },
    /// The models an agent program offers, in its order. None if it offers no choice.
    Models {
        /// One entry per model.
        models: Vec<Model>,
    },
    /// The skills the user can run, by name.
    Skills {
        /// One entry per skill.
        skills: Vec<SkillInfo>,
    },
    /// The models the user chose, or those a child session can run on.
    HarnessModels {
        /// One entry per model.
        models: Vec<HarnessModel>,
    },
    /// How to pair a device, in answer to `ReadPairing` or `UnpairDevices`.
    Pairing {
        /// The code for the device to read, if `oxd` has a port for devices.
        code: Option<String>,
    },
    /// Whether the user has a key for Brave Search, in answer to `ReadSearchKey`, `SaveSearchKey`
    /// or `RemoveSearchKey`.
    SearchKey {
        /// Whether one is saved.
        saved: bool,
    },
    /// The user's MCP servers, by name.
    McpServers {
        /// One entry per server.
        servers: Vec<McpServerInfo>,
    },
    /// How to run the MCP servers that are on, in answer to `McpServersRequest::Launch`.
    LaunchMcpServers {
        /// One entry per server.
        servers: Vec<McpServer>,
    },
    /// A new or changed summary.
    Session {
        /// Current session details.
        session: SessionInfo,
    },
    /// These sessions were deleted. No other gets their IDs.
    SessionsDeleted {
        /// Session IDs.
        sessions: Vec<i64>,
    },
    /// Every workspace, in no order. Each session of the user's started in one.
    Workspaces {
        /// One entry per workspace.
        workspaces: Vec<Workspace>,
    },
    /// The workspace that `WorkspaceRequest::Add` added or found.
    Workspace {
        /// Its path, with symlinks resolved.
        path: String,
    },
    /// How much of a subscription is used, in place of what was said of the same `harness` and
    /// `models`. Nothing is until an agent tells `oxd`, which forgets it when it exits.
    Usage {
        /// The latest reading.
        usage: Usage,
    },
    /// End of the initial list or conversation; updates follow under the same ID.
    SnapshotEnd,
    /// Insert or replace one item.
    Item {
        /// Stable item ID.
        position: usize,
        /// The work it belongs to, as `Called` numbers it.
        work: usize,
        /// The prompt this live message takes out of the waiting list, absent on replay.
        #[serde(skip_serializing_if = "Option::is_none")]
        prompt: Option<i64>,
        /// Full current contents.
        item: Item,
    },
    /// Extend an existing answer or thought.
    Append {
        /// Stable item ID.
        position: usize,
        /// Additional text, possibly empty on completion.
        text: String,
        /// Whether the agent finished this block.
        complete: bool,
    },
    /// Replace the messages the agent has yet to take, oldest first. The snapshot includes them
    /// only when there are some.
    Waiting {
        /// Each message.
        prompts: Vec<Prompt>,
    },
    /// The contents of an image.
    Image {
        /// The file in base64.
        data: String,
    },
    /// What is in a folder, in no order, without what no one browses to, such as `.git`.
    Folder {
        /// Each file and folder.
        entries: Vec<FolderEntry>,
    },
    /// What `Find` found.
    FoundFiles {
        /// The absolute path of the file that each path names, or none unless it names just one.
        files: Vec<Option<String>>,
    },
    /// The contents of a file that is text.
    Text {
        /// All of it.
        text: String,
    },
    /// Replace the tool calls waiting for the user's approval, oldest first. The snapshot
    /// includes them only when there are some.
    Approvals {
        /// Each call.
        approvals: Vec<Approval>,
    },
    /// What the tool call that was asked for did.
    ToolResult {
        /// What it did.
        output: Output,
    },
    /// What a tool call of the open conversation did. It can come before the call's item. A call
    /// that failed has none, unless it ran a command.
    Called {
        /// The work the call belongs to: the session's first is 1, and each ends in an
        /// `Item::Outcome`.
        work: usize,
        /// The ID of the call's `Item::Tool` in that work.
        call: String,
        /// What it did.
        output: Output,
    },
    /// The state of a repository, in place of what was said of it before.
    Repository {
        /// The repository.
        repository: Repository,
        /// Grows each time `oxd` looks: files that had changes may have others since.
        scan: u64,
    },
    /// The files that differ in a checkout, by path.
    Changes {
        /// Each file.
        files: Vec<ChangedFile>,
    },
    /// How a file differs.
    Diff {
        /// The differences.
        diff: Diff,
    },
    /// What a `Search` found.
    Passages {
        /// At most one per session, the newest session's first.
        passages: Vec<Passage>,
    },
    /// What a `Find` found.
    Found {
        /// The items with the phrase, newest first.
        items: Vec<FoundItem>,
    },
    /// A new session was created.
    SessionStarted {
        /// Session ID.
        session: i64,
    },
    /// A session accepted Send, `EditPrompt`, `RemovePrompt`, `SendMessage`, Interrupt,
    /// `InterruptChild`, `ArchiveSession`, `ArchiveChild`, `DeleteSession`, `AnswerApproval`,
    /// `SetApprovalMode`, `StopProcess`, `DeleteJob`, `NotifyUser`, `RenameSession`, `SetTitle`,
    /// `MarkRead` or Configure, or `oxd` saved `ChooseModels`, `WorkspaceRequest::Rename` or
    /// `WorkspaceRequest::Remove`, or carried out `GitRequest::Refresh`.
    Accepted,
    /// Request failed, connection remains open.
    Error {
        /// Reason for failure.
        message: String,
    },
}

#[cfg(test)]
mod tests {
    use std::fmt::Debug;

    use ox_harness::{Author, Choice, ImageType, UsageLimit};
    use serde::de::DeserializeOwned;

    use super::*;
    use crate::{Change, Checkout, Comparison, Hunk, LineCounts, McpServerDraft, ServerName};
    use crate::{JobRun, Schedule};

    fn wire<T: Serialize + DeserializeOwned + PartialEq + Debug>(value: &T, json: &str) {
        assert_eq!(serde_json::to_string(value).unwrap(), json);
        assert_eq!(serde_json::from_str::<T>(json).unwrap(), *value);
    }

    fn caller() -> Caller {
        Caller {
            token: "<token>".into(),
            call: "<call>".into(),
        }
    }

    #[test]
    fn messages_have_their_wire_form() {
        wire(
            &Response {
                id: 4,
                body: ResponseBody::Error {
                    message: "<text>".into(),
                },
            },
            r#"{"id":4,"type":"error","message":"<text>"}"#,
        );
    }

    #[test]
    fn the_models_chosen_have_their_wire_form() {
        let model = HarnessModel {
            harness: "ox".into(),
            model: Model {
                id: "<id>".into(),
                name: "<name>".into(),
                efforts: vec![Choice::effort("low")],
            },
        };
        let models = vec![model];
        let list = r#"[{"harness":"ox","id":"<id>","name":"<name>","efforts":[{"value":"low","name":"Low"}]}]"#;
        wire(
            &RequestBody::ReadChosenModels {
                purpose: Purpose::Sessions,
            },
            r#"{"type":"read_chosen_models","purpose":"sessions"}"#,
        );
        wire(
            &RequestBody::ChooseModels {
                purpose: Purpose::Children,
                models: models.clone(),
            },
            &format!(r#"{{"type":"choose_models","purpose":"children","models":{list}}}"#),
        );
        wire(
            &ResponseBody::HarnessModels { models },
            &format!(r#"{{"type":"harness_models","models":{list}}}"#),
        );
    }

    #[test]
    fn workspaces_have_their_wire_form() {
        let path = || "/tmp".into();
        wire(
            &RequestBody::Workspace(WorkspaceRequest::Add { path: path() }),
            r#"{"type":"workspace","request":"add","path":"/tmp"}"#,
        );
        wire(
            &ResponseBody::Workspace { path: path() },
            r#"{"type":"workspace","path":"/tmp"}"#,
        );
        wire(
            &RequestBody::Workspace(WorkspaceRequest::Rename {
                path: path(),
                name: None,
            }),
            r#"{"type":"workspace","request":"rename","path":"/tmp","name":null}"#,
        );
        wire(
            &RequestBody::Workspace(WorkspaceRequest::Remove { path: path() }),
            r#"{"type":"workspace","request":"remove","path":"/tmp"}"#,
        );
        let workspace = Workspace {
            path: path(),
            name: Some("Scratch".into()),
        };
        wire(
            &ResponseBody::Workspaces {
                workspaces: vec![workspace],
            },
            r#"{"type":"workspaces","workspaces":[{"path":"/tmp","name":"Scratch"}]}"#,
        );
    }

    #[test]
    fn a_search_has_its_wire_form() {
        wire(
            &RequestBody::Search {
                text: "<text>".into(),
            },
            r#"{"type":"search","text":"<text>"}"#,
        );
        let passage = Passage {
            session: 7,
            position: 2,
            user: true,
            excerpt: "<excerpt>".into(),
        };
        wire(
            &ResponseBody::Passages {
                passages: vec![passage],
            },
            r#"{"type":"passages","passages":[{"session":7,"position":2,"user":true,"excerpt":"<excerpt>"}]}"#,
        );
    }

    #[test]
    fn pairing_has_its_wire_form() {
        wire(&RequestBody::ReadPairing, r#"{"type":"read_pairing"}"#);
        wire(&RequestBody::UnpairDevices, r#"{"type":"unpair_devices"}"#);
        wire(
            &ResponseBody::Pairing { code: None },
            r#"{"type":"pairing","code":null}"#,
        );
    }

    #[test]
    fn a_find_has_its_wire_form() {
        wire(
            &RequestBody::Find {
                session: 7,
                text: "<text>".into(),
            },
            r#"{"type":"find","session":7,"text":"<text>"}"#,
        );
        let item = FoundItem {
            position: 2,
            count: 3,
        };
        wire(
            &ResponseBody::Found { items: vec![item] },
            r#"{"type":"found","items":[{"position":2,"count":3}]}"#,
        );
    }

    #[test]
    fn the_search_key_has_its_wire_form() {
        wire(&RequestBody::ReadSearchKey, r#"{"type":"read_search_key"}"#);
        wire(
            &RequestBody::SaveSearchKey {
                key: "<key>".into(),
            },
            r#"{"type":"save_search_key","key":"<key>"}"#,
        );
        wire(
            &RequestBody::RemoveSearchKey,
            r#"{"type":"remove_search_key"}"#,
        );
        wire(
            &ResponseBody::SearchKey { saved: true },
            r#"{"type":"search_key","saved":true}"#,
        );
    }

    #[test]
    fn mcp_servers_have_their_wire_form() {
        let name = || ServerName::try_from("github".to_owned()).unwrap();
        wire(
            &RequestBody::McpServers(McpServersRequest::Read),
            r#"{"type":"mcp_servers","request":"read"}"#,
        );
        let env = [("OLD", None), ("TOKEN", Some("<token>"))];
        wire(
            &RequestBody::McpServers(McpServersRequest::Save {
                replaces: Some(name()),
                server: McpServerDraft {
                    name: "github".into(),
                    command: "npx".into(),
                    args: vec!["-y".into()],
                    env: env
                        .map(|(name, value)| (name.into(), value.map(Into::into)))
                        .into(),
                },
            }),
            r#"{"type":"mcp_servers","request":"save","replaces":"github","server":{"name":"github","command":"npx","args":["-y"],"env":{"OLD":null,"TOKEN":"<token>"}}}"#,
        );
        wire(
            &RequestBody::McpServers(McpServersRequest::Switch {
                name: name(),
                on: false,
            }),
            r#"{"type":"mcp_servers","request":"switch","name":"github","on":false}"#,
        );
        wire(
            &RequestBody::McpServers(McpServersRequest::Remove { name: name() }),
            r#"{"type":"mcp_servers","request":"remove","name":"github"}"#,
        );
        wire(
            &ResponseBody::McpServers {
                servers: vec![McpServerInfo {
                    name: name(),
                    command: "npx".into(),
                    args: vec!["-y".into()],
                    env: vec!["TOKEN".into()],
                    on: true,
                }],
            },
            r#"{"type":"mcp_servers","servers":[{"name":"github","command":"npx","args":["-y"],"env":["TOKEN"],"on":true}]}"#,
        );
    }

    #[test]
    fn session_messages_have_their_wire_form() {
        wire(
            &Request {
                id: 1,
                body: RequestBody::StartSession(StartRequest {
                    directory: "/tmp/my project".into(),
                    harness: "claude".into(),
                    settings: [("effort".into(), "high".into())].into(),
                    mode: ApprovalMode::Manual,
                    text: "Read README.md".into(),
                    images: Attachments::default(),
                }),
            },
            r#"{"id":1,"type":"start_session","directory":"/tmp/my project","harness":"claude","settings":{"effort":"high"},"mode":"manual","text":"Read README.md","images":[]}"#,
        );
        wire(
            &Response {
                id: 1,
                body: ResponseBody::SessionStarted { session: 42 },
            },
            r#"{"id":1,"type":"session_started","session":42}"#,
        );
        wire(
            &Request {
                id: 2,
                body: RequestBody::Send {
                    session: 42,
                    text: "Read README.md".into(),
                    images: vec!["/9j/".to_owned()].try_into().unwrap(),
                    queued: true,
                },
            },
            r#"{"id":2,"type":"send","session":42,"text":"Read README.md","images":["/9j/"],"queued":true}"#,
        );
        wire(
            &Response {
                id: 2,
                body: ResponseBody::Accepted,
            },
            r#"{"id":2,"type":"accepted"}"#,
        );
        wire(
            &Request {
                id: 3,
                body: RequestBody::Interrupt {
                    session: 42,
                    work: 1,
                },
            },
            r#"{"id":3,"type":"interrupt","session":42,"work":1}"#,
        );
        wire(
            &Request {
                id: 3,
                body: RequestBody::Configure {
                    session: 42,
                    setting: "model".into(),
                    value: "claude-haiku-5-5".into(),
                },
            },
            r#"{"id":3,"type":"configure","session":42,"setting":"model","value":"claude-haiku-5-5"}"#,
        );
        wire(
            &Request {
                id: 5,
                body: RequestBody::ArchiveSession {
                    session: 42,
                    archived: true,
                },
            },
            r#"{"id":5,"type":"archive_session","session":42,"archived":true}"#,
        );
        wire(
            &Request {
                id: 6,
                body: RequestBody::DeleteSession { session: 42 },
            },
            r#"{"id":6,"type":"delete_session","session":42}"#,
        );
        wire(
            &Response {
                id: 1,
                body: ResponseBody::SessionsDeleted {
                    sessions: vec![42, 43],
                },
            },
            r#"{"id":1,"type":"sessions_deleted","sessions":[42,43]}"#,
        );
        wire(
            &SessionState::Stopped(Stop::Parked),
            r#"{"Stopped":"Parked"}"#,
        );
        wire(
            &Stop::Exited(ChildExit::Signal(15)),
            r#"{"Exited":{"signal":15}}"#,
        );
    }

    #[test]
    fn changes_to_a_queued_prompt_have_their_wire_form() {
        wire(
            &Request {
                id: 2,
                body: RequestBody::EditPrompt {
                    session: 42,
                    prompt: 7,
                    text: "Read TODO.md".into(),
                    images: Attachments::default(),
                },
            },
            r#"{"id":2,"type":"edit_prompt","session":42,"prompt":7,"text":"Read TODO.md","images":[]}"#,
        );
        wire(
            &Request {
                id: 2,
                body: RequestBody::RemovePrompt {
                    session: 42,
                    prompt: 7,
                },
            },
            r#"{"id":2,"type":"remove_prompt","session":42,"prompt":7}"#,
        );
    }

    #[test]
    fn an_image_has_its_wire_form() {
        wire(
            &Request {
                id: 1,
                body: RequestBody::ReadImage {
                    image: "<id>".into(),
                },
            },
            r#"{"id":1,"type":"read_image","image":"<id>"}"#,
        );
        wire(
            &Response {
                id: 1,
                body: ResponseBody::Image {
                    data: "/9j/".into(),
                },
            },
            r#"{"id":1,"type":"image","data":"/9j/"}"#,
        );
    }

    #[test]
    fn agent_requests_have_their_wire_form() {
        wire(
            &Request {
                id: 2,
                body: RequestBody::StartChild {
                    caller: caller(),
                    name: "tests".to_owned().try_into().unwrap(),
                    message: "Run them".into(),
                    directory: None,
                    harness: Some("ox".into()),
                    settings: [("effort".into(), "high".into())].into(),
                },
            },
            r#"{"id":2,"type":"start_child","caller":{"token":"<token>","call":"<call>"},"name":"tests","message":"Run them","directory":null,"harness":"ox","settings":{"effort":"high"}}"#,
        );
        wire(
            &Request {
                id: 2,
                body: RequestBody::SendMessage {
                    token: "<token>".into(),
                    to: "tests".into(),
                    text: "Stop at one".into(),
                },
            },
            r#"{"id":2,"type":"send_message","token":"<token>","to":"tests","text":"Stop at one"}"#,
        );
        wire(
            &Request {
                id: 2,
                body: RequestBody::InterruptChild {
                    token: "<token>".into(),
                    name: "tests".into(),
                    message: Some("Start over".into()),
                },
            },
            r#"{"id":2,"type":"interrupt_child","token":"<token>","name":"tests","message":"Start over"}"#,
        );
        wire(
            &Request {
                id: 2,
                body: RequestBody::ArchiveChild {
                    token: "<token>".into(),
                    name: "tests".into(),
                    archived: true,
                },
            },
            r#"{"id":2,"type":"archive_child","token":"<token>","name":"tests","archived":true}"#,
        );
    }

    #[test]
    fn tool_calls_and_approvals_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 3, body }, json);
        request(
            RequestBody::CallTool {
                caller: caller(),
                call: ToolCall::Read {
                    path: "a.txt".into(),
                    offset: Some(2),
                    limit: None,
                },
            },
            r#"{"id":3,"type":"call_tool","caller":{"token":"<token>","call":"<call>"},"call":{"name":"read","arguments":{"path":"a.txt","offset":2}}}"#,
        );
        let unknown = r#"{"name":"read","arguments":{"path":"a.txt","lines":2}}"#;
        serde_json::from_str::<ToolCall>(unknown).unwrap_err();
        request(
            RequestBody::AnswerApproval {
                session: 42,
                approval: "<id>".into(),
                decision: Decision::Allow,
            },
            r#"{"id":3,"type":"answer_approval","session":42,"approval":"<id>","decision":"allow"}"#,
        );
        request(
            RequestBody::AnswerApproval {
                session: 42,
                approval: "<id>".into(),
                decision: Decision::Deny {
                    reason: "No".into(),
                },
            },
            r#"{"id":3,"type":"answer_approval","session":42,"approval":"<id>","decision":{"deny":{"reason":"No"}}}"#,
        );
        request(
            RequestBody::SetApprovalMode {
                session: 42,
                mode: ApprovalMode::Manual,
            },
            r#"{"id":3,"type":"set_approval_mode","session":42,"mode":"manual"}"#,
        );
        request(
            RequestBody::SetDirectory {
                caller: caller(),
                directory: "../checkout".into(),
            },
            r#"{"id":3,"type":"set_directory","caller":{"token":"<token>","call":"<call>"},"directory":"../checkout"}"#,
        );
        request(
            RequestBody::NotifyUser {
                token: "<token>".into(),
            },
            r#"{"id":3,"type":"notify_user","token":"<token>"}"#,
        );
        request(
            RequestBody::MarkRead {
                session: 42,
                unread: "<id>".into(),
            },
            r#"{"id":3,"type":"mark_read","session":42,"unread":"<id>"}"#,
        );
        let response = |body, json: &str| wire(&Response { id: 3, body }, json);
        response(
            ResponseBody::Approvals {
                approvals: vec![Approval {
                    id: "<id>".into(),
                    call: "<call>".into(),
                    tool: "write".into(),
                    path: "/tmp/a.txt".into(),
                    arguments: serde_json::json!({"content":"", "path":"a.txt"}),
                }],
            },
            r#"{"id":3,"type":"approvals","approvals":[{"id":"<id>","call":"<call>","tool":"write","path":"/tmp/a.txt","arguments":{"content":"","path":"a.txt"}}]}"#,
        );
        let written = Output::Written {
            path: "/tmp/a.txt".into(),
            created: true,
        };
        response(
            ResponseBody::ToolResult {
                output: written.clone(),
            },
            r#"{"id":3,"type":"tool_result","output":{"type":"written","path":"/tmp/a.txt","created":true}}"#,
        );
        response(
            ResponseBody::Called {
                work: 2,
                call: "<call>".into(),
                output: written,
            },
            r#"{"id":3,"type":"called","work":2,"call":"<call>","output":{"type":"written","path":"/tmp/a.txt","created":true}}"#,
        );
    }

    #[test]
    fn titles_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 3, body }, json);
        request(
            RequestBody::RenameSession {
                token: "<token>".into(),
                call: RenameCall {
                    title: "Fix the parser".to_owned().try_into().unwrap(),
                    asked: true,
                },
            },
            r#"{"id":3,"type":"rename_session","token":"<token>","call":{"title":"Fix the parser","asked":true}}"#,
        );
        request(
            RequestBody::SetTitle {
                session: 42,
                title: "Parser".into(),
            },
            r#"{"id":3,"type":"set_title","session":42,"title":"Parser"}"#,
        );
    }

    #[test]
    fn outputs_have_their_wire_form() {
        wire(
            &Output::Read {
                first: 2,
                lines: vec!["red".into()],
                cut: false,
                next: Some(3),
            },
            r#"{"type":"read","first":2,"lines":["red"],"cut":false,"next":3}"#,
        );
        wire(
            &Output::Edited {
                path: "/a".into(),
                line: 4,
                before: "red".into(),
                after: "blue".into(),
            },
            r#"{"type":"edited","path":"/a","line":4,"before":"red","after":"blue"}"#,
        );
        wire(
            &Output::Files {
                paths: vec!["a".into()],
                more: true,
                skipped: None,
            },
            r#"{"type":"files","paths":["a"],"more":true,"skipped":null}"#,
        );
        wire(
            &Output::Matches {
                matches: vec![Match {
                    path: "a".into(),
                    line: 7,
                    text: "red".into(),
                }],
                more: false,
                skipped: Some("b: closed".into()),
            },
            r#"{"type":"matches","matches":[{"path":"a","line":7,"text":"red"}],"more":false,"skipped":"b: closed"}"#,
        );
        let process = || ProcessInfo {
            id: "<id>".into(),
            command: "make".into(),
            description: "Build".into(),
            started: 5,
            state: ProcessState::Background,
        };
        let shown = r#"{"id":"<id>","command":"make","description":"Build","started":5,"state":"background"}"#;
        wire(
            &Output::Ran {
                process: process(),
                printed: "red".into(),
            },
            &format!(r#"{{"type":"ran","process":{shown},"printed":"red"}}"#),
        );
        wire(
            &Output::Checked {
                process: process(),
                printed: "red".into(),
            },
            &format!(r#"{{"type":"checked","process":{shown},"printed":"red"}}"#),
        );
        wire(
            &Output::Commands {
                processes: vec![process()],
            },
            &format!(r#"{{"type":"commands","processes":[{shown}]}}"#),
        );
        let description = || "Build".into();
        wire(
            &Output::Sent {
                description: description(),
            },
            r#"{"type":"sent","description":"Build"}"#,
        );
        wire(
            &Output::Stopping {
                description: description(),
            },
            r#"{"type":"stopping","description":"Build"}"#,
        );
        wire(
            &Output::Moved {
                directory: "/a".into(),
            },
            r#"{"type":"moved","directory":"/a"}"#,
        );
        wire(
            &Output::Started { session: 7 },
            r#"{"type":"started","session":7}"#,
        );
    }

    #[test]
    fn images_of_tools_have_their_wire_form() {
        let image = || Image {
            id: "<id>".into(),
            media_type: ImageType::Png,
        };
        wire(
            &Output::Viewed {
                path: "/a".into(),
                image: image(),
            },
            r#"{"type":"viewed","path":"/a","image":{"id":"<id>","media_type":"image/png"}}"#,
        );
        wire(
            &Output::Shown {
                image: image(),
                caption: "Red".into(),
            },
            r#"{"type":"shown","image":{"id":"<id>","media_type":"image/png"},"caption":"Red"}"#,
        );
    }

    #[test]
    fn web_messages_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 3, body }, json);
        request(
            RequestBody::CallWeb {
                caller: caller(),
                call: WebCall::WebSearch {
                    query: "red".into(),
                    domains: vec!["a.example".into()],
                },
            },
            r#"{"id":3,"type":"call_web","caller":{"token":"<token>","call":"<call>"},"call":{"name":"web_search","arguments":{"query":"red","domains":["a.example"]}}}"#,
        );
        wire(
            &WebCall::WebFetch {
                url: "https://a.example/".into(),
                offset: None,
            },
            r#"{"name":"web_fetch","arguments":{"url":"https://a.example/"}}"#,
        );
        wire(
            &Output::Pages {
                pages: vec![Page {
                    url: "https://a.example/".into(),
                    title: "A".into(),
                    excerpt: "red".into(),
                }],
            },
            r#"{"type":"pages","pages":[{"url":"https://a.example/","title":"A","excerpt":"red"}]}"#,
        );
        wire(
            &Output::Fetched {
                url: "https://a.example/".into(),
                text: "red".into(),
                next: Some(3),
            },
            r#"{"type":"fetched","url":"https://a.example/","text":"red","next":3}"#,
        );
    }

    #[test]
    fn shell_messages_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 3, body }, json);
        request(
            RequestBody::RunShell {
                caller: caller(),
                call: ShellCall {
                    command: "make".into(),
                    description: "Build".into(),
                    background: true,
                    stdin: false,
                },
            },
            r#"{"id":3,"type":"run_shell","caller":{"token":"<token>","call":"<call>"},"call":{"command":"make","description":"Build","background":true,"stdin":false}}"#,
        );
        request(
            RequestBody::ManageProcess {
                caller: caller(),
                call: ProcessCall::Write {
                    process_id: "<id>".into(),
                    text: "y".into(),
                    close_stdin: true,
                },
            },
            r#"{"id":3,"type":"manage_process","caller":{"token":"<token>","call":"<call>"},"call":{"action":"write","process_id":"<id>","text":"y","close_stdin":true}}"#,
        );
        wire(&ProcessCall::List, r#"{"action":"list"}"#);
        let unknown = r#"{"action":"stop","process_id":"<id>","text":"y"}"#;
        serde_json::from_str::<ProcessCall>(unknown).unwrap_err();
        request(
            RequestBody::StopProcess {
                session: 42,
                process: "<id>".into(),
            },
            r#"{"id":3,"type":"stop_process","session":42,"process":"<id>"}"#,
        );
        let process = |state| ProcessInfo {
            id: "<id>".into(),
            command: "make".into(),
            description: "Build".into(),
            started: 5,
            state,
        };
        wire(
            &process(ProcessState::Background),
            r#"{"id":"<id>","command":"make","description":"Build","started":5,"state":"background"}"#,
        );
        wire(
            &process(ProcessState::Ended {
                at: 9,
                exit: ChildExit::Signal(15),
                stopped: true,
            }),
            r#"{"id":"<id>","command":"make","description":"Build","started":5,"state":{"ended":{"at":9,"exit":{"signal":15},"stopped":true}}}"#,
        );
        wire(
            &Author::Command {
                work: 3,
                description: "Build".into(),
                process: "<id>".into(),
                exit: ChildExit::Code(0),
                stopped: false,
            },
            r#"{"Command":{"work":3,"description":"Build","process":"<id>","exit":{"code":0},"stopped":false}}"#,
        );
    }

    #[test]
    fn job_messages_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 3, body }, json);
        let schedule = || Schedule::try_from("*/5 * * * *".to_owned()).unwrap();
        request(
            RequestBody::Cron {
                caller: caller(),
                call: CronCall::Create {
                    schedule: schedule(),
                    command: "check".into(),
                    description: "Check".into(),
                },
            },
            r#"{"id":3,"type":"cron","caller":{"token":"<token>","call":"<call>"},"call":{"action":"create","schedule":"*/5 * * * *","command":"check","description":"Check"}}"#,
        );
        wire(&CronCall::List, r#"{"action":"list"}"#);
        wire(
            &CronCall::Delete { job_id: 7 },
            r#"{"action":"delete","job_id":7}"#,
        );
        request(
            RequestBody::DeleteJob {
                session: 42,
                job: 7,
            },
            r#"{"id":3,"type":"delete_job","session":42,"job":7}"#,
        );
        let job = JobInfo {
            id: 7,
            description: "Check".into(),
            command: "check".into(),
            directory: "/a".into(),
            schedule: schedule(),
            next: 9,
            running: Some(8),
            last: Some(JobRun {
                at: 5,
                exit: ChildExit::Code(1),
            }),
        };
        let shown = r#"{"id":7,"description":"Check","command":"check","directory":"/a","schedule":"*/5 * * * *","next":9,"running":8,"last":{"at":5,"exit":{"code":1}}}"#;
        wire(
            &Output::Scheduled { job: job.clone() },
            &format!(r#"{{"type":"scheduled","job":{shown}}}"#),
        );
        wire(
            &Output::Jobs { jobs: vec![job] },
            &format!(r#"{{"type":"jobs","jobs":[{shown}]}}"#),
        );
        wire(
            &Output::Unscheduled {
                description: "Check".into(),
            },
            r#"{"type":"unscheduled","description":"Check"}"#,
        );
        wire(
            &Author::Job {
                job: 7,
                description: "Check".into(),
                exit: Some(ChildExit::Code(0)),
            },
            r#"{"Job":{"job":7,"description":"Check","exit":{"code":0}}}"#,
        );
    }

    #[test]
    fn listing_messages_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 1, body }, json);
        let response = |body, json: &str| wire(&Response { id: 1, body }, json);
        request(
            RequestBody::ListHarnesses,
            r#"{"id":1,"type":"list_harnesses"}"#,
        );
        response(
            ResponseBody::Harnesses {
                harnesses: vec![HarnessInfo {
                    id: "ox".into(),
                    name: "Ox".into(),
                }],
            },
            r#"{"id":1,"type":"harnesses","harnesses":[{"id":"ox","name":"Ox"}]}"#,
        );
        request(
            RequestBody::ListModels {
                harness: "ox".into(),
            },
            r#"{"id":1,"type":"list_models","harness":"ox"}"#,
        );
        request(
            RequestBody::ListSkills {
                directory: "/project".into(),
            },
            r#"{"id":1,"type":"list_skills","directory":"/project"}"#,
        );
        response(
            ResponseBody::Skills {
                skills: vec![SkillInfo {
                    name: "ship".into(),
                    description: "Release it".into(),
                    hint: "[version]".into(),
                }],
            },
            r#"{"id":1,"type":"skills","skills":[{"name":"ship","description":"Release it","hint":"[version]"}]}"#,
        );
        response(
            ResponseBody::Models {
                models: vec![Model {
                    id: "gpt".into(),
                    name: "GPT".into(),
                    efforts: vec![Choice::effort("high")],
                }],
            },
            r#"{"id":1,"type":"models","models":[{"id":"gpt","name":"GPT","efforts":[{"value":"high","name":"High"}]}]}"#,
        );
    }

    #[test]
    fn repositories_have_their_wire_form() {
        wire(
            &RequestBody::Git(GitRequest::Watch),
            r#"{"type":"git","request":"watch"}"#,
        );
        wire(
            &RequestBody::Git(GitRequest::Refresh {
                directories: vec!["/a".into()],
            }),
            r#"{"type":"git","request":"refresh","directories":["/a"]}"#,
        );
        wire(
            &ResponseBody::Repository {
                repository: Repository {
                    id: "/a/.git".into(),
                    base: Some("main".into()),
                    checkouts: vec![Checkout {
                        path: "/a".into(),
                        head: "fix".into(),
                        changed: true,
                        unmerged: 2,
                    }],
                },
                scan: 3,
            },
            r#"{"type":"repository","repository":{"id":"/a/.git","base":"main","checkouts":[{"path":"/a","head":"fix","changed":true,"unmerged":2}]},"scan":3}"#,
        );
    }

    #[test]
    fn files_have_their_wire_form() {
        wire(
            &RequestBody::Files(FilesRequest::List { path: "/a".into() }),
            r#"{"type":"files","request":"list","path":"/a"}"#,
        );
        let entry = FolderEntry {
            name: "src".into(),
            folder: true,
        };
        wire(
            &ResponseBody::Folder {
                entries: vec![entry],
            },
            r#"{"type":"folder","entries":[{"name":"src","folder":true}]}"#,
        );
        wire(
            &RequestBody::Files(FilesRequest::Read {
                path: "/a/b".into(),
            }),
            r#"{"type":"files","request":"read","path":"/a/b"}"#,
        );
        wire(
            &ResponseBody::Text { text: "red".into() },
            r#"{"type":"text","text":"red"}"#,
        );
        wire(
            &RequestBody::Files(FilesRequest::Find {
                directory: "/a".into(),
                paths: vec!["b".into(), "c".into()],
            }),
            r#"{"type":"files","request":"find","directory":"/a","paths":["b","c"]}"#,
        );
        wire(
            &ResponseBody::FoundFiles {
                files: vec![Some("/a/b".into()), None],
            },
            r#"{"type":"found_files","files":["/a/b",null]}"#,
        );
    }

    #[test]
    fn changes_have_their_wire_form() {
        wire(
            &RequestBody::Git(GitRequest::ListChanges {
                directory: "/a".into(),
                comparison: Comparison::Branch,
            }),
            r#"{"type":"git","request":"list_changes","directory":"/a","comparison":"branch"}"#,
        );
        let file = |path: &str, change, lines| ChangedFile {
            path: path.into(),
            from: None,
            change,
            lines,
        };
        let lines = Some(LineCounts {
            added: 1,
            removed: 0,
        });
        wire(
            &ResponseBody::Changes {
                files: vec![
                    file("b", Change::Added, lines),
                    file("c", Change::Deleted, None),
                    ChangedFile {
                        from: Some("d".into()),
                        ..file("e", Change::Modified, None)
                    },
                ],
            },
            r#"{"type":"changes","files":[{"path":"b","from":null,"change":"added","lines":{"added":1,"removed":0}},{"path":"c","from":null,"change":"deleted","lines":null},{"path":"e","from":"d","change":"modified","lines":null}]}"#,
        );
        wire(
            &RequestBody::Git(GitRequest::ReadDiff {
                directory: "/a".into(),
                comparison: Comparison::Uncommitted,
                path: "e".into(),
                from: Some("d".into()),
            }),
            r#"{"type":"git","request":"read_diff","directory":"/a","comparison":"uncommitted","path":"e","from":"d"}"#,
        );
        let hunk = Hunk {
            old: 1,
            new: 2,
            lines: vec!["-red".into()],
        };
        wire(
            &ResponseBody::Diff {
                diff: Diff {
                    hunks: vec![hunk],
                    cut: true,
                },
            },
            r#"{"type":"diff","diff":{"hunks":[{"old":1,"new":2,"lines":["-red"]}],"cut":true}}"#,
        );
    }

    #[test]
    fn spans_have_their_wire_form() {
        let open = |span, json: &str| {
            let body = RequestBody::OpenConversation { session: 42, span };
            let json =
                format!(r#"{{"id":1,"type":"open_conversation","session":42,"span":{json}}}"#);
            wire(&Request { id: 1, body }, &json);
        };
        open(Span::Newest(None), r#"{"newest":null}"#);
        open(Span::Newest(Some(32)), r#"{"newest":32}"#);
        let earlier = Span::Earlier {
            before: 64,
            count: 32,
        };
        open(earlier, r#"{"earlier":{"before":64,"count":32}}"#);
    }

    #[test]
    fn watch_messages_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 1, body }, json);
        let response = |body, json: &str| wire(&Response { id: 1, body }, json);
        request(
            RequestBody::WatchSessions,
            r#"{"id":1,"type":"watch_sessions"}"#,
        );
        response(
            ResponseBody::Session {
                session: SessionInfo {
                    id: 42,
                    parent: Some(7),
                    name: "tests".into(),
                    origin: "/tmp".into(),
                    directory: "/tmp/checkout".into(),
                    harness: "ox".into(),
                    title: "Read".into(),
                    settings: vec![Setting {
                        id: "model".into(),
                        name: "Model".into(),
                        value: "fixture".into(),
                        choices: vec![Choice {
                            value: "fixture".into(),
                            name: "Fixture".into(),
                        }],
                    }],
                    pending: BTreeMap::from([("model".into(), "reflect".into())]),
                    refused: Some("no".into()),
                    context: Some(42),
                    archived: false,
                    paused: false,
                    mode: ApprovalMode::Yolo,
                    asking: false,
                    unread: Some("<id>".into()),
                    processes: Vec::new(),
                    jobs: Vec::new(),
                    state: SessionState::Working { work: 2 },
                },
            },
            r#"{"id":1,"type":"session","session":{"id":42,"parent":7,"name":"tests","origin":"/tmp","directory":"/tmp/checkout","harness":"ox","title":"Read","settings":[{"id":"model","name":"Model","value":"fixture","choices":[{"value":"fixture","name":"Fixture"}]}],"pending":{"model":"reflect"},"refused":"no","context":42,"archived":false,"paused":false,"mode":"yolo","asking":false,"unread":"<id>","processes":[],"jobs":[],"state":{"Working":{"work":2}}}}"#,
        );
        response(
            ResponseBody::SnapshotEnd,
            r#"{"id":1,"type":"snapshot_end"}"#,
        );
        response(
            ResponseBody::Item {
                prompt: None,
                position: 0,
                work: 1,
                item: Item::Message(Message {
                    from: Author::User,
                    text: "Read".into(),
                    images: vec![Image {
                        id: "<id>".into(),
                        media_type: ImageType::Jpeg,
                    }],
                    skill: None,
                }),
            },
            r#"{"id":1,"type":"item","position":0,"work":1,"item":{"Message":{"from":"User","text":"Read","images":[{"id":"<id>","media_type":"image/jpeg"}]}}}"#,
        );
        response(
            ResponseBody::Append {
                position: 1,
                text: "end".into(),
                complete: true,
            },
            r#"{"id":1,"type":"append","position":1,"text":"end","complete":true}"#,
        );
        response(
            ResponseBody::Usage {
                usage: Usage {
                    harness: "ox".into(),
                    models: "openai/".into(),
                    limits: vec![UsageLimit {
                        seconds: 604_800,
                        used: 65,
                        resets: 1_798_323_588_000,
                    }],
                },
            },
            r#"{"id":1,"type":"usage","usage":{"harness":"ox","models":"openai/","limits":[{"seconds":604800,"used":65,"resets":1798323588000}]}}"#,
        );
        response(
            ResponseBody::Waiting {
                prompts: vec![Prompt {
                    id: 7,
                    message: Message {
                        from: Author::Session("tests".into()),
                        text: "Done".into(),
                        images: Vec::new(),
                        skill: Some("Do it".into()),
                    },
                    queued: false,
                }],
            },
            r#"{"id":1,"type":"waiting","prompts":[{"id":7,"message":{"from":{"Session":"tests"},"text":"Done","images":[],"skill":"Do it"},"queued":false}]}"#,
        );
    }
}
