//! Ox's tools, which a child process serves over MCP.

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::thread;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::wire::Picture;

/// The field of a call's metadata with its ID in the session.
pub const CALL_ID: &str = "ox/callId";

/// How a call ended.
#[derive(Debug)]
pub struct Called {
    /// The number [`Tools::call`] gave for it.
    pub serial: u64,
    pub text: String,
    pub images: Vec<Picture>,
    pub failed: bool,
}

/// The tool server.
#[derive(Debug)]
pub struct Tools {
    server: Child,
    input: ChildStdin,
    /// The number of the last request.
    serial: u64,
    /// The tools, as requests to a model name them.
    pub list: Vec<Value>,
    /// The names of those that change nothing, so they can run side by side.
    reading: HashSet<String>,
    /// What the model must know to use them.
    pub instructions: String,
}

impl Tools {
    /// Start the server `program`. `ended` gets each call's end, and nothing once the server is
    /// gone.
    pub fn start(
        program: &Path,
        args: &[String],
        ended: impl Fn(Option<Called>) + Send + 'static,
    ) -> Result<Self> {
        let mut server = (Command::new(program).args(args))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .context("starting the tool server")?;
        let mut input = server.stdin.take().expect("spawned with piped stdin");
        let output = server.stdout.take().expect("spawned with piped stdout");
        let mut answers = BufReader::new(output).lines();
        let client = json!({"name":"ox", "version":env!("CARGO_PKG_VERSION")});
        let hello = json!({"protocolVersion":"2025-11-25", "capabilities":{}, "clientInfo":client});
        for message in [
            json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":hello}),
            json!({"jsonrpc":"2.0", "method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0", "id":2, "method":"tools/list"}),
        ] {
            writeln!(input, "{message}")?;
        }
        let mut answer = || -> Result<Value> {
            let line = answers.next().context("the tool server ended")??;
            Ok(serde_json::from_str(&line)?)
        };
        let (mut hello, mut tools) = (answer()?, answer()?);
        let Value::Array(tools) = tools["result"]["tools"].take() else {
            bail!("the tool server listed no tools: {tools}");
        };
        let reading = tools
            .iter()
            .filter(|tool| tool["annotations"]["readOnlyHint"] == true);
        let reading = reading.filter_map(|tool| Some(tool["name"].as_str()?.to_owned()));
        let list = tools.iter().map(|tool| {
            json!({"type":"function", "name":tool["name"], "description":tool["description"],
                "parameters":tool["inputSchema"], "strict":false})
        });
        let tools = Self {
            server,
            input,
            serial: 2,
            reading: reading.collect(),
            list: list.collect(),
            instructions: serde_json::from_value(hello["result"]["instructions"].take())?,
        };
        thread::spawn(move || {
            for line in answers.map_while(Result::ok) {
                let answer: Value = serde_json::from_str(&line).unwrap_or_default();
                ended(answer["id"].as_u64().map(|serial| called(serial, &answer)));
            }
            ended(None);
        });
        Ok(tools)
    }

    /// Whether the tool `name` changes nothing.
    pub fn reads(&self, name: &str) -> bool {
        self.reading.contains(name)
    }

    /// Begin the call `id` of the tool `name`. Gives its number.
    pub fn call(&mut self, id: &str, name: &str, arguments: &Value) -> Result<u64> {
        self.serial += 1;
        let params = json!({"name":name, "arguments":arguments, "_meta":{CALL_ID:id}});
        let call = json!({"jsonrpc":"2.0", "id":self.serial, "method":"tools/call",
            "params":params});
        writeln!(self.input, "{call}").context("calling a tool")?;
        Ok(self.serial)
    }

    /// Tell the server that no one waits for the call it was given as number `serial`.
    pub fn cancel(&mut self, serial: u64) -> Result<()> {
        let cancel = json!({"jsonrpc":"2.0", "method":"notifications/cancelled",
            "params":{"requestId":serial}});
        writeln!(self.input, "{cancel}").context("cancelling a tool call")
    }
}

impl Drop for Tools {
    fn drop(&mut self) {
        let _ = self.server.kill();
        let _ = self.server.wait();
    }
}

fn called(serial: u64, answer: &Value) -> Called {
    let result = &answer["result"];
    let blocks = || result["content"].as_array().into_iter().flatten();
    let texts: Vec<_> = blocks()
        .filter_map(|block| block["text"].as_str())
        .collect();
    let images = blocks().filter_map(|block| {
        Some(Picture {
            media_type: serde_json::from_value(block["mimeType"].clone()).ok()?,
            base64: block["data"].as_str()?.into(),
        })
    });
    let refused = answer["error"]["message"].as_str();
    Called {
        serial,
        text: refused.map_or_else(|| texts.join("\n"), Into::into),
        images: images.collect(),
        failed: refused.is_some() || result["isError"] == true,
    }
}
