//! Paths, messages, line framing and a blocking client for the Ur daemon.
//!
//! Clients can list clients, watch, start or stop holders, and subscribe to their output.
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

mod connection;
mod frame;
mod message;
mod paths;

#[doc(inline)]
pub use connection::Connection;
#[doc(inline)]
pub use frame::{MAX_LINE, read_message, write_message};
#[doc(inline)]
pub use message::{
    ChildExit, ClientInfo, ExitRecord, Hello, HelloReply, HolderInfo, HolderStatus, PROTOCOL,
    Request, RequestBody, Response, ResponseBody, Welcome,
};
#[doc(inline)]
pub use paths::Paths;
