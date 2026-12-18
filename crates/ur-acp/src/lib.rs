//! The Agent Client Protocol: the requests Ur sends an agent, the conversation changes
//! reported by its output and the models it offers.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use ur_harness::{Change, Item, Launch, Model, Models, Outcome, Phase, Settings, ToolStatus};

/// The protocol version Ur speaks.
const VERSION: u64 = 1;

// Tool results can carry base64 images.
const MAX_RECORD: usize = 64 << 20;

/// What a request Ur sent is for.
#[derive(Debug)]
enum Pending {
    Initialize,
    /// Starting or resuming the conversation.
    Session,
    /// Selecting a model, then this effort unless it is empty.
    Model(String),
    Effort,
    Prompt,
}

/// Live JSON-RPC state for one agent process.
#[derive(Debug, Default)]
pub struct Acp {
    line: Vec<u8>,
    serial: u64,
    directory: PathBuf,
    /// The conversation to resume, or the one the agent started.
    session: Option<String>,
    /// Settings to apply before startup ends.
    settings: Option<Settings>,
    pending: HashMap<u64, Pending>,
    /// The agent's configuration options, as it last reported them.
    options: Vec<Value>,
    /// Messages to write after the entire read.
    deferred: Vec<u8>,
    /// Steers to send, oldest first, each as a prompt once the one before ends.
    steers: VecDeque<String>,
    cancelled: bool,
    /// The text block the next chunk of the same kind extends, and whether it is a thought.
    text: Option<(usize, bool)>,
    calls: HashMap<String, usize>,
}

struct Record<'a> {
    items: &'a [Item],
    next: usize,
    changes: &'a mut Vec<Change>,
}

impl Record<'_> {
    fn add(&mut self, item: Item) -> usize {
        let position = self.next;
        self.next += 1;
        self.changes.push(Change::Add(item));
        position
    }
}

fn line(message: &Value) -> Vec<u8> {
    let mut line = message.to_string().into_bytes();
    line.push(b'\n');
    line
}

fn initialize() -> Value {
    json!({"jsonrpc":"2.0", "id":1, "method":"initialize",
        "params":{"protocolVersion":VERSION, "clientCapabilities":{}}})
}

/// Runs `command`, which names the program and its arguments, with `first` as its input.
///
/// # Panics
/// If `command` is empty.
fn launch(command: &[String], first: Vec<u8>) -> Launch {
    let (program, args) = command.split_first().expect("a command names its program");
    Launch {
        program: program.clone(),
        args: args.iter().map(OsString::from).collect(),
        env: Vec::new(),
        first,
    }
}

fn error_text(error: &Value) -> String {
    let message = error["message"].as_str().unwrap_or("The agent failed");
    match error["data"].as_str() {
        Some(data) => format!("{message}: {data}"),
        None => message.into(),
    }
}

/// The first select option of `category`.
fn option<'a>(options: &'a [Value], category: &str) -> Option<&'a Value> {
    options
        .iter()
        .find(|option| option["category"] == category && option["type"] == "select")
}

/// The values of a select option, each with the name of its group, if any.
fn choices(option: &Value) -> Vec<(&str, &Value)> {
    let mut choices = Vec::new();
    for entry in option["options"].as_array().into_iter().flatten() {
        match entry["options"].as_array() {
            Some(values) => {
                let group = entry["name"].as_str().unwrap_or_default();
                choices.extend(values.iter().map(|value| (group, value)));
            }
            None => choices.push(("", entry)),
        }
    }
    choices
}

/// The current model and effort, empty where the agent offers no choice.
fn settings(options: &[Value]) -> Settings {
    let current = |category| {
        option(options, category)
            .and_then(|option| option["currentValue"].as_str())
            .unwrap_or_default()
            .to_owned()
    };
    Settings {
        model: current("model"),
        effort: current("thought_level"),
    }
}

fn status(update: &Value) -> Result<Option<ToolStatus>> {
    Ok(Some(match update["status"].as_str() {
        None => return Ok(None),
        Some("pending") => ToolStatus::Pending,
        Some("in_progress") => ToolStatus::Running,
        Some("completed") => ToolStatus::Succeeded,
        Some("failed") => ToolStatus::Failed,
        Some(_) => bail!("unknown ACP tool status"),
    }))
}

