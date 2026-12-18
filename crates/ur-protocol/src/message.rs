use serde::{Deserialize, Serialize};
use ur_harness::{Item, Models, Settings};

/// The protocol version this build speaks.
pub const PROTOCOL: u32 = 11;

/// The first line a client sends, with the same fields in all protocol versions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    /// Protocol version the client speaks.
    pub protocol: u32,
    /// Client name, such as `ur`.
    pub name: String,
    /// Client build identifier.
    pub build: String,
    /// Client process ID.
    pub pid: u32,
}

/// What `urd` reports about itself in the handshake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Welcome {
    /// Protocol version `urd` speaks.
    pub protocol: u32,
    /// Daemon build identifier.
    pub build: String,
    /// Daemon process ID.
    pub pid: u32,
}

/// The first line `urd` sends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HelloReply {
    /// The client may now send requests.
    Welcome(Welcome),
    /// The daemon refused the handshake and will close the connection.
    Error {
        /// Reason for the refusal.
        message: String,
    },
}

/// One connected client, as it identified itself in the handshake.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClientInfo {
    /// Client name.
    pub name: String,
    /// Client build identifier.
    pub build: String,
    /// Client process ID.
    pub pid: u32,
}

/// How an agent ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChildExit {
    /// Normal exit with this code.
    Code(i32),
    /// Termination by this signal.
    Signal(i32),
}

/// An agent program `urd` can run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessInfo {
    /// ID to start a session with.
    pub id: String,
    /// Name to show.
    pub name: String,
}

/// One session in the window, including the state that controls its actions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionInfo {
    /// Ur's permanent session ID.
    pub id: i64,
    /// Canonical working directory.
    pub directory: String,
    /// Name of its agent program.
    pub harness: String,
    /// Short title from the first prompt, empty before one arrives.
    pub title: String,
    /// Model and effort the agent reported or the user chose last, if either happened.
    pub settings: Option<Settings>,
    /// Hidden from the sidebar; readable, and refuses Send.
    pub archived: bool,
    /// Current state and available actions.
    pub state: SessionState,
}

/// Stop is available while an agent runs, except while stopping.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionState {
    /// Waiting for the agent.
    Starting,
    /// Accepts Send.
    Ready,
    /// The agent is working.
    Working {
        /// Work ID to target with Interrupt.
        work: usize,
        /// Whether Interrupt is available.
        interruptible: bool,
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
    /// Created, or idle for the park period.
    Parked,
    /// The user chose Stop or archived the session.
    User,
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

/// Operations accepted by `urd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RequestBody {
    /// List clients, including the connection making this request.
    ListClients,
    /// List the agent programs `urd` can run.
    ListHarnesses,
    /// List the models an agent program offers.
    ListModels {
        /// ID of an agent program from `Harnesses`.
        harness: String,
    },
    /// List sessions, then report new and changed summaries.
    WatchSessions,
    /// Replace this connection's item stream with a fresh snapshot and updates.
    OpenConversation {
        /// Session ID.
        session: i64,
    },
    /// Create a stopped session in a trusted directory; the first Send starts the agent.
    StartSession {
        /// Working directory for the agent.
        directory: String,
        /// ID of an agent program from `Harnesses`.
        harness: String,
    },
    /// Submit a prompt to a ready session, start a stopped one and submit it once its agent is
    /// ready, or steer a working one.
    Send {
        /// Session ID.
        session: i64,
        /// User's prompt.
        text: String,
    },
    /// Change the model and effort of a session that is not starting or stopping: a stopped
    /// one starts with them, and a running one passes them to its agent at once.
    Configure {
        /// Session ID.
        session: i64,
        /// Settings its agent program offers.
        settings: Settings,
    },
    /// Interrupt the specified work without ending the session.
    Interrupt {
        /// Session ID.
        session: i64,
        /// Work ID, so a late interrupt cannot stop the next answer.
        work: usize,
    },
    /// Stop the agent and keep the conversation; the next Send resumes it.
    StopSession {
        /// Session ID.
        session: i64,
    },
    /// Archive or unarchive a stopped session; archiving a ready session stops its agent first.
    ArchiveSession {
        /// Session ID.
        session: i64,
        /// Whether the session becomes archived.
        archived: bool,
    },
}

/// One response from `urd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response {
    /// Identifier of the request this response answers.
    pub id: u64,
    /// Result of the operation.
    #[serde(flatten)]
    pub body: ResponseBody,
}

