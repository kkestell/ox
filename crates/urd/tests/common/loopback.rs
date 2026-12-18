//! An isolated Goose environment and the loopback provider it talks to. Included
//! only by tests that run a real agent.

use std::ffi::OsString;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::Path;

use serde_json::{Value, json};

use super::HANG;

pub const FILES: [(&str, &str); 2] = [("a.txt", "red maple"), ("b.txt", "white oak")];

/// The whole environment of a Goose using the private home under `root` and the
/// provider at `listener`.
pub fn environment(root: &Path, listener: &TcpListener) -> [(&'static str, OsString); 9] {
    let address = listener.local_addr().unwrap();
    [
        ("HOME", root.join("home").into()),
        ("TMPDIR", root.join("tmp").into()),
        (
            "PATH",
            "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin".into(),
        ),
        ("GOOSE_PROVIDER", "openai".into()),
        ("GOOSE_MODEL", "fixture".into()),
        ("GOOSE_DISABLE_KEYRING", "1".into()),
        ("GOOSE_TELEMETRY_ENABLED", "false".into()),
        ("OPENAI_API_KEY", "fixture-key".into()),
        ("OPENAI_HOST", format!("http://{address}").into()),
    ]
}

/// Creates the directories of `environment`, a project holding `FILES` and Ur's
/// configuration of Goose, which keeps its files in `goose`.
pub fn configure(root: &Path) {
    for name in ["home/.config/ur", "project", "tmp"] {
        fs::create_dir_all(root.join(name)).unwrap();
    }
    for (path, contents) in FILES {
        fs::write(root.join("project").join(path), contents).unwrap();
    }
    let env = json!({"GOOSE_PATH_ROOT":root.join("goose")});
    let config =
        json!({"agents":[{"id":"goose", "name":"Goose", "command":["goose", "acp"], "env":env}]});
    fs::write(root.join("home/.config/ur/config.json"), config.to_string()).unwrap();
}

/// Reads one accepted request and starts its event stream, or answers it if Goose asks
/// for the provider's models or a title.
pub fn request(stream: &mut TcpStream) -> Option<Value> {
    stream.set_nonblocking(false).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    let mut reader = BufReader::new(&*stream);
    let mut lines = reader.by_ref().lines();
    let start = lines.next().unwrap().expect("test hung reading a request");
    let mut length = 0;
    for line in lines {
        let line = line.expect("test hung or failed reading request headers");
        if line.is_empty() {
            break;
        }
        if let Some(len) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = len.trim().parse().unwrap();
        }
    }
    if start.starts_with("GET ") && start.contains("/models ") {
        let models = json!({"data":[{"id":"fixture"}, {"id":"reflect"}]});
        respond(stream, "application/json", &models.to_string());
        return None;
    }
    let body: Value = serde_json::from_reader(reader.take(length))
        .expect("test hung or failed reading request body");
    if body.to_string().contains("Generate a short title") {
        let title = if body["stream"] == true {
            let delta = json!({"role":"assistant", "content":"Title"});
            let data = event(&delta, Some("stop"));
            (
                "text/event-stream",
                format!("data: {data}\n\ndata: [DONE]\n\n"),
            )
        } else {
            let message = json!({"role":"assistant", "content":"Title"});
            let data = json!({"choices":[{"index":0, "message":message, "finish_reason":"stop"}]});
            ("application/json", data.to_string())
        };
        respond(stream, title.0, &title.1);
        return None;
    }
    write!(
        stream,
        "HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n"
    )
    .unwrap();
    Some(body)
}

fn respond(stream: &mut TcpStream, kind: &str, body: &str) {
    write!(
        stream,
        "HTTP/1.0 200 OK\r\nContent-Type: {kind}\r\n\r\n{body}"
    )
    .unwrap();
    stream.shutdown(Shutdown::Write).unwrap();
}

/// Whether a provider request carries `text` anywhere in its messages.
pub fn has(body: &Value, text: &str) -> bool {
    body["messages"].to_string().contains(text)
}

fn event(delta: &Value, finish: Option<&str>) -> Value {
    json!({"id":"fixture", "object":"chat.completion.chunk", "created":0, "model":"fixture",
        "choices":[{"index":0, "delta":delta, "finish_reason":finish}]})
}

pub fn chunk(stream: &mut TcpStream, delta: &Value, finish: Option<&str>) {
    write!(stream, "data: {}\n\n", event(delta, finish)).unwrap();
    if finish.is_some() {
        write!(stream, "data: [DONE]\n\n").unwrap();
        stream.shutdown(Shutdown::Write).unwrap();
    }
}
