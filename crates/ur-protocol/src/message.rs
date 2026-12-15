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
    }
}
