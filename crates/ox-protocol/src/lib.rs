//! Paths, messages, line framing and a blocking client for the Ox daemon.
//!
//! Clients can start sessions, change their settings, send prompts, interrupt work,
//! stop, archive, resume and delete sessions.
//! They can also answer the tool calls that wait for the user's approval. An
//! agent can call Ox's file, search and web tools, start child sessions of its own and exchange
//! messages with them.
//!
//! # Examples
//! Connect to `oxd` and list the agent programs it can run:
//!
//! ```no_run
//! use ox_protocol::{Connection, Paths, Request, RequestBody, ResponseBody};
//!
//! let mut client = Connection::connect(Paths::from_env()?.socket())?;
//! client.send(&Request { id: 7, body: RequestBody::ListHarnesses })?;
//! if let Some(reply) = client.receive()?
//!     && let ResponseBody::Harnesses { harnesses } = reply.body
//! {
//!     for harness in harnesses {
//!         println!("{}", harness.name);
//!     }
//! }
//! # Ok::<(), std::io::Error>(())
//! ```
//!
//! Session requests and successful replies, one JSON line per message:
//!
//! ```text
//! {"id":0,"type":"list_harnesses"}
//! {"id":0,"type":"harnesses","harnesses":[{"id":"ox","name":"Ox"},{"id":"claude","name":"Claude Code"}]}
//! {"id":9,"type":"list_models","harness":"claude"}
//! {"id":9,"type":"models","models":[{"id":"claude-opus-5-5","name":"Opus","efforts":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}]}
//! {"id":12,"type":"list_skills","directory":"/tmp/my project"}
//! {"id":12,"type":"skills","skills":[{"name":"ship","description":"Release it","hint":"[version]"}]}
//! {"id":10,"type":"choose_models","purpose":"children","models":[{"harness":"claude","id":"claude-opus-5-5","name":"Opus","efforts":[{"value":"high","name":"High"}]}]}
//! {"id":10,"type":"accepted"}
//! {"id":11,"type":"read_pairing"}
//! {"id":11,"type":"pairing","code":"ox://mac.local:17841?fingerprint=<base64>&secret=<base64>"}
//! {"id":23,"type":"save_search_key","key":"<key>"}
//! {"id":23,"type":"search_key","saved":true}
//! {"id":24,"type":"mcp_servers","request":"save","replaces":null,"server":{"name":"github","command":"npx","args":["-y","<package>"],"env":{"TOKEN":"<token>"}}}
//! {"id":24,"type":"mcp_servers","servers":[{"name":"github","command":"npx","args":["-y","<package>"],"env":["TOKEN"],"on":true}]}
//! {"id":1,"type":"start_session","directory":"/tmp/my project","harness":"claude","settings":{"model":"claude-opus-5-5","effort":"high"},"mode":"yolo","text":"Read README.md","images":[]}
//! {"id":1,"type":"session_started","session":42}
//! {"id":8,"type":"configure","session":42,"setting":"effort","value":"low"}
//! {"id":8,"type":"accepted"}
//! {"id":2,"type":"send","session":42,"text":"What is this?","images":["iVBORw0KGgo="],"queued":false}
//! {"id":2,"type":"accepted"}
//! {"id":3,"type":"interrupt","session":42,"work":1}
//! {"id":3,"type":"accepted"}
//! {"id":18,"type":"workspace","request":"add","path":"/tmp/my project/"}
//! {"id":18,"type":"workspace","path":"/tmp/my project"}
//! {"id":19,"type":"workspace","request":"rename","path":"/tmp/my project","name":"Mine"}
//! {"id":19,"type":"accepted"}
//! {"id":5,"type":"watch_sessions"}
//! {"id":5,"type":"session","session":{"id":42,"parent":null,"name":"my-project-1","origin":"/tmp/my project","directory":"/tmp/my project","harness":"claude","title":"Read README.md","settings":[{"id":"model","name":"Model","value":"claude-opus-5-5","choices":[{"value":"claude-opus-5-5","name":"Opus"}]},{"id":"effort","name":"Effort","value":"low","choices":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}],"pending":{"effort":"high"},"refused":null,"context":42,"archived":false,"paused":true,"mode":"yolo","asking":false,"unread":null,"processes":[],"jobs":[],"state":"Ready"}}
//! {"id":5,"type":"workspaces","workspaces":[{"path":"/tmp/my project","name":"Mine"}]}
//! {"id":5,"type":"snapshot_end"}
//! {"id":6,"type":"open_conversation","session":42,"span":{"newest":2}}
//! {"id":6,"type":"item","position":1,"work":1,"item":{"Message":{"from":"User","text":"What is this?","images":[{"id":"<id>","media_type":"image/png"}]}}}
//! {"id":6,"type":"item","position":2,"work":1,"item":{"Outcome":"Interrupted"}}
//! {"id":6,"type":"snapshot_end"}
//! {"id":13,"type":"open_conversation","session":42,"span":{"earlier":{"before":1,"count":2}}}
//! {"id":13,"type":"item","position":0,"work":1,"item":{"Message":{"from":"User","text":"Read README.md","images":[]}}}
//! {"id":13,"type":"snapshot_end"}
//! {"id":25,"type":"set_title","session":42,"title":"README"}
//! {"id":25,"type":"accepted"}
//! {"id":20,"type":"delete_session","session":42}
//! {"id":5,"type":"sessions_deleted","sessions":[42]}
//! {"id":20,"type":"accepted"}
//! {"id":7,"type":"read_image","image":"<id>"}
//! {"id":7,"type":"image","data":"iVBORw0KGgo="}
//! {"id":21,"type":"files","request":"list","path":"/tmp/my project"}
//! {"id":21,"type":"folder","entries":[{"name":"src","folder":true},{"name":"README.md","folder":false}]}
//! {"id":22,"type":"files","request":"read","path":"/tmp/my project/README.md"}
//! {"id":22,"type":"text","text":"# Mine\n"}
//! {"id":14,"type":"git","request":"watch"}
//! {"id":14,"type":"snapshot_end"}
//! {"id":15,"type":"git","request":"refresh","directories":["/tmp/my project"]}
//! {"id":14,"type":"repository","repository":{"id":"/tmp/my project/.git","base":"main","checkouts":[{"path":"/tmp/my project","head":"fix","changed":true,"unmerged":2}]},"scan":1}
//! {"id":15,"type":"accepted"}
//! {"id":16,"type":"git","request":"list_changes","directory":"/tmp/my project","comparison":"uncommitted"}
//! {"id":16,"type":"changes","files":[{"path":"b.txt","from":"a.txt","change":"modified","lines":{"added":1,"removed":0}}]}
//! {"id":17,"type":"git","request":"read_diff","directory":"/tmp/my project","comparison":"uncommitted","path":"b.txt","from":"a.txt"}
//! {"id":17,"type":"diff","diff":{"hunks":[{"old":1,"new":1,"lines":[" red","+green"]}],"cut":false}}
//! ```
//!
//! `session_started` means that the agent runs on the settings asked for and the prompt is saved
//! for it. `accepted` does not mean the operation has finished. A refusal returns
//! [`ResponseBody::Error`] with the request ID and a reason.
//!
//! `configure` is `accepted` once the choice is saved. Every client sees it in the session's
//! `pending` until the agent applies it, which moves it to `settings`, or refuses it, which leaves
//! `settings` as they were and the reason in `refused`.
//!
//! On one connection, `watch_sessions`, `open_conversation` and `git`'s `watch` share a stream that keeps the
//! order of changes. Nothing comes between the rows of a snapshot, and by the time a
//! conversation's ends, the last summary of its session has the state the conversation shows.

