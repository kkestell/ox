//! Pi's RPC commands and the conversation changes reported by its output.

use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::env;
use std::ffi::OsString;
use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use ur_harness::{
    Change, Choice, ImageData, Item, Launch, MODEL, Model, Outcome, Phase, Setting, ToolServer,
    ToolStatus, Usage, UsageLimit, tool_name,
};

/// Ur's ID for Pi, also the name of its directory.
pub const ID: &str = "pi";

/// Name to show.
pub const NAME: &str = "Pi";

/// Executable to find on the search path.
pub const PROGRAM: &str = "pi";

/// Launch arguments over RPC, before those that name Ur's extension and the conversation. They
/// leave Pi no tools but Ur's.
const ARGS: &[&str] = &[
    "--mode",
    "rpc",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--tools",
    "mcp__ur__*",
    "--extension",
    "builtin:mcp",
    "--extension",
];

// Pi repeats the entire run in one agent_end record.
const MAX_RECORD: usize = 64 << 20;

/// Launch arguments over RPC to ask Pi for its models, without tools or a conversation.
const LISTING_ARGS: &[&str] = &[
    "--mode",
    "rpc",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-mcp",
    "--no-tools",
    "--no-session",
];

/// Live RPC state for one Pi process.
#[derive(Debug, Default)]
pub struct Pi {
    line: Vec<u8>,
    serial: u64,
    /// The model and thinking level Pi last reported.
    applied: Option<(String, String)>,
    /// The models Pi offers, with IDs of the form `provider/id`.
    models: Option<Vec<Model>>,
    prompt: Option<String>,
    /// Whether Pi has yet to echo the prompt as a user message.
    echo: bool,
    /// IDs of steer commands Pi has not answered.
    steering: Vec<String>,
    /// IDs of steers Pi has not taken, oldest first. Pi takes them in order and doesn't say
    /// which it took.
    steers: VecDeque<i64>,
    abort: Abort,
    /// ID of the configuration command Pi has not answered.
    configure: Option<String>,
    /// ID of the request for the settings a configuration left.
    reread: Option<String>,
    /// A command to write after the entire read.
    deferred: Vec<u8>,
    run: Run,
    outcome: Option<Outcome>,
    blocks: HashMap<usize, usize>,
    split: HashMap<usize, String>,
    calls: HashMap<String, usize>,
}

#[derive(Debug, Default, PartialEq)]
enum Run {
    #[default]
    Idle,
    Active,
    Settled,
}

#[derive(Debug, Default)]
enum Abort {
    #[default]
    None,
    Deferred,
    Sent(String),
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

fn write(command: &Value) -> Vec<u8> {
    let mut line = command.to_string().into_bytes();
    line.push(b'\n');
    line
}

/// The command `id` that gives Pi `message` and its images.
fn prompt(id: &str, message: &str, images: &[ImageData]) -> Value {
    let mut command = json!({"id":id, "type":"prompt", "message":message});
    if !images.is_empty() {
        command["images"] = (images.iter())
            .map(|image| json!({"type":"image", "mimeType":image.media_type, "data":image.base64}))
            .collect();
    }
    command
}

/// Why Pi can't run: it is logged in to no provider and configured with no model.
const NO_MODEL: &str = "Pi has no model";

/// The model, as `provider/id`, and thinking level in a `get_state` reply.
fn applied(state: &Value) -> Result<(String, String)> {
    let available = |key| {
        state["model"][key]
            .as_str()
            .filter(|v| !v.is_empty() && *v != "unknown")
            .context(NO_MODEL)
    };
    let level = state["thinkingLevel"].as_str().unwrap_or_default();
    Ok((
        format!("{}/{}", available("provider")?, available("id")?),
        level.into(),
    ))
}

/// The models in a `get_available_models` reply.
fn models(reply: &Value) -> Result<Vec<Model>> {
    let listed = reply["models"].as_array().context("missing Pi models")?;
    let mut models = (listed.iter().map(model)).collect::<Result<Vec<_>>>()?;
    let names: Vec<_> = models.iter().map(|model| model.name.clone()).collect();
    for (model, entry) in models.iter_mut().zip(listed) {
        // Providers can offer the same model.
        if names.iter().filter(|name| **name == model.name).count() > 1 {
            let provider = entry["provider"].as_str().unwrap_or_default();
            model.name = format!("{} · {provider}", model.name);
        }
    }
    Ok(models)
}

/// A model Pi lists, with the thinking levels Pi's `getSupportedThinkingLevels` gives it.
fn model(model: &Value) -> Result<Model> {
    let field = |key| model[key].as_str().context("invalid Pi model");
    let (provider, id) = (field("provider")?, field("id")?);
    // Each level not mapped to null, and xhigh and max only when mapped.
    let map = &model["thinkingLevelMap"];
    let levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|level| match map.get(level) {
            Some(mapped) => !mapped.is_null(),
            None => !matches!(*level, "xhigh" | "max"),
        });
    Ok(Model {
        id: format!("{provider}/{id}"),
        name: field("name").unwrap_or(id).into(),
        efforts: if model["reasoning"] == true {
            levels.map(Choice::effort).collect()
        } else {
            Vec::new()
        },
    })
}

