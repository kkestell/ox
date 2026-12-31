//! The user's own MCP servers: running them, and offering agents their tools.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, ensure};
use futures_util::future;
use ox_protocol::McpServer;
use ox_shell::SHOWN;
use rmcp::model::{
    self, CallToolRequestParams, CallToolResult, ClientCapabilities, ClientConfig, ContentBlock,
    EmbeddedResource, Implementation, JsonObject, ResourceContents, ToolAnnotations,
};
use rmcp::service::{ClientInitializeError, RunningService};
use rmcp::{RoleClient, ServiceExt};
use rustix::process::{Pid, Signal, kill_process_group, test_kill_process_group};
use serde_json::json;
use tokio::process::{ChildStdin, ChildStdout};
use tokio::time;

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

/// A tool of a server that runs.
pub struct Tool {
    /// The tool as agents get it.
    pub offered: model::Tool,
    /// The tool's name for its server.
    name: String,
    server: Arc<Client>,
}

type Client = RunningService<RoleClient, ClientConfig>;

/// What a server said of itself.
struct Listing {
    tools: Vec<Tool>,
    instructions: Option<String>,
}

/// A server's process group.
struct Process {
    leader: Mutex<Child>,
    group: Pid,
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
        let mut errors = leader.stderr.take().expect("spawned with piped stderr");
        let stderr = Arc::<Mutex<Vec<u8>>>::default();
        let tail = Arc::clone(&stderr);
        thread::spawn(move || {
            let mut bytes = [0; STDERR_TAIL];
            while let Ok(n @ 1..) = errors.read(&mut bytes) {
                let mut tail = tail.lock().unwrap();
                tail.extend_from_slice(&bytes[..n]);
                let extra = tail.len().saturating_sub(STDERR_TAIL);
                tail.drain(..extra);
            }
        });
        Ok(Self {
            group: Pid::from_child(&leader),
            leader: Mutex::new(leader),
            stderr,
        })
    }

    /// Have the server introduce itself and list its tools as those of `name`, within `patience`.
    /// It can be asked once.
    async fn list(&self, name: &str, patience: Duration) -> Result<Listing, String> {
        let listing = time::timeout(patience, self.ask(name)).await;
        let listing = listing.unwrap_or_else(|_| Err(anyhow!("it took too long to answer")));
        listing.map_err(|error| self.explain(&error))
    }

    async fn ask(&self, name: &str) -> Result<Listing> {
        let (output, input) = {
            let mut leader = self.leader.lock().unwrap();
            let output = leader.stdout.take().expect("spawned with piped stdout");
            let input = leader.stdin.take().expect("spawned with piped stdin");
            (ChildStdout::from_std(output)?, ChildStdin::from_std(input)?)
        };
        let ox = Implementation::new("ox", env!("CARGO_PKG_VERSION"));
        let client = ClientConfig::new(ClientCapabilities::default(), ox);
        let server = client.serve((output, input)).await;
        let server = Arc::new(server.map_err(|error| match error {
            ClientInitializeError::ConnectionClosed(_) => anyhow!("it exited"),
            error => error.into(),
        })?);
        // Providers refuse two tools of one name.
        let mut names = HashSet::new();
        let tools = server.list_all_tools().await?.into_iter().map(|tool| Tool {
            name: tool.name.to_string(),
            offered: offer(name, tool),
            server: Arc::clone(&server),
        });
        Ok(Listing {
            tools: tools
                .filter(|tool| names.insert(tool.offered.name.clone()))
                .collect(),
            instructions: server
                .peer_info()
                .and_then(|info| info.instructions.clone()),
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

/// `tool` of the server `server` as agents get it.
fn offer(server: &str, tool: model::Tool) -> model::Tool {
    let allowed = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    let known: String = format!("{server}__{}", tool.name)
        .chars()
        .map(|c| if allowed(c) { c } else { '_' })
        .take(LONGEST_NAME)
        .collect();
    // Providers refuse every request with a schema that isn't of an object with properties, or that
    // combines others at the top. The server checks the arguments itself.
    let mut schema = Arc::unwrap_or_clone(tool.input_schema);
    schema.insert("type".into(), "object".into());
    schema.entry("properties").or_insert_with(|| json!({}));
    for combined in ["oneOf", "anyOf", "allOf", "not", "enum"] {
        schema.remove(combined);
    }
    let reads = tool.annotations.and_then(|hints| hints.read_only_hint);
    model::Tool::new(known, tool.description.unwrap_or_default(), schema)
        .with_annotations(ToolAnnotations::new().read_only(reads == Some(true)))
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
fn content(result: CallToolResult) -> Result<Vec<ContentBlock>> {
    let mut texts = Vec::new();
    let mut images = Vec::new();
    for block in result.content {
        match block {
            ContentBlock::Image(_) => images.push(block),
            ContentBlock::Text(part) => texts.push(part.text),
            ContentBlock::Resource(EmbeddedResource {
                resource: ResourceContents::TextResourceContents { text, .. },
                ..
            }) => texts.push(text),
            ContentBlock::ResourceLink(link) => texts.push(format!("[Resource: {}]", link.uri)),
            ContentBlock::Audio(_) => texts.push("[Ox leaves out this audio]".into()),
            _ => texts.push("[Ox leaves out this resource]".into()),
        }
    }
    let mut text = texts.join("\n");
    if text.is_empty() && images.is_empty() {
        text = (result.structured_content).map_or_else(
            || "The tool returned nothing.".into(),
            |structured| structured.to_string(),
        );
    }
    let text = cut(text);
    ensure!(result.is_error != Some(true), "{text}");
    let text = (!text.is_empty()).then(|| ContentBlock::text(text));
    Ok(text.into_iter().chain(images).collect())
}

impl Tool {
    /// Have the server carry out a call with `arguments`, and tell it if this is dropped first.
    pub async fn call(&self, arguments: JsonObject) -> Result<Vec<ContentBlock>> {
        let call = CallToolRequestParams::new(self.name.clone()).with_arguments(arguments);
        content(self.server.call_tool(call).await?)
    }
}

/// One of the servers for an agent.
struct Server {
    name: String,
    process: Result<Process, String>,
}

/// The servers for one agent, each of which runs until [`stop`](Self::stop).
#[derive(Clone)]
pub struct Servers(Arc<[Server]>);

impl Servers {
    /// Start `servers` in `directory`, finding programs in `path`.
    pub fn start(servers: &[McpServer], path: &OsStr, directory: &Path) -> Self {
        let servers = servers.iter().map(|server| Server {
            name: server.name.as_str().into(),
            process: Process::start(server, path, directory).map_err(|error| format!("{error:#}")),
        });
        Self(servers.collect())
    }

    /// Wait for each server to list its tools or fail to. Gives what the agent must know of the
    /// servers, and the tools of those that run. They can be asked once.
    pub async fn list(&self) -> (String, Vec<Tool>) {
        let listings = future::join_all(self.0.iter().map(async |server| {
            let process = server.process.as_ref().map_err(Clone::clone)?;
            process.list(&server.name, PATIENCE).await
        }));
        let mut failed = String::new();
        let mut said = String::new();
        let mut tools = Vec::new();
        for (Server { name, .. }, listing) in self.0.iter().zip(listings.await) {
            match listing {
                Err(error) => {
                    let _ = write!(
                        failed,
                        "\n\nThe user’s MCP server {name} didn’t start, so you don’t have its \
                            tools. If you need them, tell the user why: {error}"
                    );
                }
                Ok(listing) => {
                    if let Some(text) = listing.instructions {
                        let _ = write!(
                            said,
                            "\n\nThe MCP server {name}, whose tools begin with {name}__, \
                                says:\n{text}"
                        );
                    }
                    tools.extend(listing.tools);
                }
            }
        }
        // A harness can cut long instructions.
        (failed + &said, tools)
    }

    /// End every server, which ends the calls they have.
    pub fn stop(&self) {
        end((self.0.iter()).filter_map(|server| server.process.as_ref().ok()));
    }
}

/// Check that `server` starts in `directory`, finding programs in `path`, and lists its tools.
pub fn check(server: &McpServer, path: &OsStr, directory: &Path) -> Result<()> {
    let process = Process::start(server, path, directory)?;
    let listing = super::runtime()?.block_on(process.list(server.name.as_str(), FIRST_PATIENCE));
    end([&process].into_iter());
    listing.map(drop).map_err(anyhow::Error::msg)
}

#[test]
fn a_tool_is_offered_as_every_provider_takes_it() {
    let tool = |name: &str, schema| model::Tool::new(name.to_owned(), "", model::object(schema));
    let schema = json!({"anyOf":[], "required":["path"]});
    let offered = offer("disk", tool("files/read.all", schema));
    assert_eq!(offered.name, "disk__files_read_all");
    let schema = json!({"type":"object", "properties":{}, "required":["path"]});
    assert_eq!(offered.schema_as_json_value(), schema);
    let long = offer("disk", tool(&"x".repeat(100), json!({})));
    assert_eq!(long.name.len(), LONGEST_NAME);
}

#[test]
fn a_result_reaches_the_agent_as_one_text_and_its_images() {
    let content = |result| content(serde_json::from_value(result).unwrap());
    let image = json!({"type":"image", "data":"iVBORw0KGgo=", "mimeType":"image/png"});
    let both = json!({"content":[
        {"type":"text", "text":"one"},
        image,
        {"type":"resource", "resource":{"uri":"a:b", "text":"two"}},
    ]});
    let one = json!({"type":"text", "text":"one\ntwo"});
    assert_eq!(json!(content(both).unwrap()), json!([one, image]));
    let text = |result| content(result).unwrap()[0].as_text().unwrap().text.clone();
    assert_eq!(text(json!({"structuredContent":{"a":1}})), r#"{"a":1}"#);
    let long = "é".repeat(SHOWN + 1);
    let long = text(json!({"content":[{"type":"text", "text":long}]}));
    assert!(long.contains("\n[2 bytes left out."));
    let failed = json!({"content":[{"type":"text", "text":"no"}], "isError":true});
    assert_eq!(content(failed).unwrap_err().to_string(), "no");
}
