//! The Agent Client Protocol: the requests Ur sends an agent and the conversation changes
//! reported by its output.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use ur_harness::{
    Change, Choice, EFFORT, Item, Launch, Listed, MODEL, Model, Outcome, Phase, Setting,
    ToolServer, ToolStatus,
};

/// The protocol version Ur speaks.
const VERSION: u64 = 1;

// Tool results can carry base64 images.
const MAX_RECORD: usize = 64 << 20;

/// What a request Ur sent is for.
#[derive(Debug, Clone, Copy)]
enum Pending {
    Initialize,
    /// Starting or resuming the conversation.
    Session,
    Configure,
    Prompt,
}

/// Live JSON-RPC state for one agent process.
#[derive(Debug, Default)]
pub struct Acp {
    line: Vec<u8>,
    serial: u64,
    directory: PathBuf,
    /// The MCP servers the agent connects to, as ACP lists them.
    servers: Value,
    /// The conversation to resume, or the one the agent started.
    session: Option<String>,
    /// The agent's own ID for each setting it last reported, by Ur's.
    ids: HashMap<String, String>,
    pending: HashMap<u64, Pending>,
    /// Messages to write after the entire read.
    deferred: Vec<u8>,
    /// Steers to send, oldest first, each as a prompt once the one before ends.
    steers: VecDeque<(i64, String)>,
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

fn error_text(error: &Value) -> String {
    let message = error["message"].as_str().unwrap_or("The agent failed");
    match error["data"].as_str() {
        Some(data) => format!("{message}: {data}"),
        None => message.into(),
    }
}

/// The select options among the configuration `options`, except the mode, which sets how
/// the agent asks for permission, and the agent's own ID for each by Ur's. Agents name the
/// model's option and the effort's as they like. Grouped values are listed in their groups'
/// order.
fn settings(options: &Value) -> Result<(Vec<Setting>, HashMap<String, String>)> {
    let text = |value: &Value| {
        value
            .as_str()
            .map(String::from)
            .context("invalid ACP option")
    };
    let mut settings = Vec::new();
    let mut ids = HashMap::new();
    for option in options.as_array().context("missing ACP options")? {
        if option["type"] != "select" || option["category"] == "mode" {
            continue;
        }
        let mut choices = Vec::new();
        for entry in option["options"].as_array().context("invalid ACP option")? {
            let group = entry["options"].as_array();
            for value in group.map_or(std::slice::from_ref(entry), Vec::as_slice) {
                choices.push(Choice {
                    value: text(&value["value"])?,
                    name: text(&value["name"])?,
                });
            }
        }
        let own = text(&option["id"])?;
        let id = match option["category"].as_str() {
            Some("model") => MODEL.into(),
            Some("thought_level") => EFFORT.into(),
            _ => own.clone(),
        };
        let first = ids.insert(id.clone(), own).is_none();
        ensure!(first, "the agent has two settings for {id}");
        settings.push(Setting {
            id,
            name: text(&option["name"])?,
            value: text(&option["currentValue"])?,
            choices,
        });
    }
    Ok((settings, ids))
}

/// How to run the agent `command` runs, up to its first request, which has the ID 1.
fn launch(command: &[String]) -> Launch {
    let (program, args) = command.split_first().expect("a command names its program");
    Launch {
        program: program.clone(),
        args: args.iter().map(OsString::from).collect(),
        env: Vec::new(),
        file: None,
        first: line(&json!({"jsonrpc":"2.0", "id":1, "method":"initialize",
            "params":{"protocolVersion":VERSION, "clientCapabilities":{}}})),
    }
}

/// The agent's capabilities in its reply to `initialize`.
fn capabilities(result: &Value) -> Result<&Value> {
    let version = &result["protocolVersion"];
    ensure!(
        *version == VERSION,
        "the agent speaks ACP version {version}"
    );
    Ok(&result["agentCapabilities"])
}

fn started(result: &Value) -> Result<&str> {
    let session = result["sessionId"].as_str();
    session.context("missing ACP session ID")
}

/// The answer to a request from the agent.
fn answer(id: &Value, method: &str, params: &Value) -> Vec<u8> {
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
    line(&response)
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
    /// `conversation`. `tools` is its server of Ur's tools.
    ///
    /// # Panics
    /// If `command` is empty.
    #[must_use]
    pub fn start(
        command: &[String],
        conversation: Option<&str>,
        directory: &Path,
        tools: &ToolServer,
    ) -> (Self, Launch) {
        let mut pending = HashMap::new();
        pending.insert(1, Pending::Initialize);
        let acp = Self {
            serial: 1,
            directory: directory.into(),
            servers: json!([{"name":"ur", "command":tools.program, "args":tools.args, "env":[]}]),
            session: conversation.map(Into::into),
            pending,
            ..Self::default()
        };
        (acp, launch(command))
    }

    fn request(&mut self, pending: Pending, method: &str, params: &Value) -> Vec<u8> {
        self.serial += 1;
        self.pending.insert(self.serial, pending);
        line(&json!({"jsonrpc":"2.0", "id":self.serial, "method":method, "params":params}))
    }

    /// Encode a change of `setting` to `value`. The agent reports [`Change::Configured`]
    /// once it applies or refuses it.
    ///
    /// # Panics
    /// If the agent has not reported `setting`.
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        let id = &self.ids[setting];
        let params = json!({"sessionId":self.session, "configId":id, "value":value});
        self.request(Pending::Configure, "session/set_config_option", &params)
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

    /// Queue the steer `id`, which ACP cannot add to a prompt in progress. Once the prompt ends
    /// its turn, the steer follows as a prompt of its own in the same work.
    pub fn steer(&mut self, id: i64, steer: &str) {
        self.steers.push_back((id, steer.into()));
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
            (Some(id), Some(method)) => {
                self.deferred.extend(answer(id, method, &message["params"]));
            }
            (None, Some("session/update")) => {
                self.update(&message["params"]["update"], phase, out)?;
            }
            (None, Some(_)) => {}
            (Some(id), None) => {
                if let Some(pending) = id.as_u64().and_then(|id| self.pending.remove(&id)) {
                    let result = match message.get("error") {
                        Some(error) => Err(error_text(error)),
                        None => Ok(&message["result"]),
                    };
                    self.reply(pending, result, out)?;
                }
            }
            (None, None) => bail!("invalid ACP message"),
        }
        Ok(())
    }

