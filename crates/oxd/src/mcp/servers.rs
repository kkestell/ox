//! The user's own MCP servers: running them, and offering agents their tools.

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail, ensure};
use ox_protocol::McpServer;
use ox_shell::SHOWN;
use rustix::process::{Pid, Signal, kill_process_group, test_kill_process_group};
use serde_json::{Value, json};

/// How long an agent waits for a server to list its tools before it goes on without them. Shorter
/// than any harness waits for the tool server, or the agent would go without Ox's tools too.
const PATIENCE: Duration = Duration::from_secs(20);
/// How long a server has to list its tools when it is saved, which can be when it is downloaded.
const FIRST_PATIENCE: Duration = Duration::from_mins(2);
/// How long servers asked to end have before they are killed. Claude Code kills the tool server
/// half a second after it asks it to end.
const GRACE: Duration = Duration::from_millis(400);
const POLL: Duration = Duration::from_millis(10);
/// The most characters providers take in a tool's name.
const LONGEST_NAME: usize = 64;
/// Bytes of a server's standard error kept to explain why it failed.
const STDERR_TAIL: usize = 1024;

/// The way to a running server, and to those who wait for its answers.
struct Link {
    input: Mutex<ChildStdin>,
    waiting: Mutex<Waiting>,
}

struct Waiting {
    /// The number of the last request.
    serial: u64,
    /// Who gets the answer to each request, or none once the server's output has ended.
    answers: Option<HashMap<u64, Sender<Value>>>,
}

impl Link {
    fn send(&self, message: &Value) -> io::Result<()> {
        writeln!(self.input.lock().unwrap(), "{message}")
    }

    /// Send a request. Returns its number and the way its answer comes, which closes without one
    /// if the server ends or the request is cancelled.
    fn request(&self, method: &str, params: &Value) -> Result<(u64, Receiver<Value>)> {
        let (sender, answer) = mpsc::channel();
        let mut waiting = self.waiting.lock().unwrap();
        waiting.serial += 1;
        let serial = waiting.serial;
        let answers = waiting.answers.as_mut().context("the server has ended")?;
        answers.insert(serial, sender);
        drop(waiting);
        self.send(&json!({"jsonrpc":"2.0", "id":serial, "method":method, "params":params}))?;
        Ok((serial, answer))
    }

    /// Pass on the answers in `output`, and answer the server's own requests, until it ends.
    fn read(&self, output: impl BufRead) {
        for line in output.split(b'\n').map_while(Result::ok) {
            // Some servers log to their output.
            let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            let id = &message["id"];
            if message.get("method").is_none() {
                let mut waiting = self.waiting.lock().unwrap();
                let answers = waiting.answers.as_mut();
                let asked = id.as_u64().and_then(|id| answers?.remove(&id));
                if let Some(asked) = asked {
                    let _ = asked.send(message);
                }
            } else if !id.is_null() {
                let answer = if message["method"] == "ping" {
                    json!({"jsonrpc":"2.0", "id":id, "result":{}})
                } else {
                    let error = json!({"code":-32601, "message":"Method not found"});
                    json!({"jsonrpc":"2.0", "id":id, "error":error})
                };
                let _ = self.send(&answer);
            }
        }
        self.waiting.lock().unwrap().answers = None;
    }
}

/// A tool as its server names it, and as agents get it.
struct Tool {
    name: String,
    offered: Value,
}

/// What a server said of itself.
struct Listing {
    tools: Vec<Tool>,
    instructions: Option<String>,
}

/// A server's process group.
struct Process {
    leader: Mutex<Child>,
    group: Pid,
    link: Arc<Link>,
    stderr: Arc<Mutex<Vec<u8>>>,
}

