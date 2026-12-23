//! A private home and project, and the loopback provider a real agent talks to. Included
//! only by tests that run a real agent.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::path::Path;

use serde_json::{Value, json};

use super::HANG;

pub const FILES: [(&str, &str); 2] = [("a.txt", "red maple"), ("b.txt", "white oak")];

/// Creates a home, a directory for temporary files and a project holding `FILES` in `root`.
pub fn configure(root: &Path) {
    for name in ["home", "project", "tmp"] {
        fs::create_dir(root.join(name)).unwrap();
    }
    for (path, contents) in FILES {
        fs::write(root.join("project").join(path), contents).unwrap();
    }
}

/// Reads one accepted request and starts its event stream.
pub fn request(stream: &mut TcpStream) -> Value {
    stream.set_nonblocking(false).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    let mut reader = BufReader::new(&*stream);
    let lines = reader.by_ref().lines();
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
    let body: Value = serde_json::from_reader(reader.take(length))
        .expect("test hung or failed reading request body");
    write!(
        stream,
        "HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n"
    )
    .unwrap();
    body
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