/// Seconds Pi waits for a tool: a week, as a call can wait for the user.
const TOOL_TIMEOUT: u32 = 7 * 24 * 60 * 60;

/// The argument that carries a call's ID to Ur's tool server. Neither the model nor the
/// conversation gets it.
const CALL_ID: &str = "ur_call_id";

/// The part of Ur's extension that reports [`UsageStatus`].
const USAGE: &str = include_str!("usage.js");

/// A Pi extension that gives the model the tools of `tools` and its instructions, which Pi
/// leaves out for a server whose tools it declares to the model, gives the server the ID of
/// each call, and reports how much of the model's subscription is used.
fn extension(tools: &ToolServer, skills: Option<&str>) -> String {
    let server = json!({"command":tools.program, "args":tools.args, "exposure":"direct",
        "timeout":TOOL_TIMEOUT});
    let instructions = [Some(&*tools.instructions), skills];
    let instructions = json!(
        instructions
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n\n")
    );
    format!(
        r#"{USAGE}
export default (pi) => {{
  reportUsage(pi);
  pi.registerMcpServer("ur", {server});
  pi.on("before_agent_start", (event) => {{
    event.systemPromptOptions.sections.ur = {instructions};
  }});
  pi.on("tool_call", (event) => {{
    event.input.{CALL_ID} = event.toolCallId;
  }});
}};
"#
    )
}

/// Take the ID of the call that Pi makes with the MCP request `params` out of its arguments, if
/// Pi made them.
pub fn take_call_id(params: &mut Value) -> Option<String> {
    let arguments = params.get_mut("arguments")?.as_object_mut()?;
    match arguments.remove(CALL_ID)? {
        Value::String(id) => Some(id),
        _ => None,
    }
}

/// The variables to launch Pi with, so it keeps its files in `home` and ignores the user's Pi
/// configuration and the inherited `PI_*` variables.
fn environment(home: &Path) -> Vec<(OsString, Option<OsString>)> {
    env::vars_os()
        .map(|(key, _)| key)
        .filter(|key| key.to_str().is_some_and(|k| k.starts_with("PI_")))
        .map(|key| (key, None))
        .chain([("PI_CODING_AGENT_DIR".into(), Some(home.into()))])
        .collect()
}

/// How to ask Pi, with its files in `home`, for its models. [`listed`] reads the answer.
#[must_use]
pub fn list_models(home: &Path) -> Launch {
    Launch {
        program: PROGRAM.into(),
        args: LISTING_ARGS.iter().map(OsString::from).collect(),
        env: environment(home),
        file: None,
        first: write(&json!({"id":"models", "type":"get_available_models"})),
    }
}

/// The models Pi offers, if `line` of its output has them.
///
/// # Errors
/// Invalid output, a refusal, or no model to offer.
pub fn listed(line: &str) -> Result<Option<Vec<Model>>> {
    let event: Event = serde_json::from_str(line).context("invalid Pi record")?;
    if event.r#type != "response" {
        return Ok(None);
    }
    let reply: Reply = serde_json::from_str(line)?;
    ensure!(
        reply.success,
        "Pi didn't list its models: {}",
        reply.error.unwrap_or_default()
    );
    let models = models(&reply.data)?;
    ensure!(!models.is_empty(), NO_MODEL);
    Ok(Some(models))
}