/// Results sent by `urd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ResponseBody {
    /// Snapshot of connections that completed the handshake.
    Clients {
        /// One entry per connection, even if several have the same PID.
        clients: Vec<ClientInfo>,
    },
    /// The agent programs `urd` can run, the first one the default.
    Harnesses {
        /// One entry per program.
        harnesses: Vec<HarnessInfo>,
    },
    /// The models an agent program offers.
    Models(Models),
    /// A new or changed summary.
    Session {
        /// Current session details.
        session: SessionInfo,
    },
    /// End of the initial list or conversation; updates follow under the same ID.
    SnapshotEnd,
    /// Insert or replace one item.
    Item {
        /// Stable item ID.
        position: usize,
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
    /// Replace the steers the agent has not yet taken, oldest first. The snapshot includes
    /// them only when there are some.
    Queued {
        /// Text of each steer.
        texts: Vec<String>,
    },
    /// A new session was created.
    SessionStarted {
        /// Session ID.
        session: i64,
    },
    /// A session accepted Send, Interrupt, Stop or Archive, or applied Configure.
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

    use serde::de::DeserializeOwned;
    use ur_harness::Model;

    use super::*;

    fn wire<T: Serialize + DeserializeOwned + PartialEq + Debug>(value: &T, json: &str) {
        assert_eq!(serde_json::to_string(value).unwrap(), json);
        assert_eq!(serde_json::from_str::<T>(json).unwrap(), *value);
    }

    #[test]
    fn messages_have_their_wire_form() {
        let hello = Hello {
            protocol: PROTOCOL,
            name: "ur".into(),
            build: "<id>".into(),
            pid: 123,
        };
        wire(
            &hello,
            r#"{"protocol":11,"name":"ur","build":"<id>","pid":123}"#,
        );
        let future = r#"{"protocol":12,"name":"ur","build":"<id>","pid":123,"extra":true}"#;
        assert_eq!(
            serde_json::from_str::<Hello>(future).unwrap(),
            Hello {
                protocol: 12,
                ..hello
            }
        );
        wire(
            &HelloReply::Welcome(Welcome {
                protocol: PROTOCOL,
                build: "<id>".into(),
                pid: 456,
            }),
            r#"{"type":"welcome","protocol":11,"build":"<id>","pid":456}"#,
        );
        wire(
            &HelloReply::Error {
                message: "<text>".into(),
            },
            r#"{"type":"error","message":"<text>"}"#,
        );
        wire(
            &Request {
                id: 7,
                body: RequestBody::ListClients,
            },
            r#"{"id":7,"type":"list_clients"}"#,
        );
        wire(
            &Response {
                id: 7,
                body: ResponseBody::Clients {
                    clients: vec![ClientInfo {
                        name: "ur".into(),
                        build: "<id>".into(),
                        pid: 123,
                    }],
                },
            },
            r#"{"id":7,"type":"clients","clients":[{"name":"ur","build":"<id>","pid":123}]}"#,
        );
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
    fn session_messages_have_their_wire_form() {
        wire(
            &Request {
                id: 1,
                body: RequestBody::StartSession {
                    directory: "/tmp/my project".into(),
                    harness: "claude".into(),
                },
            },
            r#"{"id":1,"type":"start_session","directory":"/tmp/my project","harness":"claude"}"#,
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
                },
            },
            r#"{"id":2,"type":"send","session":42,"text":"Read README.md"}"#,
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
                    settings: Settings {
                        model: "claude-haiku-5-5".into(),
                        effort: "low".into(),
                    },
                },
            },
            r#"{"id":3,"type":"configure","session":42,"settings":{"model":"claude-haiku-5-5","effort":"low"}}"#,
        );
        wire(
            &Request {
                id: 4,
                body: RequestBody::StopSession { session: 42 },
            },
            r#"{"id":4,"type":"stop_session","session":42}"#,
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
            &SessionState::Stopped(Stop::Parked),
            r#"{"Stopped":"Parked"}"#,
        );
        wire(
            &Stop::Exited(ChildExit::Signal(15)),
            r#"{"Exited":{"signal":15}}"#,
        );
    }

    #[test]
    fn watch_messages_have_their_wire_form() {
        let request = |body, json: &str| wire(&Request { id: 1, body }, json);
        let response = |body, json: &str| wire(&Response { id: 1, body }, json);
        request(
            RequestBody::ListHarnesses,
            r#"{"id":1,"type":"list_harnesses"}"#,
        );
        response(
            ResponseBody::Harnesses {
                harnesses: vec![HarnessInfo {
                    id: "pi".into(),
                    name: "Pi".into(),
                }],
            },
            r#"{"id":1,"type":"harnesses","harnesses":[{"id":"pi","name":"Pi"}]}"#,
        );
        request(
            RequestBody::ListModels {
                harness: "pi".into(),
            },
            r#"{"id":1,"type":"list_models","harness":"pi"}"#,
        );
        let fixture = Settings {
            model: "loopback/fixture".into(),
            effort: "off".into(),
        };
        response(
            ResponseBody::Models(Models {
                models: vec![Model {
                    id: fixture.model.clone(),
                    provider: "loopback".into(),
                    name: "fixture".into(),
                    efforts: vec!["off".into()],
                }],
                default: fixture,
            }),
            r#"{"id":1,"type":"models","models":[{"id":"loopback/fixture","provider":"loopback","name":"fixture","efforts":["off"]}],"default":{"model":"loopback/fixture","effort":"off"}}"#,
        );
        request(
            RequestBody::WatchSessions,
            r#"{"id":1,"type":"watch_sessions"}"#,
        );
        response(
            ResponseBody::Session {
                session: SessionInfo {
                    id: 42,
                    directory: "/tmp".into(),
                    harness: "Pi".into(),
                    title: "Read".into(),
                    settings: Some(Settings {
                        model: "loopback/fixture".into(),
                        effort: "off".into(),
                    }),
                    archived: false,
                    state: SessionState::Working {
                        work: 2,
                        interruptible: true,
                    },
                },
            },
            r#"{"id":1,"type":"session","session":{"id":42,"directory":"/tmp","harness":"Pi","title":"Read","settings":{"model":"loopback/fixture","effort":"off"},"archived":false,"state":{"Working":{"work":2,"interruptible":true}}}}"#,
        );
        response(
            ResponseBody::SnapshotEnd,
            r#"{"id":1,"type":"snapshot_end"}"#,
        );
        request(
            RequestBody::OpenConversation { session: 42 },
            r#"{"id":1,"type":"open_conversation","session":42}"#,
        );
        response(
            ResponseBody::Item {
                position: 0,
                item: Item::User("Read".into()),
            },
            r#"{"id":1,"type":"item","position":0,"item":{"User":"Read"}}"#,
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
            ResponseBody::Queued {
                texts: vec!["Skip it".into()],
            },
            r#"{"id":1,"type":"queued","texts":["Skip it"]}"#,
        );
    }
}
