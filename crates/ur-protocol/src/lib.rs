//! Paths, messages, line framing and a blocking client for the Ur daemon.
//!
//! Clients can start sessions, choose their model and effort, send prompts, interrupt work,
//! stop, archive and resume sessions.
//! They can also list clients.
//!
//! # Examples
//! Connect to `urd` and list its clients, including this connection:
//!
//! ```no_run
//! use ur_protocol::{Connection, Paths, Request, RequestBody, ResponseBody};
//!
//! let mut client = Connection::connect(Paths::from_env()?.socket(), "example", "dev")?;
//! client.send(&Request { id: 7, body: RequestBody::ListClients })?;
//! if let Some(reply) = client.receive()?
//!     && let ResponseBody::Clients { clients } = reply.body
//! {
//!     for client in clients {
//!         println!("{} {} {}", client.name, client.build, client.pid);
//!     }
//! }
//! # Ok::<(), std::io::Error>(())
//! ```
//!
//! Session requests and successful replies in protocol 12, one JSON line per message:
//!
//! ```text
//! {"id":0,"type":"list_harnesses"}
//! {"id":0,"type":"harnesses","harnesses":[{"id":"goose","name":"Goose"},{"id":"claude","name":"Claude Code"}]}
//! {"id":1,"type":"start_session","directory":"/tmp/my project","harness":"claude"}
//! {"id":1,"type":"session_started","session":42}
//! {"id":7,"type":"list_models","harness":"claude"}
//! {"id":7,"type":"models","models":[{"id":"claude-opus-5-5","name":"Opus","efforts":["low","medium","high","xhigh","max"]}],"default":{"model":"claude-opus-5-5","effort":"medium"}}
//! {"id":8,"type":"configure","session":42,"settings":{"model":"claude-opus-5-5","effort":"high"}}
//! {"id":8,"type":"accepted"}
//! {"id":2,"type":"send","session":42,"text":"Read README.md"}
//! {"id":2,"type":"accepted"}
//! {"id":3,"type":"interrupt","session":42,"work":1}
//! {"id":3,"type":"accepted"}
//! {"id":4,"type":"stop_session","session":42}
//! {"id":4,"type":"accepted"}
//! {"id":5,"type":"watch_sessions"}
//! {"id":5,"type":"session","session":{"id":42,"directory":"/tmp/my project","harness":"Claude Code","title":"Read README.md","settings":{"model":"claude-opus-5-5","effort":"high"},"archived":false,"state":{"Stopped":"User"}}}
//! {"id":5,"type":"snapshot_end"}
//! {"id":6,"type":"open_conversation","session":42}
//! {"id":6,"type":"item","position":0,"item":{"User":"Read README.md"}}
//! {"id":6,"type":"item","position":1,"item":{"Outcome":"Interrupted"}}
//! {"id":6,"type":"snapshot_end"}
//! ```
//!
//! `accepted` does not mean the operation has finished, except for `configure`: the agent
//! applied the settings, or the stopped session stored them. A refusal returns
//! [`ResponseBody::Error`] with the request ID and a reason; a refused `configure` leaves
//! the session's settings as they were.

mod connection;
mod frame;
mod message;
mod paths;

#[doc(inline)]
pub use connection::Connection;
#[doc(inline)]
pub use frame::{read_message, write_message};
#[doc(inline)]
pub use message::{
    ChildExit, ClientInfo, HarnessInfo, Hello, HelloReply, PROTOCOL, Request, RequestBody,
    Response, ResponseBody, SessionInfo, SessionState, Stop, Welcome,
};
#[doc(inline)]
pub use paths::Paths;
#[doc(inline)]
pub use ur_harness::{Item, Model, Models, Outcome, Settings, ToolStatus};