/// The usage in a status of Ur's extension, or why it has none.
fn usage(status: &str) -> Result<Usage, String> {
    match serde_json::from_str(status) {
        Ok(UsageStatus::Read { models, limits }) => Ok(Usage {
            harness: ID.into(),
            models,
            limits,
        }),
        Ok(UsageStatus::Failed { error }) => Err(error),
        Err(_) => Err(format!("invalid Pi usage {status}")),
    }
}

impl Pi {
    /// Start or resume the conversation of `session`. `tools` is its server of Ur's tools.
    ///
    /// Pi keeps its settings, logins, models and conversations in `home`, a directory of its
    /// own.
    #[must_use]
    pub fn start(
        session: i64,
        home: &Path,
        tools: &ToolServer,
        skills: Option<&str>,
    ) -> (Self, Launch) {
        let mut first = write(&json!({"id":"1", "type":"get_state"}));
        first.extend(write(
            &json!({"id":"models", "type":"get_available_models"}),
        ));
        let pi = Self {
            serial: 1,
            ..Self::default()
        };
        let sessions = home.join("sessions");
        let file = sessions.join(format!("{session}.jsonl"));
        let ur = sessions.join(format!("{session}.js"));
        let launch = Launch {
            program: PROGRAM.into(),
            args: (ARGS.iter().map(OsString::from))
                .chain([ur.clone().into(), "--session".into(), file.into()])
                .collect(),
            env: environment(home),
            file: Some((ur, extension(tools, skills))),
            first,
        };
        (pi, launch)
    }

    /// The model and, if it reasons, the thinking level, as Pi last reported them.
    fn settings(&self) -> Vec<Setting> {
        let (model, level) = self.applied.clone().expect("reported at startup");
        Setting::on_model(self.models.as_deref().unwrap_or_default(), model, level)
    }