    /// The settings among the configuration `options`, whose IDs it keeps.
    fn settings(&mut self, options: &Value) -> Result<Vec<Setting>> {
        let (settings, ids) = settings(options)?;
        self.ids = ids;
        Ok(settings)
    }

    fn reply(
        &mut self,
        pending: Pending,
        result: Result<&Value, String>,
        out: &mut Record<'_>,
    ) -> Result<()> {
        match pending {
            Pending::Initialize => {
                let result = result.map_err(anyhow::Error::msg)?;
                let capabilities = capabilities(result)?;
                let mut params = json!({"cwd":self.directory, "mcpServers":self.servers});
                let method = match &self.session {
                    Some(session) => {
                        ensure!(
                            capabilities["loadSession"] == true,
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
                    let session = started(result)?;
                    self.session = Some(session.into());
                    out.changes.push(Change::Saved(session.into()));
                }
                // An agent without options may omit them.
                let options = &result["configOptions"];
                let settings = if options.is_null() {
                    Vec::new()
                } else {
                    self.settings(options)?
                };
                out.changes.push(Change::Ready(settings));
            }
            Pending::Configure => match result {
                Ok(result) => {
                    let settings = self.settings(&result["configOptions"])?;
                    out.changes.push(Change::Settings(settings));
                    out.changes.push(Change::Configured(Ok(())));
                }
                Err(error) => out.changes.push(Change::Configured(Err(error))),
            },
            Pending::Prompt => self.end(result, out)?,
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
                && let Some((id, steer)) = self.steers.pop_front()
            {
                out.changes.push(Change::Taken(id));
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

    fn update(&mut self, update: &Value, phase: Phase, out: &mut Record<'_>) -> Result<()> {
        match update["sessionUpdate"].as_str() {
            Some("config_option_update") => {
                let settings = self.settings(&update["configOptions"])?;
                out.changes.push(Change::Settings(settings));
            }
            // A resumed conversation replays its history before startup ends.
            _ if phase != Phase::Busy => {}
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

/// What the last request of a [`Listing`] is for.
#[derive(Debug, Clone, Copy)]
enum Asked {
    Initialize,
    /// Starting a conversation.
    Session,
    /// Choosing the model at this position.
    Model(usize),
    /// Deleting the conversation.
    Delete,
}

/// An agent asked only for its models. ACP tells the efforts of a conversation's model alone, so
/// this chooses each model in turn in a conversation it then deletes, if the agent can.
#[derive(Debug)]
pub struct Listing {
    directory: PathBuf,
    serial: u64,
    asked: Asked,
    deletes: bool,
    session: String,
    /// The agent's own ID for its model setting.
    setting: String,
    /// The models, whose efforts are known up to the one asked for.
    models: Vec<Model>,
}

impl Listing {
    /// Ask the agent `command` runs for its models, with `directory` as the conversation's.
    ///
    /// # Panics
    /// If `command` is empty.
    #[must_use]
    pub fn start(command: &[String], directory: &Path) -> (Self, Launch) {
        let listing = Self {
            directory: directory.into(),
            serial: 1,
            asked: Asked::Initialize,
            deletes: false,
            session: String::new(),
            setting: String::new(),
            models: Vec::new(),
        };
        (listing, launch(command))
    }

    fn ask(&mut self, asked: Asked, method: &str, params: &Value) -> Listed {
        self.serial += 1;
        self.asked = asked;
        Listed::Write(line(
            &json!({"jsonrpc":"2.0", "id":self.serial, "method":method, "params":params}),
        ))
    }

    /// Ask for the efforts of the model at `position`, or finish after the last.
    fn choose(&mut self, position: usize) -> Listed {
        if let Some(model) = self.models.get(position) {
            let params = json!({"sessionId":self.session, "configId":self.setting,
                "value":model.id});
            self.ask(Asked::Model(position), "session/set_config_option", &params)
        } else if self.deletes {
            let params = json!({"sessionId":self.session});
            self.ask(Asked::Delete, "session/delete", &params)
        } else {
            Listed::Models(std::mem::take(&mut self.models))
        }
    }

    /// Read one line of the agent's output, and return what to do about it, if anything.
    ///
    /// # Errors
    /// Invalid output or a refusal.
    pub fn read(&mut self, line: &str) -> Result<Option<Listed>> {
        let message: Value = serde_json::from_str(line).context("invalid ACP message")?;
        if let Some(method) = message["method"].as_str() {
            let request = message.get("id");
            return Ok(request.map(|id| Listed::Write(answer(id, method, &message["params"]))));
        }
        ensure!(message["id"] == self.serial, "unexpected ACP reply");
        if let Some(error) = message.get("error") {
            bail!(error_text(error));
        }
        let result = &message["result"];
        Ok(Some(match self.asked {
            Asked::Initialize => {
                let delete = &capabilities(result)?["sessionCapabilities"]["delete"];
                self.deletes = !delete.is_null();
                let params = json!({"cwd":self.directory, "mcpServers":[]});
                self.ask(Asked::Session, "session/new", &params)
            }
            Asked::Session => {
                self.session = started(result)?.into();
                // An agent without options may omit them.
                if !result["configOptions"].is_null() {
                    let (settings, mut ids) = settings(&result["configOptions"])?;
                    self.setting = ids.remove(MODEL).unwrap_or_default();
                    let models = settings.into_iter().filter(|setting| setting.id == MODEL);
                    let model = |choice: Choice| Model {
                        id: choice.value,
                        name: choice.name,
                        efforts: Vec::new(),
                    };
                    self.models = models.flat_map(|s| s.choices).map(model).collect();
                }
                self.choose(0)
            }
            Asked::Model(position) => {
                let (settings, _) = settings(&result["configOptions"])?;
                let model = &mut self.models[position];
                let chosen = (settings.iter()).any(|s| s.id == MODEL && s.value == model.id);
                ensure!(chosen, "the agent didn't change its model to {}", model.id);
                let effort = settings.into_iter().find(|setting| setting.id == EFFORT);
                model.efforts = effort.map_or_else(Vec::new, |s| s.choices);
                self.choose(position + 1)
            }
            Asked::Delete => Listed::Models(std::mem::take(&mut self.models)),
        }))
    }
}

#[test]
fn a_model_gets_only_the_efforts_reported_on_it() {
    let options = |model: &str| {
        json!([{"id":"m", "name":"Model", "category":"model", "type":"select",
            "currentValue":model, "options":[{"value":"a", "name":"A"}, {"value":"b", "name":"B"}]}])
    };
    let (mut listing, _) = Listing::start(&["agent".into()], Path::new("/home"));
    let mut read = |id: u64, result: Value| {
        listing.read(&json!({"jsonrpc":"2.0", "id":id, "result":result}).to_string())
    };
    read(
        1,
        json!({"protocolVersion":VERSION, "agentCapabilities":{}}),
    )
    .unwrap();
    read(2, json!({"sessionId":"s", "configOptions":options("a")})).unwrap();
    read(3, json!({"configOptions":options("a")})).unwrap();
    // It stays on A when asked for B.
    let error = read(4, json!({"configOptions":options("a")})).unwrap_err();
    assert_eq!(error.to_string(), "the agent didn't change its model to b");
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
