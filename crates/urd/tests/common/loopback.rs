//! An isolated Pi environment and the loopback provider it talks to. Included
//! only by tests that run a real Pi.

use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::Path;

use serde_json::{Value, json};

use super::HANG;

pub const FILES: [(&str, &str); 2] = [("a.txt", "red maple"), ("b.txt", "white oak")];

/// The whole environment of a Pi using the private home and agent directory under `root`.
/// Ur replaces the agent directory with its own.
pub fn environment(root: &Path) -> [(&'static str, OsString); 5] {
    [
        ("HOME", root.join("home").into()),
        ("TMPDIR", root.join("tmp").into()),
        (
            "PATH",
            "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin".into(),
        ),
        ("PI_OFFLINE", "1".into()),
        ("PI_CODING_AGENT_DIR", root.join("agent").into()),
    ]
}

/// Creates the directories of `environment` and a project holding `FILES`, and
/// points the default model of the Pi using `agent` at `listener`.
pub fn configure(root: &Path, agent: &Path, listener: &TcpListener) {
    for name in ["home", "project", "tmp"] {
        fs::create_dir(root.join(name)).unwrap();
    }
    fs::create_dir_all(agent).unwrap();
    for (path, contents) in FILES {
        fs::write(root.join("project").join(path), contents).unwrap();
    }
    let models = json!({"providers":{"loopback":{
        "baseUrl": format!("http://{}/v1", listener.local_addr().unwrap()),
        "api":"openai-completions", "apiKey":"fixture-key",
        "models":[{"id":"fixture"}, {"id":"reflect", "name":"Reflect", "reasoning":true}]
    }}});
    let settings = json!({"defaultProvider":"loopback", "defaultModel":"fixture",
        "cacheWarming":"off", "retry":{"enabled":false, "provider":{"maxRetries":0}}});
    fs::write(agent.join("models.json"), models.to_string()).unwrap();
    fs::write(agent.join("settings.json"), settings.to_string()).unwrap();
}

/// Reads one accepted request and starts its event stream.
pub fn request(stream: &mut TcpStream) -> Value {
    stream.set_nonblocking(false).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    let mut reader = BufReader::new(&*stream);
    let mut length = None;
    for line in reader.by_ref().lines() {
        let line = line.expect("test hung or failed reading request headers");
        if line.is_empty() {
            break;
        }
        if let Some(len) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = Some(len.trim().parse().unwrap());
        }
    }
    let body: Value = serde_json::from_reader(reader.take(length.unwrap()))
        .expect("test hung or failed reading request body");
    write!(
        stream,
        "HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n"
    )
    .unwrap();
    body
}

/// Whether a provider request carries a message with this role and content.
pub fn has(body: &Value, role: &str, content: &str) -> bool {
    body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["role"] == role && m["content"] == content)
}

pub fn chunk(stream: &mut TcpStream, delta: &Value, finish: Option<&str>) {
    let data = json!({"choices":[{"index":0, "delta":delta, "finish_reason":finish}]});
    write!(stream, "data: {data}\n\n").unwrap();
    if finish.is_some() {
        write!(stream, "data: [DONE]\n\n").unwrap();
        stream.shutdown(Shutdown::Write).unwrap();
    }
}