/// A tool call's content as content blocks, keeping diffs and terminals as they are.
fn content(update: &Value) -> Option<Vec<Value>> {
    let blocks = update["content"].as_array()?;
    let block = |b: &Value| {
        if b["type"] == "content" {
            b["content"].clone()
        } else {
            b.clone()
        }
    };
    Some(blocks.iter().map(block).collect())
}

fn progress(ix: usize, update: &Value, out: &mut Record<'_>) -> Result<()> {
    let Item::Tool {
        status: now,
        result,
        ..
    } = &out.items[ix]
    else {
        unreachable!()
    };
    let content = content(update);
    match status(update)? {
        Some(done @ (ToolStatus::Succeeded | ToolStatus::Failed)) => {
            let content = content.unwrap_or_else(|| result.clone());
            out.changes.push(Change::ToolFinished(ix, done, content));
            return Ok(());
        }
        Some(ToolStatus::Running) if *now == ToolStatus::Pending => {
            out.changes.push(Change::ToolStarted(ix));
        }
        _ => {}
    }
    if let Some(content) = content {
        out.changes.push(Change::ToolProgress(ix, content));
    }
    Ok(())
}

impl Acp {
    /// Start the conversation of the agent `command` runs in `directory`, or resume
    /// `conversation`, then apply `settings` if given.
    ///
    /// # Panics
    /// If `command` is empty.
    #[must_use]
    pub fn start(
        command: &[String],
        conversation: Option<&str>,
        directory: &Path,
        settings: Option<&Settings>,
    ) -> (Self, Launch) {
        let mut pending = HashMap::new();
        pending.insert(1, Pending::Initialize);
        let acp = Self {
            serial: 1,
            directory: directory.into(),
            session: conversation.map(Into::into),
            settings: settings.cloned(),
            pending,
            ..Self::default()
        };
        (acp, launch(command, line(&initialize())))
    }

    fn request(&mut self, pending: Pending, method: &str, params: &Value) -> Vec<u8> {
        self.serial += 1;
        self.pending.insert(self.serial, pending);
        line(&json!({"jsonrpc":"2.0", "id":self.serial, "method":method, "params":params}))
    }

    /// Select `value` for the option of `category`, or ask for an option named after the
    /// category, which the agent refuses, if it offers none.
    fn select(&mut self, category: &str, value: &str, pending: Pending) -> Vec<u8> {
        let config = option(&self.options, category)
            .and_then(|option| option["id"].as_str())
            .unwrap_or(category)
            .to_owned();
        let params = json!({"sessionId":self.session, "configId":config, "value":value});
        self.request(pending, "session/set_config_option", &params)
    }

    /// Encode a change to `settings`. The agent reports [`Change::Configured`] once it
    /// applies or refuses them.
    pub fn configure(&mut self, settings: &Settings) -> Vec<u8> {
        self.select(
            "model",
            &settings.model,
            Pending::Model(settings.effort.clone()),
        )
    }

    /// Encode a prompt.
    pub fn prompt(&mut self, prompt: &str) -> Vec<u8> {
        self.cancelled = false;
        self.send(prompt)
    }

    fn send(&mut self, prompt: &str) -> Vec<u8> {
        let params = json!({"sessionId":self.session, "prompt":[{"type":"text", "text":prompt}]});
        self.request(Pending::Prompt, "session/prompt", &params)
    }

    /// Queue a steer, which ACP cannot add to a prompt in progress. Once the prompt ends
    /// its turn, the steer follows as a prompt of its own in the same work.
    pub fn steer(&mut self, steer: &str) {
        self.steers.push_back(steer.into());
    }

    /// Encode a cancellation, which also drops steers not yet sent.
    pub fn interrupt(&mut self) -> Vec<u8> {
        self.cancelled = true;
        line(&json!({"jsonrpc":"2.0", "method":"session/cancel",
            "params":{"sessionId":self.session}}))
    }

