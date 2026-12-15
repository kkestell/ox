use serde::{Deserialize, Serialize};

/// The protocol version this build speaks.
pub const PROTOCOL: u32 = 1;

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

/// What a holder recorded when its child exited and its output ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExitRecord {
    /// Child's exit status.
    #[serde(flatten)]
    pub exit: ChildExit,
    /// Final output length in bytes.
    pub end: u64,
}

/// Whether a holder is running, and how it ended if it is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum HolderStatus {
    /// Still running or draining output.
    Running,
    /// The holder finished recording its child.
    Exited {
        /// Child status and final output length.
        exit: ExitRecord,
    },
    /// The holder disappeared without recording an exit.
    Lost,
}

/// One holder, as `urd` has stored it.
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
    /// Output bytes stored so far.
    pub stored: u64,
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
    /// Stream stored and future output.
    Subscribe {
        /// Holder ID.
        holder: String,
        /// First byte to send.
        offset: u64,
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
        /// All stored entries in start order.
        holders: Vec<HolderInfo>,
    },
    /// Change on a watch.
    Holder {
        /// New or changed entry.
        holder: HolderInfo,
    },
    /// A start succeeded.
    Started {
        /// Published holder.
        holder: HolderInfo,
    },
    /// The stop command was sent. Watch for the exit.
    Stopping,
    /// One contiguous chunk of subscribed output.
    Output {
        /// Offset of the first byte.
        offset: u64,
        /// Raw bytes, base64 on the wire.
        #[serde(with = "base64_bytes")]
        data: Vec<u8>,
    },
    /// Request failed, connection remains open.
    Error {
        /// Reason for failure.
        message: String,
    },
}

mod base64_bytes {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    pub fn serialize<S: Serializer>(data: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&STANDARD.encode(data))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        STANDARD
            .decode(String::deserialize(deserializer)?)
            .map_err(D::Error::custom)
    }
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
            r#"{"protocol":1,"name":"ur","build":"<id>","pid":123}"#,
        );
        let future = r#"{"protocol":2,"name":"ur","build":"<id>","pid":123,"extra":true}"#;
        assert_eq!(
            serde_json::from_str::<Hello>(future).unwrap(),
            Hello {
                protocol: 2,
                ..hello
            }
        );
        wire(
            &HelloReply::Welcome(Welcome {
                protocol: PROTOCOL,
                build: "<id>".into(),
                pid: 456,
            }),
            r#"{"type":"welcome","protocol":1,"build":"<id>","pid":456}"#,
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

    fn holder_messages() {
        let holder = HolderInfo {
            id: "abcdefgh".into(),
            pid: 123,
            child: 124,
            build: "dev".into(),
            stored: 26,
            status: HolderStatus::Running,
        };
        let running = r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"running"}"#;
        wire(&holder, running);
        wire(
            &HolderInfo {
                status: HolderStatus::Lost,
                ..holder.clone()
            },
            r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"lost"}"#,
        );
        for (exit, json) in [
            (
                ChildExit::Code(3),
                r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"exited","exit":{"code":3,"end":26}}"#,
            ),
            (
                ChildExit::Signal(15),
                r#"{"id":"abcdefgh","pid":123,"child":124,"build":"dev","stored":26,"status":"exited","exit":{"signal":15,"end":26}}"#,
            ),
        ] {
            wire(
                &HolderInfo {
                    status: HolderStatus::Exited {
                        exit: ExitRecord { exit, end: 26 },
                    },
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
        request(
            4,
            RequestBody::Subscribe {
                holder: "abcdefgh".into(),
                offset: 3,
            },
            r#"{"id":4,"type":"subscribe","holder":"abcdefgh","offset":3}"#,
        );
        response(
            4,
            ResponseBody::Output {
                offset: 3,
                data: b"k 1\n\xff".to_vec(),
            },
            r#"{"id":4,"type":"output","offset":3,"data":"ayAxCv8="}"#,
        );
        response(
            4,
            ResponseBody::Error {
                message: "<text>".into(),
            },
            r#"{"id":4,"type":"error","message":"<text>"}"#,
        );
    }
}