mod attachments;
mod connection;
mod frame;
mod job;
mod mcp;
mod message;
mod name;
mod paths;
mod repository;

#[doc(inline)]
pub use attachments::{Attachments, media_type};
#[doc(inline)]
pub use connection::Connection;
#[doc(inline)]
pub use frame::{read_message, write_message};
#[doc(inline)]
pub use job::{CronCall, JobInfo, JobRun};
#[doc(inline)]
pub use mcp::{McpCall, McpServer, McpServerDraft, McpServerInfo, McpServersRequest};
#[doc(inline)]
pub use message::{
    Approval, ApprovalMode, Caller, Decision, FilesRequest, FolderEntry, FoundItem, HarnessInfo,
    HarnessModel, Match, Output, Page, Passage, ProcessCall, ProcessInfo, ProcessState, Prompt,
    Purpose, RenameCall, Request, RequestBody, Response, ResponseBody, SessionInfo, SessionState,
    ShellCall, SkillInfo, Span, StartRequest, Stop, ToolCall, WebCall, Workspace, WorkspaceRequest,
};
#[doc(inline)]
pub use name::{ChildName, ServerName, SessionTitle};
#[doc(inline)]
pub use ox_cron::Schedule;
#[doc(inline)]
pub use ox_harness::{
    Author, ChildExit, Choice, EFFORT, Image, ImageData, ImageType, Item, MODEL, Message, Model,
    Outcome, Setting, ToolStatus, Usage, UsageLimit,
};
#[doc(inline)]
pub use paths::Paths;
#[doc(inline)]
pub use repository::{
    Change, ChangedFile, Checkout, Comparison, Diff, GitRequest, Hunk, LineCounts, Repository,
};