    /// Release, after an entire read, the messages the read made necessary.
    pub fn deferred(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.deferred)
    }

    /// Consume through the next LF, buffering any unfinished record.
    /// Apply the changes in order before feeding the next record.
    ///
    /// # Errors
    /// Oversized or invalid output stops decoding. Apply any preceding changes even on error.
    pub fn feed(
        &mut self,
        bytes: &mut &[u8],
        phase: Phase,
        items: &[Item],
        changes: &mut Vec<Change>,
    ) -> Result<()> {
        let len = bytes
            .iter()
            .position(|&b| b == b'\n')
            .map_or(bytes.len(), |i| i + 1);
        let (part, rest) = bytes.split_at(len);
        *bytes = rest;
        ensure!(len <= MAX_RECORD - self.line.len(), "ACP message too long");
        self.line.extend_from_slice(part);
        if part.ends_with(b"\n") {
            let mut line = std::mem::take(&mut self.line);
            let mut out = Record {
                items,
                next: items.len(),
                changes,
            };
            self.record(&line, phase, &mut out)?;
            line.clear();
            self.line = line;
        }
        Ok(())
    }

    fn record(&mut self, line: &[u8], phase: Phase, out: &mut Record<'_>) -> Result<()> {
        let message: Value = serde_json::from_slice(line).context("invalid ACP message")?;
        ensure!(message.is_object(), "invalid ACP message");
        match (message.get("id"), message["method"].as_str()) {
            (Some(id), Some(method)) => self.answer(id, method, &message["params"]),
            // A resumed conversation replays its history before startup ends.
            (None, Some("session/update")) if phase == Phase::Busy => {
                self.update(&message["params"]["update"], out)?;
            }
            (None, Some(_)) => {}
            (Some(id), None) => {
                if let Some(pending) = id.as_u64().and_then(|id| self.pending.remove(&id)) {
                    let result = match message.get("error") {
                        Some(error) => Err(error_text(error)),
                        None => Ok(&message["result"]),
                    };
                    self.reply(pending, result, phase, out)?;
                }
            }
            (None, None) => bail!("invalid ACP message"),
        }
        Ok(())
    }

    /// Answer a request from the agent.
    fn answer(&mut self, id: &Value, method: &str, params: &Value) {
        let response = if method == "session/request_permission" {
            // Ur runs agents without asking, as it runs Claude Code.
            let options = params["options"].as_array().map(Vec::as_slice);
            let allow = ["allow_once", "allow_always"].into_iter().find_map(|kind| {
                (options.unwrap_or_default().iter()).find(|option| option["kind"] == kind)
            });
            let outcome = match allow {
                Some(option) => json!({"outcome":"selected", "optionId":option["optionId"]}),
                None => json!({"outcome":"cancelled"}),
            };
            json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":outcome}})
        } else {
            json!({"jsonrpc":"2.0", "id":id,
                "error":{"code":-32601, "message":"Method not found"}})
        };
        self.deferred.extend(line(&response));
    }

    fn reply(
        &mut self,
        pending: Pending,
        result: Result<&Value, String>,
        phase: Phase,
        out: &mut Record<'_>,
    ) -> Result<()> {
        match pending {
            Pending::Initialize => {
                let result = result.map_err(anyhow::Error::msg)?;
                let version = &result["protocolVersion"];
                ensure!(
                    *version == VERSION,
                    "the agent speaks ACP version {version}"
                );
                let mut params = json!({"cwd":self.directory, "mcpServers":[]});
                let method = match &self.session {
                    Some(session) => {
                        ensure!(
                            result["agentCapabilities"]["loadSession"] == true,
                            "the agent can't resume conversations"
                        );
                        params["sessionId"] = session.as_str().into();
                        "session/load"
                    }
                    None => "session/new",
                };
                let request = self.request(Pending::Session, method, &params);
                self.deferred.extend(request);
            }
            Pending::Session => {
                let result = result.map_err(anyhow::Error::msg)?;
                if self.session.is_none() {
                    let session = result["sessionId"]
                        .as_str()
                        .context("missing ACP session ID")?;
                    self.session = Some(session.into());
                    out.changes.push(Change::Saved(session.into()));
                }
                if let Some(options) = result["configOptions"].as_array() {
                    self.options.clone_from(options);
                }
                match self.settings.take() {
                    Some(settings) => {
                        let request = self.configure(&settings);
                        self.deferred.extend(request);
                    }
                    None => out.changes.push(Change::Ready(settings(&self.options))),
                }
            }
            Pending::Model(effort) => {
                let result = result.map(|result| self.applied(result));
                if result.is_ok() && !effort.is_empty() {
                    let request = self.select("thought_level", &effort, Pending::Effort);
                    self.deferred.extend(request);
                } else {
                    self.configured(result, phase, out)?;
                }
            }
            Pending::Effort => {
                let result = result.map(|result| self.applied(result));
                self.configured(result, phase, out)?;
            }
            Pending::Prompt => self.end(result, out)?,
        }
        Ok(())
    }

    fn applied(&mut self, result: &Value) {
        if let Some(options) = result["configOptions"].as_array() {
            self.options.clone_from(options);
        }
    }

    /// End a configuration: during startup, startup itself.
    fn configured(
        &self,
        result: Result<(), String>,
        phase: Phase,
        out: &mut Record<'_>,
    ) -> Result<()> {
        if phase == Phase::Starting {
            result.map_err(anyhow::Error::msg)?;
            out.changes.push(Change::Ready(settings(&self.options)));
        } else {
            out.changes.push(Change::Configured(result));
        }
        Ok(())
    }

    /// End a prompt's turn, and the work unless a steer follows.
    fn end(&mut self, result: Result<&Value, String>, out: &mut Record<'_>) -> Result<()> {
        let outcome = match result {
            Err(error) => Outcome::Failed(error),
            Ok(result) => match result["stopReason"].as_str() {
                Some("end_turn") => Outcome::Completed,
                Some("cancelled") => Outcome::Interrupted,
                Some("max_tokens") => Outcome::Truncated,
                Some("max_turn_requests") => {
                    Outcome::Failed("The agent reached its limit of model requests".into())
                }
                Some("refusal") => Outcome::Failed("The agent refused".into()),
                _ => bail!("unexpected ACP stop reason"),
            },
        };
        if outcome == Outcome::Completed {
            self.close_text(out);
            if !self.cancelled
                && let Some(steer) = self.steers.pop_front()
            {
                out.changes.push(Change::Taken);
                let request = self.send(&steer);
                self.deferred.extend(request);
                return Ok(());
            }
        }
        self.steers.clear();
        self.text = None;
        self.calls.clear();
        out.changes.push(Change::Finish(outcome));
        Ok(())
    }

    fn update(&mut self, update: &Value, out: &mut Record<'_>) -> Result<()> {
        match update["sessionUpdate"].as_str() {
            Some(kind @ ("agent_message_chunk" | "agent_thought_chunk")) => {
                let content = &update["content"];
                if content["type"] == "text" {
                    let text = content["text"].as_str().context("invalid ACP text")?;
                    self.text(out, kind == "agent_thought_chunk", text);
                }
            }
            Some(kind @ ("tool_call" | "tool_call_update")) => {
                let id = update["toolCallId"]
                    .as_str()
                    .context("missing ACP tool call ID")?;
                if let Some(&ix) = self.calls.get(id) {
                    progress(ix, update, out)?;
                } else {
                    ensure!(kind == "tool_call", "unknown ACP tool call");
                    self.close_text(out);
                    let ix = out.add(Item::Tool {
                        name: update["title"]
                            .as_str()
                            .context("missing ACP tool title")?
                            .into(),
                        arguments: update["rawInput"].clone(),
                        status: status(update)?.unwrap_or(ToolStatus::Pending),
                        result: content(update).unwrap_or_default(),
                    });
                    self.calls.insert(id.into(), ix);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn text(&mut self, out: &mut Record<'_>, thinking: bool, text: &str) {
        if let Some((ix, kind)) = self.text
            && kind == thinking
        {
            out.changes.push(Change::Append(ix, text.into()));
            return;
        }
        self.close_text(out);
        let ix = out.add(Item::Text {
            text: text.into(),
            thinking,
            complete: false,
        });
        self.text = Some((ix, thinking));
    }

    fn close_text(&mut self, out: &mut Record<'_>) {
        if let Some((ix, _)) = self.text.take() {
            out.changes.push(Change::CompleteText(ix));
        }
    }
}

/// Asks the agent `command` runs for its models.
///
/// # Panics
/// If `command` is empty.
#[must_use]
pub fn discover(command: &[String]) -> Launch {
    launch(command, line(&initialize()))
}

struct Discovery<L, W> {
    lines: L,
    input: W,
    serial: u64,
}

impl<L: Iterator<Item = io::Result<String>>, W: Write> Discovery<L, W> {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value> {
        self.serial += 1;
        let request = json!({"jsonrpc":"2.0", "id":self.serial, "method":method, "params":params});
        self.input.write_all(&line(&request))?;
        self.reply(self.serial)
    }

    fn reply(&mut self, id: u64) -> Result<Value> {
        loop {
            let line = self
                .lines
                .next()
                .context("the agent exited before listing its models")??;
            let message: Value = serde_json::from_str(&line).context("invalid ACP message")?;
            if message["id"] == id && message.get("method").is_none() {
                if let Some(error) = message.get("error") {
                    bail!("{}", error_text(error));
                }
                return Ok(message["result"].clone());
            }
        }
    }

    fn select(&mut self, session: &Value, option: &Value, value: &Value) -> Result<Vec<Value>> {
        let params = json!({"sessionId":session, "configId":option["id"], "value":value});
        let result = self.call("session/set_config_option", &params)?;
        let options = result["configOptions"].as_array();
        Ok(options.context("missing ACP options")?.clone())
    }
}

/// The models and default settings of the agent [`discover`] runs, which it gives in a new
/// conversation in `directory`. Selecting each model there lists its efforts.
///
/// # Errors
/// Invalid output, a refused request, or output that ends first.
pub fn models(
    directory: &Path,
    lines: impl Iterator<Item = io::Result<String>>,
    input: impl Write,
) -> Result<Models> {
    let mut agent = Discovery {
        lines,
        input,
        serial: 1,
    };
    let version = agent.reply(1)?["protocolVersion"].clone();
    ensure!(version == VERSION, "the agent speaks ACP version {version}");
    let new = json!({"cwd":directory, "mcpServers":[]});
    let result = agent.call("session/new", &new)?;
    let session = &result["sessionId"];
    let options = result["configOptions"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let default = settings(&options);
    let Some(selector) = option(&options, "model") else {
        return Ok(Models {
            models: Vec::new(),
            default,
        });
    };
    let mut models = Vec::new();
    for (provider, choice) in choices(selector) {
        let value = &choice["value"];
        let selected = agent.select(session, selector, value)?;
        let efforts = option(&selected, "thought_level").map(choices);
        models.push(Model {
            id: value.as_str().context("invalid ACP model")?.into(),
            provider: provider.into(),
            name: choice["name"].as_str().context("invalid ACP model")?.into(),
            efforts: (efforts.into_iter().flatten())
                .map(|(_, effort)| effort["value"].as_str().map(String::from))
                .collect::<Option<_>>()
                .context("invalid ACP effort")?,
        });
    }
    // An agent may keep the last selection as its default for new conversations.
    let selected = agent.select(session, selector, &default.model.as_str().into())?;
    if let Some(level) = option(&selected, "thought_level")
        && !default.effort.is_empty()
    {
        agent.select(session, level, &default.effort.as_str().into())?;
    }
    Ok(Models { models, default })
}

#[test]
fn oversized_fragment_is_rejected_before_buffering() {
    let mut acp = Acp {
        line: vec![0; MAX_RECORD - 1],
        ..Acp::default()
    };
    acp.feed(&mut b"xx".as_slice(), Phase::Starting, &[], &mut Vec::new())
        .unwrap_err();
    assert_eq!(acp.line.len(), MAX_RECORD - 1);
}
