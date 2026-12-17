use serde::{Deserialize, Serialize};

/// The protocol version this build speaks.
pub const PROTOCOL: u32 = 3;

/// Compatibility version of the live holder and saved conversation state together.
pub const HANDOFF: u32 = 1;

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

/// How a held child ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChildExit {
    /// Normal exit with this code.
    Code(i32),
    /// Termination by this signal.
    Signal(i32),
}

/// Whether a holder is running, and how it ended if it is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum HolderStatus {
    /// Still running or draining output.
    Running,
    /// The holder finished recording its child.
    Exited {
        /// Child's exit status.
        exit: ChildExit,
    },
    /// The holder is no longer running and `urd` could not confirm the child's exit.
    Lost,
}

/// One holder, as `urd` reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HolderInfo {
    /// Holder directory name.
    pub id: String,
    /// Holder process ID.
    pub pid: u32,
    /// Child process ID.
    pub child: u32,
    /// Holder build identifier.
    pub build: String,
    /// Last known status.
    #[serde(flatten)]
    pub status: HolderStatus,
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
    /// Pause sessions for replacement until this connection closes or the daemon exits.
    Prepare {
        /// Handoff format the replacement can read.
        format: u32,
    },
    /// List clients, including the connection making this request.
    ListClients,
    /// List holders, then report additions and status changes.
    WatchHolders,
    /// Start a holder running `ur-ticker`.
    StartHolder {
        /// Arguments to `ur-ticker`.
        args: Vec<String>,
    },
    /// Ask a holder to terminate its child.
    StopHolder {
        /// Holder ID.
        holder: String,
    },
    /// Start a session in a trusted directory.
    StartSession {
        /// Working directory for the agent.
        directory: String,
    },
    /// Submit a prompt to a ready session.
    Send {
        /// Session ID.
        session: i64,
        /// User's prompt.
        text: String,
    },
    /// Interrupt the specified work without ending the session.
    Interrupt {
        /// Session ID.
        session: i64,
        /// Work ID, so a late interrupt cannot stop the next answer.
        work: usize,
    },
    /// Stop the agent and keep the conversation.
    EndSession {
        /// Session ID.
        session: i64,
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
    /// Initial snapshot of a watch.
    Holders {
        /// Every holder this `urd` has listed.
        holders: Vec<HolderInfo>,
    },
    /// Change on a watch.
    Holder {
        /// New or changed entry.
        holder: HolderInfo,
    },
    /// A holder start succeeded.
    Started {
        /// Published holder.
        holder: HolderInfo,
    },
    /// The stop command was sent. Watch for the exit.
    Stopping,
    /// A new session was created.
    SessionStarted {
        /// Session ID.
        session: i64,
    },
    /// Preparation completed, or a session accepted Send, Interrupt or End.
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
            r#"{"protocol":3,"name":"ur","build":"<id>","pid":123}"#,
        );
        let future = r#"{"protocol":4,"name":"ur","build":"<id>","pid":123,"extra":true}"#;
        assert_eq!(
            serde_json::from_str::<Hello>(future).unwrap(),
            Hello {
                protocol: 4,
                ..hello
            }
        );
        wire(
            &HelloReply::Welcome(Welcome {
                protocol: PROTOCOL,
                build: "<id>".into(),
                pid: 456,
            }),
            r#"{"type":"welcome","protocol":3,"build":"<id>","pid":456}"#,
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
        holder_messages();
    }

    #[test]
    fn session_messages_have_their_wire_form() {
        wire(
            &Request {
                id: 5,
                body: RequestBody::Prepare { format: HANDOFF },
            },
            r#"{"id":5,"type":"prepare","format":1}"#,
        );
        wire(
            &Request {
                id: 1,
                body: RequestBody::StartSession {
                    directory: "/tmp/my project".into(),
                },
            },
            r#"{"id":1,"type":"start_session","directory":"/tmp/my project"}"#,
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
                id: 4,
                body: RequestBody::EndSession { session: 42 },
            },
            r#"{"id":4,"type":"end_session","session":42}"#,
        );
    }

    fn holder_messages() {
        let holder = HolderInfo {
            id: "abcdefgh".into(),
            pid: 123,
            child: 124,
            build: "dev".into(),
            status: HolderStatus::Running,
        };
        let running = r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","status":"running"}"#;
        wire(&holder, running);
        wire(
            &HolderInfo {
                status: HolderStatus::Lost,
                ..holder.clone()
            },
            r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","status":"lost"}"#,
        );
        for (exit, json) in [
            (
                ChildExit::Code(3),
                r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","status":"exited","exit":{"code":3}}"#,
            ),
            (
                ChildExit::Signal(15),
                r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","status":"exited","exit":{"signal":15}}"#,
            ),
        ] {
            wire(
                &HolderInfo {
                    status: HolderStatus::Exited { exit },
                    ..holder.clone()
                },
                json,
            );
        }
        holder_requests(holder, running);
    }

    fn holder_requests(holder: HolderInfo, running: &str) {
        let request = |id, body, json: &str| wire(&Request { id, body }, json);
        let response = |id, body, json: &str| wire(&Response { id, body }, json);
        request(
            1,
            RequestBody::WatchHolders,
            r#"{"id":1,"type":"watch_holders"}"#,
        );
        response(
            1,
            ResponseBody::Holders {
                holders: vec![holder.clone()],
            },
            &format!(r#"{{"id":1,"type":"holders","holders":[{running}]}}"#),
        );
        response(
            1,
            ResponseBody::Holder {
                holder: holder.clone(),
            },
            &format!(r#"{{"id":1,"type":"holder","holder":{running}}}"#),
        );
        request(
            2,
            RequestBody::StartHolder {
                args: vec!["--interval".into(), "20".into()],
            },
            r#"{"id":2,"type":"start_holder","args":["--interval","20"]}"#,
        );
        response(
            2,
            ResponseBody::Started { holder },
            &format!(r#"{{"id":2,"type":"started","holder":{running}}}"#),
        );
        request(
            3,
            RequestBody::StopHolder {
                holder: "abcdefgh".into(),
            },
            r#"{"id":3,"type":"stop_holder","holder":"abcdefgh"}"#,
        );
        response(3, ResponseBody::Stopping, r#"{"id":3,"type":"stopping"}"#);
        response(
            4,
            ResponseBody::Error {
                message: "<text>".into(),
            },
            r#"{"id":4,"type":"error","message":"<text>"}"#,
        );
    }
}
