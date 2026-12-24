//! Paths, messages, line framing and a blocking client for the Ur daemon.
//!
//! Clients can start sessions, change their settings, send prompts, interrupt work,
//! stop, archive and resume sessions.
//! They can also answer the tool calls that wait for the user's approval. An
//! agent can call Ur's file, search and web tools, start child sessions of its own and exchange
//! messages with them.
//!
//! # Examples
//! Connect to `urd` and list the agent programs it can run:
//!
//! ```no_run
//! use ur_protocol::{Connection, Paths, Request, RequestBody, ResponseBody};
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
//! {"id":0,"type":"harnesses","harnesses":[{"id":"ur","name":"Ur"},{"id":"claude","name":"Claude Code"}]}
//! {"id":9,"type":"list_models","harness":"claude"}
//! {"id":9,"type":"models","models":[{"id":"claude-opus-5-5","name":"Opus","efforts":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}]}
//! {"id":12,"type":"list_skills","directory":"/tmp/my project"}
//! {"id":12,"type":"skills","skills":[{"name":"ship","description":"Release it","hint":"[version]"}]}
//! {"id":10,"type":"choose_models","purpose":"children","models":[{"harness":"claude","id":"claude-opus-5-5","name":"Opus","efforts":[{"value":"high","name":"High"}]}]}
//! {"id":10,"type":"accepted"}
//! {"id":11,"type":"read_pairing"}
//! {"id":11,"type":"pairing","code":"ur://mac.local:17841?fingerprint=<base64>&secret=<base64>"}
//! {"id":1,"type":"start_session","directory":"/tmp/my project","harness":"claude","settings":{"model":"claude-opus-5-5","effort":"high"},"mode":"yolo","text":"Read README.md","images":[]}
//! {"id":1,"type":"session_started","session":42}
//! {"id":8,"type":"configure","session":42,"setting":"effort","value":"low"}
//! {"id":8,"type":"accepted"}
//! {"id":2,"type":"send","session":42,"text":"What is this?","images":["iVBORw0KGgo="],"queued":false}
//! {"id":2,"type":"accepted"}
//! {"id":3,"type":"interrupt","session":42,"work":1}
//! {"id":3,"type":"accepted"}
//! {"id":5,"type":"watch_sessions"}
//! {"id":5,"type":"session","session":{"id":42,"parent":null,"name":"my-project-1","origin":"/tmp/my project","directory":"/tmp/my project","harness":"claude","title":"Read README.md","settings":[{"id":"model","name":"Model","value":"claude-opus-5-5","choices":[{"value":"claude-opus-5-5","name":"Opus"}]},{"id":"effort","name":"Effort","value":"low","choices":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}],"pending":{"effort":"high"},"refused":null,"archived":false,"paused":true,"mode":"yolo","asking":false,"unread":null,"processes":[],"state":"Ready"}}
//! {"id":5,"type":"snapshot_end"}
//! {"id":6,"type":"open_conversation","session":42,"span":{"newest":2}}
//! {"id":6,"type":"item","position":1,"work":1,"item":{"Message":{"from":"User","text":"What is this?","images":[{"id":"<id>","media_type":"image/png"}]}}}
//! {"id":6,"type":"item","position":2,"work":1,"item":{"Outcome":"Interrupted"}}
//! {"id":6,"type":"snapshot_end"}
//! {"id":13,"type":"open_conversation","session":42,"span":{"earlier":{"before":1,"count":2}}}
//! {"id":13,"type":"item","position":0,"work":1,"item":{"Message":{"from":"User","text":"Read README.md","images":[]}}}
//! {"id":13,"type":"snapshot_end"}
//! {"id":7,"type":"read_image","image":"<id>"}
//! {"id":7,"type":"image","data":"iVBORw0KGgo="}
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
//! On one connection, `watch_sessions` and `open_conversation` share a stream that keeps the
//! order of changes. Nothing comes between the rows of a snapshot, and by the time a
//! conversation's ends, the last summary of its session has the state the conversation shows.

mod attachments;
mod connection;
mod frame;
mod message;
mod name;
mod paths;

#[doc(inline)]
pub use attachments::{Attachments, media_type};
#[doc(inline)]
pub use connection::Connection;
#[doc(inline)]
pub use frame::{read_message, write_message};
#[doc(inline)]
pub use message::{
    Approval, ApprovalMode, Caller, Decision, HarnessInfo, HarnessModel, Match, Output, Page,
    ProcessCall, ProcessInfo, ProcessState, Prompt, Purpose, Request, RequestBody, Response,
    ResponseBody, SessionInfo, SessionState, ShellCall, SkillInfo, Span, Stop, ToolCall, WebCall,
};
#[doc(inline)]
pub use name::ChildName;
#[doc(inline)]
pub use paths::Paths;
#[doc(inline)]
pub use ur_harness::{
    Author, ChildExit, Choice, EFFORT, Image, ImageData, ImageType, Item, MODEL, Message, Model,
    Outcome, Setting, ToolStatus, Usage, UsageLimit,
};