impl Process {
    /// Start `server` in `directory`, finding programs in `path`.
    fn start(server: &McpServer, path: &OsStr, directory: &Path) -> Result<Self> {
        let mut leader = Command::new(&server.command)
            .args(&server.args)
            .env("PATH", path)
            .envs(&server.env)
            .current_dir(directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .spawn()
            .with_context(|| format!("can’t run {}", server.command))?;
        let link = Arc::new(Link {
            input: Mutex::new(leader.stdin.take().expect("spawned with piped stdin")),
            waiting: Mutex::new(Waiting {
                serial: 0,
                answers: Some(HashMap::new()),
            }),
        });
        let output = leader.stdout.take().expect("spawned with piped stdout");
        let mut errors = leader.stderr.take().expect("spawned with piped stderr");
        let stderr = Arc::<Mutex<Vec<u8>>>::default();
        let (reader, tail) = (Arc::clone(&link), Arc::clone(&stderr));
        thread::spawn(move || {
            let mut bytes = [0; STDERR_TAIL];
            while let Ok(n @ 1..) = errors.read(&mut bytes) {
                let mut tail = tail.lock().unwrap();
                tail.extend_from_slice(&bytes[..n]);
                let extra = tail.len().saturating_sub(STDERR_TAIL);
                tail.drain(..extra);
            }
        });
        thread::spawn(move || reader.read(BufReader::new(output)));
        Ok(Self {
            group: Pid::from_child(&leader),
            leader: Mutex::new(leader),
            link,
            stderr,
        })
    }

    /// Have the server introduce itself and list its tools as those of `name`, by `deadline`.
    fn list(&self, name: &str, deadline: Instant) -> Result<Listing> {
        let ask = |method, params: &Value| {
            let (_, answer) = self.link.request(method, params)?;
            let left = deadline.saturating_duration_since(Instant::now());
            let answer = answer.recv_timeout(left).map_err(|error| match error {
                RecvTimeoutError::Timeout => anyhow!("it took too long to answer"),
                RecvTimeoutError::Disconnected => anyhow!("it exited"),
            })?;
            result(answer)
        };
        let client = json!({"name":"ox", "version":env!("CARGO_PKG_VERSION")});
        let hello = json!({"protocolVersion":"2025-11-25", "capabilities":{}, "clientInfo":client});
        let hello = ask("initialize", &hello)?;
        let ready = json!({"jsonrpc":"2.0", "method":"notifications/initialized"});
        self.link.send(&ready)?;
        let mut tools = Vec::new();
        let mut params = json!({});
        loop {
            let mut page = ask("tools/list", &params)?;
            let Value::Array(listed) = page["tools"].take() else {
                bail!("it listed no tools");
            };
            tools.extend(listed.into_iter().filter_map(|tool| offer(name, tool)));
            let next = page["nextCursor"].take();
            if next.is_null() {
                break;
            }
            params = json!({"cursor":next});
        }
        // Providers refuse two tools of one name.
        let mut names = HashSet::new();
        tools.retain(|tool| names.insert(tool.offered["name"].to_string()));
        let instructions = hello["instructions"].as_str().map(Into::into);
        Ok(Listing {
            tools,
            instructions,
        })
    }

    /// `error`, with what the server last wrote to its standard error, which can say why.
    fn explain(&self, error: &anyhow::Error) -> String {
        let tail = self.stderr.lock().unwrap();
        let tail = String::from_utf8_lossy(&tail);
        format!("{error:#}\n{}", tail.trim()).trim().into()
    }
}

/// End the process groups of `processes`, killing those that take too long.
fn end<'a>(processes: impl Iterator<Item = &'a Process> + Clone) {
    for process in processes.clone() {
        let _ = kill_process_group(process.group, Signal::TERM);
    }
    let deadline = Instant::now() + GRACE;
    for process in processes {
        let mut leader = process.leader.lock().unwrap();
        // The leader can exit before what it started has.
        while Instant::now() < deadline
            && (matches!(leader.try_wait(), Ok(None))
                || test_kill_process_group(process.group).is_ok())
        {
            thread::sleep(POLL);
        }
        let _ = kill_process_group(process.group, Signal::KILL);
        let _ = leader.wait();
    }
}

/// The result in `answer`, or the error it is.
fn result(mut answer: Value) -> Result<Value> {
    if let Some(error) = answer.get("error") {
        let message = error["message"].as_str();
        bail!("{}", message.unwrap_or("the server refused"));
    }
    Ok(answer["result"].take())
}

/// `tool` of the server `server` as agents get it, if it has a name.
fn offer(server: &str, mut tool: Value) -> Option<Tool> {
    let name = tool["name"].as_str()?.to_owned();
    let allowed = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    let known = format!("{server}__{name}");
    let known: String = known
        .chars()
        .map(|c| if allowed(c) { c } else { '_' })
        .take(LONGEST_NAME)
        .collect();
    // Providers refuse every request with a schema that isn't of an object with properties, or that
    // combines others at the top. The server checks the arguments itself.
    let mut schema = match tool["inputSchema"].take() {
        Value::Object(schema) => schema,
        _ => serde_json::Map::new(),
    };
    schema.insert("type".into(), "object".into());
    schema.entry("properties").or_insert_with(|| json!({}));
    for combined in ["oneOf", "anyOf", "allOf", "not", "enum"] {
        schema.remove(combined);
    }
    let reads = tool["annotations"]["readOnlyHint"] == true;
    let offered = json!({"name":known, "description":tool["description"].as_str().unwrap_or(""),
        "inputSchema":schema, "annotations":{"readOnlyHint":reads}});
    Some(Tool { name, offered })
}

