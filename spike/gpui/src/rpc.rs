use std::{
    io::{self, BufRead, BufReader, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    path::Path,
    sync::mpsc,
    thread,
};

use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct Workspace {
    pub path: String,
    pub name: Option<String>,
    pub sessions: Vec<Session>,
}

#[derive(Deserialize)]
pub struct Session {
    pub session_id: String,
    pub label: String,
    pub state: String,
}

#[derive(Deserialize)]
pub struct Outcome {
    pub text: String,
    pub is_error: bool,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Update {
    Prompt {
        #[serde(default)]
        text: String,
        from: Option<String>,
    },
    TextDelta {
        text: String,
        message_id: Option<String>,
    },
    ReasoningDelta {
        text: String,
        message_id: Option<String>,
    },
    ToolUse {
        tool_use_id: String,
        tool_name: String,
        input: Value,
    },
    ToolResult {
        tool_use_id: String,
        result: Outcome,
    },
    Result {
        result: Outcome,
    },
    State {
        state: String,
    },
    Parked,
    Exited {
        error: String,
    },
    PromptCancelled {
        error: Option<String>,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
pub struct Snapshot {
    pub state: String,
    pub history: Vec<Update>,
}

pub enum Reply {
    Workspaces(Vec<Workspace>),
    Session(Snapshot),
    Accepted,
    Error(String),
}

pub enum Event {
    Reply(u64, Reply),
    Update(String, Update),
    Label(String, String),
}

fn decode(line: &str) -> io::Result<Option<Event>> {
    let mut frame: Value = serde_json::from_str(line)?;
    if let Some(id) = frame["id"].as_u64() {
        let mut result = frame["result"].take();
        let reply = if let Some(error) = frame["error"]["message"].as_str() {
            Reply::Error(error.to_owned())
        } else if let Some(list) = result.get_mut("workspaces") {
            Reply::Workspaces(serde_json::from_value(list.take())?)
        } else if result.get("history").is_some() {
            Reply::Session(serde_json::from_value(result)?)
        } else {
            Reply::Accepted
        };
        return Ok(Some(Event::Reply(id, reply)));
    }
    let mut params = frame["params"].take();
    let session_id = || serde_json::from_value(params["session_id"].clone());
    Ok(match frame["method"].as_str() {
        Some("session/update") => Some(Event::Update(
            session_id()?,
            serde_json::from_value(params)?,
        )),
        Some("session/labeled") => Some(Event::Label(
            session_id()?,
            serde_json::from_value(params["label"].take())?,
        )),
        _ => None,
    })
}

pub struct Rpc {
    requests: mpsc::Sender<Value>,
    next_id: u64,
}

impl Rpc {
    pub fn channel() -> (Self, mpsc::Receiver<Value>) {
        let (requests, outgoing) = mpsc::channel();
        (
            Self {
                requests,
                next_id: 1,
            },
            outgoing,
        )
    }

    pub fn connect(path: &Path) -> io::Result<(Self, async_channel::Receiver<io::Result<Event>>)> {
        let socket = UnixStream::connect(path)?;
        let mut writer = socket.try_clone()?;
        let (rpc, outgoing) = Self::channel();
        let (events, incoming) = async_channel::unbounded();
        // Blocking calls stay off both the foreground and GPUI's shared worker pool.
        thread::spawn(move || {
            for request in outgoing {
                if writeln!(writer, "{request}").is_err() {
                    break;
                }
            }
            let _ = writer.shutdown(Shutdown::Both);
        });
        thread::spawn(move || {
            for line in BufReader::new(socket).lines() {
                if let Some(event) = line.and_then(|line| decode(&line)).transpose() {
                    let failed = event.is_err();
                    if events.send_blocking(event).is_err() || failed {
                        break;
                    }
                }
            }
        });
        Ok((rpc, incoming))
    }

    pub fn request(&mut self, method: &str, params: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        // On write failure the writer shuts down the socket; the reader reports disconnect.
        let _ = self
            .requests
            .send(json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}));
        id
    }
}
