//! Stands in for every provider on a loopback port.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;

use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use super::said;
use crate::provider::Addresses;

/// Answers requests to models as the test says.
pub struct Fake {
    address: String,
    requests: Receiver<Value>,
    /// The events of the answer under way, which ends at a `None`.
    events: Sender<Option<Value>>,
}

/// An entry in `OpenCode`'s list of models.
pub fn model(id: &str, context: u64) -> Value {
    json!({"id":id, "name":id, "type":"chat", "limit":{"context":context},
        "modalities":{"input":["text", "image/png"]},
        "capabilities":{"tools":{"supported":true},
            "reasoning":{"supported":true, "effort":["low", "medium"]}}})
}

impl Fake {
    /// Start one that lists `models` for `OpenCode` Go.
    pub fn start(models: Value) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (asked, requests) = mpsc::channel();
        let (events, answers) = mpsc::channel();
        let answers = Arc::new(Mutex::new(answers));
        thread::spawn(move || {
            for stream in listener.incoming() {
                let (models, asked) = (models.clone(), asked.clone());
                let answers = Arc::clone(&answers);
                thread::spawn(move || serve(&stream.unwrap(), &models, &asked, &answers));
            }
        });
        Self {
            address,
            requests,
            events,
        }
    }

    pub fn addresses(&self) -> Addresses {
        let below = |path| format!("{}/{path}", self.address);
        Addresses {
            auth: below("auth"),
            chatgpt: below("chatgpt"),
            opencode: below("opencode"),
            openrouter: below("openrouter"),
        }
    }

    /// The next request to a model.
    pub fn request(&self) -> Value {
        self.requests.recv().unwrap()
    }

    /// Send `event` in answer.
    pub fn event(&self, event: Value) {
        self.events.send(Some(event)).unwrap();
    }

    /// Send the complete output item `item`.
    pub fn item(&self, item: &Value) {
        self.event(json!({"type":"response.output_item.done", "item":item}));
    }

    /// Complete the answer, which with its request had `tokens`.
    pub fn complete(&self, tokens: u64) {
        let response = json!({"usage":{"total_tokens":tokens}});
        self.event(json!({"type":"response.completed", "response":response}));
        self.close();
    }

    /// Answer with `text`.
    pub fn answer(&self, text: &str) {
        self.event(json!({"type":"response.output_text.delta", "delta":text}));
        self.item(&said(text));
        self.complete(10);
    }

    /// End the connection the answer goes over.
    pub fn close(&self) {
        self.events.send(None).unwrap();
    }
}

fn serve(
    stream: &TcpStream,
    models: &Value,
    asked: &Sender<Value>,
    answers: &Mutex<Receiver<Option<Value>>>,
) {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let path = line.split(' ').nth(1).unwrap_or_default().to_owned();
    let mut length = 0;
    loop {
        line.clear();
        reader.read_line(&mut line).unwrap();
        let header = line.trim().to_lowercase();
        if header.is_empty() {
            break;
        }
        if let Some(value) = header.strip_prefix("content-length:") {
            length = value.trim().parse().unwrap();
        }
    }
    // A connection closed with something unread is reset.
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    let mut writer = stream;
    let mut answer = |body: &Value| {
        let body = body.to_string();
        let length = body.len();
        write!(
            writer,
            "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
        )
        .unwrap();
    };
    let limit = json!({"percent":1, "resetsAt":"2026-12-01T00:00:00Z"});
    match &*path {
        "/opencode/v1/models" => answer(&json!({"data":models})),
        "/opencode/v1/usage" => answer(&json!({"usage":{"weekly":limit}})),
        "/chatgpt/codex/models?client_version=99.0.0" => {
            let model = json!({"slug":"gpt", "display_name":"GPT", "visibility":"list"});
            let hidden = json!({"slug":"old", "display_name":"Old", "visibility":"hide"});
            answer(&json!({"models":[model, hidden]}));
        }
        "/auth/oauth/token" => {
            let claims = json!({"https://api.openai.com/auth":{"chatgpt_account_id":"you"}});
            let claims = BASE64_URL_SAFE_NO_PAD.encode(claims.to_string());
            answer(&json!({"access_token":format!("x.{claims}.x"), "expires_in":3600}));
        }
        "/opencode/openai/v1/responses" => {
            // The test can end first.
            let _ = asked.send(serde_json::from_slice(&body).unwrap());
            write!(writer, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n").unwrap();
            let answers = answers.lock().unwrap();
            while let Ok(Some(event)) = answers.recv() {
                // The agent leaves an answer it no longer wants.
                let _ = write!(writer, "event: x\ndata: {event}\n\n");
            }
        }
        _ => panic!("unexpected request for {path}"),
    }
}
