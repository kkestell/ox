//! Ox's tools, which a child process serves over MCP.

use std::collections::HashSet;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;

use anyhow::{Context, Result};
use rmcp::model::{
    CallToolRequestParams, CallToolResult, ClientCapabilities, ClientConfig, ContentBlock,
    Implementation, JsonObject, MetaObject, Tool,
};
use rmcp::{Peer, RoleClient, ServiceError, ServiceExt};
use serde_json::{Value, json};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::runtime::{Builder, Runtime};
use tokio::task::JoinSet;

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

type Ended = Arc<dyn Fn(Option<Called>) + Send + Sync>;

/// The tool server.
pub struct Tools {
    server: Child,
    peer: Peer<RoleClient>,
    ended: Ended,
    /// The number of the last call.
    serial: u64,
    /// The calls under way, each of which the server hears is cancelled if it is dropped.
    calls: JoinSet<()>,
    /// The tools, as requests to a model name them.
    pub list: Vec<Value>,
    /// The names of those that change nothing, so they can run side by side.
    reading: HashSet<String>,
    /// What the model must know to use them.
    pub instructions: String,
    runtime: Runtime,
}

impl Tools {
    /// Start the server `program`. `ended` gets each call's end, and nothing once the server is
    /// gone.
    pub fn start(
        program: &Path,
        args: &[String],
        ended: impl Fn(Option<Called>) + Send + Sync + 'static,
    ) -> Result<Self> {
        let mut server = (Command::new(program).args(args))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .context("starting the tool server")?;
        let input = server.stdin.take().expect("spawned with piped stdin");
        let output = server.stdout.take().expect("spawned with piped stdout");
        let runtime = Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()?;
        let ox = Implementation::new("ox", env!("CARGO_PKG_VERSION"));
        let client = ClientConfig::new(ClientCapabilities::default(), ox);
        let (client, tools) = runtime.block_on(async {
            let pipes = (ChildStdout::from_std(output)?, ChildStdin::from_std(input)?);
            let client = client.serve(pipes).await?;
            let tools = client.list_all_tools().await?;
            anyhow::Ok((client, tools))
        })?;
        let hello = client.peer_info().context("the tool server said nothing")?;
        let reads = |tool: &&Tool| {
            let hints = tool.annotations.as_ref();
            hints.is_some_and(|hints| hints.read_only_hint == Some(true))
        };
        let list = tools.iter().map(|tool| {
            json!({"type":"function", "name":tool.name, "description":tool.description,
                "parameters":tool.input_schema, "strict":false})
        });
        let ended: Ended = Arc::new(ended);
        let tools = Self {
            server,
            peer: client.peer().clone(),
            ended: Arc::clone(&ended),
            serial: 0,
            calls: JoinSet::new(),
            reading: (tools.iter().filter(reads))
                .map(|tool| tool.name.to_string())
                .collect(),
            list: list.collect(),
            instructions: hello.instructions.clone().unwrap_or_default(),
            runtime,
        };
        tools.runtime.spawn(async move {
            let _ = client.waiting().await;
            ended(None);
        });
        Ok(tools)
    }

    /// Whether the tool `name` changes nothing.
    pub fn reads(&self, name: &str) -> bool {
        self.reading.contains(name)
    }

    /// Begin the call `id` of the tool `name`. Gives its number.
    pub fn call(&mut self, id: &str, name: &str, arguments: JsonObject) -> u64 {
        self.serial += 1;
        let serial = self.serial;
        let mut call = CallToolRequestParams::new(name.to_owned()).with_arguments(arguments);
        let id = MetaObject(JsonObject::from_iter([(CALL_ID.into(), id.into())]));
        call.meta = Some(id.into());
        let (peer, ended) = (self.peer.clone(), Arc::clone(&self.ended));
        let call = async move {
            match peer.call_tool(call).await {
                // Told of once, for all calls.
                Err(ServiceError::TransportClosed) => {}
                answer => ended(Some(called(serial, answer))),
            }
        };
        // Forgets the calls that ended.
        while self.calls.try_join_next().is_some() {}
        self.calls.spawn_on(call, self.runtime.handle());
        serial
    }

    /// Tell the server that no one waits for the calls under way.
    pub fn cancel(&mut self) {
        self.calls.abort_all();
    }
}

impl Drop for Tools {
    fn drop(&mut self) {
        let _ = self.server.kill();
        let _ = self.server.wait();
    }
}

fn called(serial: u64, answer: Result<CallToolResult, ServiceError>) -> Called {
    let mut called = Called {
        serial,
        text: String::new(),
        images: Vec::new(),
        failed: true,
    };
    match answer {
        Ok(result) => {
            called.failed = result.is_error == Some(true);
            let mut texts = Vec::new();
            for block in result.content {
                match block {
                    ContentBlock::Text(part) => texts.push(part.text),
                    ContentBlock::Image(image) => {
                        // Ox gives only images of the types it knows.
                        if let Ok(media_type) = serde_json::from_value(image.mime_type.into()) {
                            called.images.push(Picture {
                                media_type,
                                base64: image.data,
                            });
                        }
                    }
                    _ => {}
                }
            }
            called.text = texts.join("\n");
        }
        Err(error) => called.text = error.to_string(),
    }
    called
}