/// `text` without the middle of a long one.
fn cut(text: String) -> String {
    if text.len() <= 2 * SHOWN {
        return text;
    }
    let start = &text[..text.floor_char_boundary(SHOWN)];
    let end = &text[text.ceil_char_boundary(text.len() - SHOWN)..];
    let out = text.len() - start.len() - end.len();
    format!("{start}\n[{out} bytes left out. Ask for less at once to see them.]\n{end}")
}

/// What the agent gets of `result`, a call's: its text in one part, then its images.
fn content(mut result: Value) -> Result<Vec<Value>> {
    let blocks = match result["content"].take() {
        Value::Array(blocks) => blocks,
        _ => Vec::new(),
    };
    let (images, others): (Vec<_>, Vec<_>) =
        (blocks.into_iter()).partition(|block| block["type"] == "image");
    let texts = others.iter().map(|block| {
        let (text, resource) = (&block["text"], &block["resource"]["text"]);
        match (block["type"].as_str(), text.as_str().or(resource.as_str())) {
            (Some("text" | "resource"), Some(text)) => text.into(),
            (Some("resource_link"), _) => format!("[Resource: {}]", block["uri"]),
            (kind, _) => format!("[Ox leaves out this {}]", kind.unwrap_or("part")),
        }
    });
    let mut text = texts.collect::<Vec<String>>().join("\n");
    if text.is_empty() && images.is_empty() {
        let structured = &result["structuredContent"];
        text = if structured.is_null() {
            "The tool returned nothing.".into()
        } else {
            structured.to_string()
        };
    }
    let text = cut(text);
    ensure!(result["isError"] != true, "{text}");
    let text = (!text.is_empty()).then(|| json!({"type":"text", "text":text}));
    Ok(text.into_iter().chain(images).collect())
}

/// One of the servers for an agent.
struct Server {
    name: String,
    process: Result<Process, String>,
    /// What it said of itself or why it didn't, once it was asked.
    listing: OnceLock<Result<Listing, String>>,
}

impl Server {
    fn listing(&self) -> Result<&Listing, &str> {
        let listing = self.listing.get_or_init(|| {
            let process = self.process.as_ref().map_err(Clone::clone)?;
            let listing = process.list(&self.name, Instant::now() + PATIENCE);
            listing.map_err(|error| process.explain(&error))
        });
        listing.as_ref().map_err(String::as_str)
    }
}

/// A call of a tool, on its way to its server.
pub struct Call<'a> {
    link: &'a Link,
    /// The tool's name for its server.
    name: &'a str,
}

/// A call its server has.
pub struct Called<'a> {
    link: &'a Link,
    serial: u64,
}

impl<'a> Call<'a> {
    /// Give the server the call with `arguments`. Returns how to cancel it, and its answer to come.
    pub fn send(&self, arguments: &Value) -> Result<(Called<'a>, Receiver<Value>)> {
        let params = json!({"name":self.name, "arguments":arguments});
        let (serial, answer) = self.link.request("tools/call", &params)?;
        let link = self.link;
        Ok((Called { link, serial }, answer))
    }
}

impl Called<'_> {
    /// Tell the server that no one waits for the call, and end the wait.
    pub fn cancel(&self) {
        let params = json!({"requestId":self.serial, "reason":"The user stopped the turn."});
        let cancel = json!({"jsonrpc":"2.0", "method":"notifications/cancelled", "params":params});
        let _ = self.link.send(&cancel);
        let mut waiting = self.link.waiting.lock().unwrap();
        waiting.answers.as_mut().map(|all| all.remove(&self.serial));
    }
}

/// What the agent gets of the `answer` to a call, once it comes.
pub fn answered(answer: &Receiver<Value>) -> Result<Vec<Value>> {
    content(result(
        answer.recv().context("the server ended or the turn did")?,
    )?)
}

/// The servers for one agent, each of which runs until [`stop`](Self::stop).
#[derive(Default)]
pub struct Servers(Vec<Server>);

impl Servers {
    /// Start `servers` in `directory`, finding programs in `path`.
    pub fn start(servers: &[McpServer], path: &OsStr, directory: &Path) -> Self {
        let servers = servers.iter().map(|server| Server {
            name: server.name.as_str().into(),
            process: Process::start(server, path, directory).map_err(|error| format!("{error:#}")),
            listing: OnceLock::new(),
        });
        Self(servers.collect())
    }