    /// Encode a change of `setting`, the model or the effort, to `value`. Pi chooses the
    /// effort of a new model. Pi reports [`Change::Configured`] once it applies or refuses
    /// the change.
    ///
    /// # Panics
    /// If a model ID does not name a provider, as `provider/id`.
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        self.serial += 1;
        let id = self.serial.to_string();
        let command = if setting == MODEL {
            let (provider, model) = value.split_once('/').expect("Pi model IDs name a provider");
            json!({"id":id, "type":"set_model", "provider":provider, "modelId":model})
        } else {
            json!({"id":id, "type":"set_thinking_level", "level":value})
        };
        self.configure = Some(id);
        write(&command)
    }

    /// Encode a prompt with its images and remember the reply to expect.
    pub fn prompt(&mut self, text: &str, images: &[ImageData]) -> Vec<u8> {
        self.serial += 1;
        let id = self.serial.to_string();
        let command = prompt(&id, text, images);
        self.prompt = Some(id);
        self.echo = true;
        write(&command)
    }

    /// Encode the steer `id` with its images, which Pi queues during a run and which starts a run
    /// when Pi is idle.
    pub fn steer(&mut self, id: i64, steer: &str, images: &[ImageData]) -> Vec<u8> {
        self.serial += 1;
        let serial = self.serial.to_string();
        let mut command = prompt(&serial, steer, images);
        command["streamingBehavior"] = "steer".into();
        self.steering.push(serial);
        self.steers.push_back(id);
        write(&command)
    }

    /// Encode an abort that also drops steers not yet taken, or defer it until Pi starts
    /// the run.
    pub fn interrupt(&mut self) -> Vec<u8> {
        if self.run != Run::Active {
            self.abort = Abort::Deferred;
            return Vec::new();
        }
        // A plain abort leaves queued steers to the aborted run or the next one.
        self.serial += 2;
        let clear = (self.serial - 1).to_string();
        let id = self.serial.to_string();
        let mut command = write(&json!({"id":clear, "type":"clear_queue"}));
        command.extend(write(&json!({"id":id, "type":"abort"})));
        self.abort = Abort::Sent(id);
        command
    }

    /// Release, after an entire read, the command the read made necessary and a pending
    /// interrupt if the run is active.
    pub fn deferred(&mut self) -> Vec<u8> {
        let mut bytes = std::mem::take(&mut self.deferred);
        if matches!(self.abort, Abort::Deferred) && self.run == Run::Active {
            bytes.extend(self.interrupt());
        }
        bytes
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
        ensure!(len <= MAX_RECORD - self.line.len(), "Pi record too long");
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
        let line = str::from_utf8(line)?;
        ensure!(line.trim_start().starts_with('{'), "expected a Pi object");
        let event: Event = serde_json::from_str(line).context("invalid Pi record")?;
        match event.r#type {
            "response" => self.reply(serde_json::from_str(line)?, out)?,
            "agent_settled" | "message_update" | "message_end" if phase != Phase::Busy => {
                bail!("Pi sent work outside a run")
            }
            "agent_start" | "compaction_start" => {
                out.changes.push(Change::Begin);
                self.run = Run::Active;
            }
            "turn_start" => self.calls.clear(),
            "message_start" => {
                let message: Value =
                    serde_json::from_str(event.message.context("missing Pi message")?.get())?;
                if message["role"] == "user" && !std::mem::take(&mut self.echo) {
                    let taken = self.steers.pop_front().map(Change::Taken);
                    out.changes.extend(taken);
                }
            }
            "message_update" => self.update(event.update.context("missing Pi update")?, out)?,
            "message_end" => {
                let message: Value =
                    serde_json::from_str(event.message.context("missing Pi message")?.get())?;
                if message["role"].as_str().context("missing Pi role")? == "assistant" {
                    self.message(&message, out)?;
                    self.blocks.clear();
                    self.split.clear();
                }
            }
            "tool_execution_start" | "tool_execution_update" | "tool_execution_end" => {
                let execution: Execution = serde_json::from_str(line)?;
                let ix = *self
                    .calls
                    .get(&execution.tool_call_id)
                    .context("unknown Pi tool call")?;
                let Item::Tool { status, .. } = &out.items[ix] else {
                    unreachable!()
                };
                if event.r#type == "tool_execution_start" {
                    ensure!(*status == ToolStatus::Pending, "unexpected Pi tool start");
                    out.changes.push(Change::ToolStarted(ix));
                } else {
                    ensure!(*status == ToolStatus::Running, "Pi tool not running");
                    if event.r#type == "tool_execution_update" {
                        let content = execution
                            .partial_result
                            .context("missing Pi tool update")?
                            .content;
                        out.changes.push(Change::ToolProgress(ix, content));
                    } else {
                        let content = execution.result.context("missing Pi tool result")?.content;
                        let status = match execution.is_error.context("missing Pi tool outcome")? {
                            false => ToolStatus::Succeeded,
                            true if execution.duration_ms.is_none() => ToolStatus::NotRun,
                            true => ToolStatus::Failed,
                        };
                        out.changes.push(Change::ToolFinished(ix, status, content));
                    }
                }
            }
            "extension_ui_request" => {
                let request: UiRequest = serde_json::from_str(line)?;
                if request.status_key.as_deref() == Some("ur:usage") {
                    let status = request.status_text.unwrap_or_default();
                    out.changes.push(Change::Usage(usage(&status)));
                }
            }
            "agent_settled" => {
                if event.aborted.context("missing Pi settlement")? {
                    self.outcome = Some(Outcome::Interrupted);
                }
                self.run = Run::Settled;
            }
            _ => {}
        }
        if self.run == Run::Settled
            && self.prompt.is_none()
            && self.steering.is_empty()
            && !matches!(self.abort, Abort::Sent(_))
        {
            self.abort = Abort::None;
            self.run = Run::Idle;
            self.echo = false;
            self.steers.clear();
            self.calls.clear();
            self.blocks.clear();
            self.split.clear();
            out.changes.push(Change::Finish(
                self.outcome.take().unwrap_or(Outcome::Completed),
            ));
        } else if event.r#type == "agent_settled" {
            out.changes.push(Change::CloseItems);
        }
        Ok(())
    }

    fn reply(&mut self, reply: Reply, out: &mut Record<'_>) -> Result<()> {
        let id = reply.id.as_str();
        match reply.command.as_str() {
            "get_state" | "get_available_models"
                if self.applied.is_none() || self.models.is_none() =>
            {
                ensure!(
                    reply.success,
                    "Pi startup failed: {}",
                    reply.error.unwrap_or_default()
                );
                if reply.command == "get_state" {
                    self.applied = Some(applied(&reply.data)?);
                } else {
                    self.models = Some(models(&reply.data)?);
                }
                if self.applied.is_some() && self.models.is_some() {
                    out.changes.push(Change::Ready(self.settings()));
                }
            }
            "get_state" if self.reread.as_deref() == Some(id) => {
                self.reread = None;
                ensure!(reply.success, "Pi didn't report its settings");
                self.applied = Some(applied(&reply.data)?);
                out.changes.push(Change::Settings(self.settings()));
                out.changes.push(Change::Configured(Ok(())));
            }
            "set_model" | "set_thinking_level" if self.configure.as_deref() == Some(id) => {
                self.configure = None;
                if reply.success {
                    // Pi reports what the change left, such as a level it chose.
                    self.serial += 1;
                    let id = self.serial.to_string();
                    self.deferred
                        .extend(write(&json!({"id":id, "type":"get_state"})));
                    self.reread = Some(id);
                } else {
                    let error = reply.error.unwrap_or_else(|| "Pi refused".into());
                    out.changes.push(Change::Configured(Err(error)));
                }
            }
            "prompt" if self.prompt.as_deref() == Some(id) => {
                self.prompt = None;
                if !reply.success || reply.data["disposition"] == "handled" {
                    self.outcome =
                        Some(Outcome::Failed(reply.error.unwrap_or_else(|| {
                            "Pi handled the prompt without starting work".into()
                        })));
                    self.run = Run::Settled;
                } else {
                    ensure!(
                        reply.data["disposition"] == "started",
                        "unexpected Pi prompt disposition"
                    );
                    if self.run == Run::Idle {
                        self.run = Run::Active;
                    }
                }
            }
            "prompt" if self.steering.iter().any(|s| s == id) => {
                self.steering.retain(|s| s != id);
                let disposition = &reply.data["disposition"];
                ensure!(
                    reply.success && (disposition == "queued" || disposition == "started"),
                    "Pi refused a steer: {}",
                    reply.error.unwrap_or_default()
                );
                // A steer that reached Pi after it settled starts another run.
                if disposition == "started" {
                    self.run = Run::Active;
                }
            }
            "abort" if matches!(&self.abort, Abort::Sent(sent) if sent == id) => {
                self.abort = Abort::None;
                if !reply.success {
                    out.changes.push(Change::InterruptFailed);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn text(
        &mut self,
        out: &mut Record<'_>,
        index: usize,
        thinking: bool,
        content: Cow<'_, str>,
        append: bool,
    ) -> Result<()> {
        let Some(&ix) = self.blocks.get(&index) else {
            let ix = out.add(Item::Text {
                text: content.into_owned(),
                thinking,
                complete: false,
            });
            self.blocks.insert(index, ix);
            return Ok(());
        };
        let Item::Text {
            text,
            thinking: kind,
            ..
        } = &out.items[ix]
        else {
            bail!("Pi changed block type")
        };
        ensure!(*kind == thinking, "Pi changed text type");
        if append {
            out.changes.push(Change::Append(ix, content.into_owned()));
        } else if !content.is_empty() && text != content.as_ref() {
            out.changes
                .push(Change::ReplaceText(ix, content.into_owned()));
        }
        Ok(())
    }

    fn tool(&mut self, out: &mut Record<'_>, index: usize, call: &Value) -> Result<()> {
        let id = call["id"].as_str().context("missing Pi tool ID")?;
        let name = tool_name(call["name"].as_str().context("missing Pi tool name")?);
        let arguments = call.get("arguments").context("missing Pi tool arguments")?;
        if let Some(&ix) = self.blocks.get(&index) {
            ensure!(self.calls.get(id) == Some(&ix), "Pi changed tool ID");
            let Item::Tool {
                name: previous,
                arguments: args,
                ..
            } = &out.items[ix]
            else {
                unreachable!()
            };
            ensure!(
                previous == name && args == arguments,
                "Pi changed tool call"
            );
            return Ok(());
        }
        ensure!(!self.calls.contains_key(id), "duplicate Pi tool ID");
        let ix = out.add(Item::Tool {
            id: id.into(),
            name: name.into(),
            arguments: arguments.clone(),
            status: if call.get("argumentsError").is_some() {
                ToolStatus::NotRun
            } else {
                ToolStatus::Pending
            },
            result: Vec::new(),
        });
        self.blocks.insert(index, ix);
        self.calls.insert(id.into(), ix);
        Ok(())
    }

    fn update(&mut self, update: Update<'_>, out: &mut Record<'_>) -> Result<()> {
        let index = update.content_index;
        let thinking = update.r#type.starts_with("thinking_");
        match update.r#type {
            "text_delta" | "thinking_delta" => {
                let delta = update.delta.context("missing Pi delta")?.get();
                ensure!(delta.starts_with('"'), "invalid Pi delta");
                // A UTF-16 pair can straddle two JSON strings. Join before decoding.
                let joined;
                let raw = if let Some(high) = self.split.remove(&index) {
                    joined = format!("\"\\u{high}{}", &delta[1..]);
                    &joined
                } else {
                    delta
                };
                let fragment = match serde_json::from_str::<String>(raw) {
                    Ok(fragment) => fragment,
                    Err(error) => {
                        let Some((prefix, high)) = raw[..raw.len() - 1].rsplit_once("\\u") else {
                            return Err(error.into());
                        };
                        ensure!(
                            high.len() == 4
                                && matches!(u16::from_str_radix(high, 16), Ok(0xd800..=0xdbff)),
                            "invalid Pi surrogate"
                        );
                        self.split.insert(index, high.into());
                        serde_json::from_str(&format!("{prefix}\""))?
                    }
                };
                self.text(out, index, thinking, fragment.into(), true)?;
            }
            "text_end" | "thinking_end" => {
                self.split.remove(&index);
                let content = update.content.context("missing Pi block content")?;
                if !content.is_empty() {
                    self.text(out, index, thinking, content.into(), false)?;
                }
            }
            "toolcall_end" => self.tool(out, index, &update.tool_call)?,
            _ => {}
        }
        Ok(())
    }

    fn message(&mut self, message: &Value, out: &mut Record<'_>) -> Result<()> {
        let reason = message["stopReason"]
            .as_str()
            .context("missing Pi stop reason")?;
        let content = message["content"]
            .as_array()
            .context("missing Pi content")?;
        for (index, block) in content.iter().enumerate() {
            match block["type"].as_str() {
                Some(kind @ ("text" | "thinking")) => {
                    let text = block[kind].as_str().context("invalid Pi text")?;
                    self.text(out, index, kind == "thinking", text.into(), false)?;
                }
                Some("toolCall") => self.tool(out, index, block)?,
                _ => {}
            }
        }
        if matches!(reason, "stop" | "toolUse") {
            for &ix in self.blocks.values() {
                out.changes.push(Change::CompleteText(ix));
            }
        }
        self.outcome = match reason {
            "stop" => Some(Outcome::Completed),
            "toolUse" => None,
            "length" => Some(Outcome::Truncated),
            "aborted" => Some(Outcome::Interrupted),
            "error" => Some(Outcome::Failed(
                message["errorMessage"]
                    .as_str()
                    .unwrap_or("Pi failed")
                    .to_owned(),
            )),
            _ => bail!("unexpected Pi stop reason"),
        };
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event<'a> {
    r#type: &'a str,
    #[serde(borrow, rename = "assistantMessageEvent")]
    update: Option<Update<'a>>,
    message: Option<&'a RawValue>,
    aborted: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Update<'a> {
    r#type: &'a str,
    content_index: usize,
    delta: Option<&'a RawValue>,
    content: Option<String>,
    #[serde(default)]
    tool_call: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UiRequest {
    status_key: Option<String>,
    status_text: Option<String>,
}

/// What Ur's extension tells of the subscription of the model's provider.
#[derive(Deserialize)]
#[serde(untagged)]
enum UsageStatus {
    Read {
        models: String,
        limits: Vec<UsageLimit>,
    },
    Failed {
        error: String,
    },
}

#[derive(Deserialize)]
struct Reply {
    id: String,
    command: String,
    success: bool,
    #[serde(default)]
    data: Value,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Execution {
    tool_call_id: String,
    partial_result: Option<ToolResult>,
    result: Option<ToolResult>,
    is_error: Option<bool>,
    duration_ms: Option<u64>,
}

#[derive(Deserialize)]
struct ToolResult {
    content: Vec<Value>,
}

#[test]
fn oversized_fragment_is_rejected_before_buffering() {
    let mut pi = Pi {
        line: vec![0; MAX_RECORD - 1],
        ..Pi::default()
    };
    pi.feed(&mut b"xx".as_slice(), Phase::Starting, &[], &mut Vec::new())
        .unwrap_err();
    assert_eq!(pi.line.len(), MAX_RECORD - 1);
}