    /// Wait for each server to list its tools or fail to.
    fn wait(&self) {
        thread::scope(|scope| {
            for server in &self.0 {
                scope.spawn(|| server.listing().is_ok());
            }
        });
    }

    /// What the agent must know of the servers.
    pub fn instructions(&self) -> String {
        self.wait();
        let mut failed = String::new();
        let mut said = String::new();
        for server in &self.0 {
            let name = &server.name;
            match server.listing() {
                Err(error) => {
                    let _ = write!(
                        failed,
                        "\n\nThe user’s MCP server {name} didn’t start, so you don’t have its \
                            tools. If you need them, tell the user why: {error}"
                    );
                }
                Ok(Listing {
                    instructions: Some(text),
                    ..
                }) => {
                    let _ = write!(
                        said,
                        "\n\nThe MCP server {name}, whose tools begin with {name}__, says:\n{text}"
                    );
                }
                Ok(_) => {}
            }
        }
        // A harness can cut long instructions.
        failed + &said
    }

    /// The tools of every server that runs.
    pub fn tools(&self) -> Vec<Value> {
        self.wait();
        let listings = self.0.iter().filter_map(|server| server.listing().ok());
        let tools = listings.flat_map(|listing| &listing.tools);
        tools.map(|tool| tool.offered.clone()).collect()
    }

    /// A call of the tool that the agent knows by `name`, if a server's.
    pub fn call(&self, name: &str) -> Option<Result<Call<'_>>> {
        let (server, _) = name.split_once("__")?;
        let server = self.0.iter().find(|running| running.name == server)?;
        let call = || {
            let listing = server.listing().map_err(|error| anyhow!("{error}"))?;
            let mut tools = listing.tools.iter();
            let tool = tools.find(|tool| tool.offered["name"] == name);
            let tool = tool.with_context(|| format!("no tool {name}"))?;
            let process = server.process.as_ref().expect("a server that lists runs");
            Ok(Call {
                link: &process.link,
                name: &tool.name,
            })
        };
        Some(call())
    }

    /// End every server, which ends the waits for them.
    pub fn stop(&self) {
        end((self.0.iter()).filter_map(|server| server.process.as_ref().ok()));
    }
}

/// Check that `server` starts in `directory`, finding programs in `path`, and lists its tools.
pub fn check(server: &McpServer, path: &OsStr, directory: &Path) -> Result<()> {
    let process = Process::start(server, path, directory)?;
    let listing = process.list(server.name.as_str(), Instant::now() + FIRST_PATIENCE);
    end([&process].into_iter());
    match listing {
        Ok(_) => Ok(()),
        Err(error) => bail!("{}", process.explain(&error)),
    }
}

#[test]
fn a_tool_is_offered_as_every_provider_takes_it() {
    let tool = json!({"name":"files/read.all", "inputSchema":{"anyOf":[], "required":["path"]}});
    let Tool { name, offered } = offer("disk", tool).unwrap();
    assert_eq!(name, "files/read.all");
    assert_eq!(offered["name"], "disk__files_read_all");
    let schema = json!({"type":"object", "properties":{}, "required":["path"]});
    assert_eq!(offered["inputSchema"], schema);
    let long = offer("disk", json!({"name":"x".repeat(100)})).unwrap();
    assert_eq!(long.offered["name"].as_str().unwrap().len(), LONGEST_NAME);
}

#[test]
fn a_result_reaches_the_agent_as_one_text_and_its_images() {
    let image = json!({"type":"image", "data":"iVBORw0KGgo=", "mimeType":"image/png"});
    let both = json!({"content":[
        {"type":"text", "text":"one"},
        image,
        {"type":"resource", "resource":{"uri":"a:b", "text":"two"}},
    ]});
    let one = json!({"type":"text", "text":"one\ntwo"});
    assert_eq!(content(both).unwrap(), [one, image]);
    let text = |result| content(result).unwrap()[0]["text"].clone();
    assert_eq!(text(json!({"structuredContent":{"a":1}})), r#"{"a":1}"#);
    let long = "é".repeat(SHOWN + 1);
    let long = text(json!({"content":[{"type":"text", "text":long}]}));
    assert!(long.as_str().unwrap().contains("\n[2 bytes left out."));
    let failed = json!({"content":[{"type":"text", "text":"no"}], "isError":true});
    assert_eq!(content(failed).unwrap_err().to_string(), "no");
}
