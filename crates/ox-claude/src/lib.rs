//! Claude Code's stream-json commands and the conversation changes reported by its output.

use std::collections::HashMap;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::Path;

use anyhow::{Context, Result, anyhow, bail, ensure};
use ox_harness::{
    Change, Choice, ImageData, Item, Launch, MODEL, Model, Outcome, Phase, Setting, ToolServer,
    ToolStatus, Usage, UsageLimit,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// Ox's ID for Claude Code, also the name of its directory.
pub const ID: &str = "claude";

/// Name to show.
pub const NAME: &str = "Claude Code";

/// Executable to find on the search path.
pub const PROGRAM: &str = "claude";

/// Launch arguments, before those that name the tool server and the conversation. They leave
/// Claude no tools but that server's, which takes turning off tool search: its placeholder is one.
///
/// Claude marks the end of work only with session state events. Background tasks would
/// outlive a parked agent, and another Claude session's message would start work no one asked for.
const ARGS: &[&str] = &[
    "-p",
    "--input-format=stream-json",
    "--output-format=stream-json",
    "--verbose",
    "--include-partial-messages",
    "--thinking-display=summarized",
    "--permission-mode=bypassPermissions",
    "--tools=",
    "--strict-mcp-config",
    "--disable-slash-commands",
    concat!(
        r#"--settings={"autoMemoryEnabled":false,"crossSessionInbound":"refuse","env":{"#,
        r#""CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS":"1","CLAUDE_CODE_DISABLE_BACKGROUND_TASKS":"1","ENABLE_TOOL_SEARCH":"false"}}"#,
    ),
];

// Tool results can carry base64 images, which only Claude keeps.
const MAX_RECORD: usize = 64 << 20;

/// Live stream-json state for one Claude process.
#[derive(Debug, Default)]
pub struct Claude {
    line: Vec<u8>,
    /// The conversation ID, until Claude saves the conversation.
    unsaved: Option<String>,
    serial: u64,
    /// The model and effort Claude last reported.
    applied: Option<(String, String)>,
    models: Option<Vec<Model>>,
    interrupt: Option<String>,
    /// ID of the configuration Claude has not answered.
    configure: Option<String>,
    /// ID of the request for the settings a configuration left.
    reread: Option<String>,
    /// ID of the latest request for how full the context is.
    context: Option<String>,
    /// Messages to write after the entire read.
    deferred: Vec<u8>,
    interrupted: bool,
    outcome: Option<Outcome>,
    message: String,
    lines: usize,
    blocks: HashMap<usize, usize>,
    calls: HashMap<String, usize>,
    /// IDs of steers Claude has neither taken nor dropped, by their UUIDs.
    steers: HashMap<String, i64>,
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

/// Ox's name for the tool that Claude calls `name`. Claude prefixes the tools of a server.
fn tool_name(name: &str) -> &str {
    name.strip_prefix("mcp__ox__").unwrap_or(name)
}

fn write(command: &Value) -> Vec<u8> {
    let mut line = command.to_string().into_bytes();
    line.push(b'\n');
    line
}

/// The content of a user message. Claude refuses a blank text block.
fn content(text: &str, images: &[ImageData]) -> Value {
    if images.is_empty() {
        return text.into();
    }
    let images = images.iter().map(|image| {
        json!({"type":"image", "source":{"type":"base64", "media_type":image.media_type,
            "data":image.base64}})
    });
    let text = (!text.trim().is_empty()).then(|| json!({"type":"text", "text":text}));
    images.chain(text).collect()
}

fn error_text(result: &Value) -> String {
    if let Some(text) = result["result"].as_str().filter(|t| !t.is_empty()) {
        return text.into();
    }
    if let Some(errors) = result["errors"].as_array().filter(|e| !e.is_empty()) {
        return errors
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n");
    }
    result["subtype"].as_str().unwrap_or("Claude failed").into()
}

/// Whether the work that `result` ends failed.
fn failed(result: &Value) -> bool {
    result["is_error"] == true || result["subtype"] != "success"
}

/// A message of the user's with its images.
fn user(text: &str, images: &[ImageData]) -> Vec<u8> {
    write(&json!({"type":"user", "session_id":"",
        "message":{"role":"user", "content":content(text, images)}}))
}

fn control(id: &str, request: &Value) -> Vec<u8> {
    write(&json!({"type":"control_request", "request_id":id, "request":request}))
}

/// The resolved model and effort in a `get_settings` reply.
fn applied(reply: &Value) -> Result<(String, String)> {
    let applied = &reply["response"]["applied"];
    let model = applied["model"].as_str().context("Claude has no model")?;
    Ok((
        model.into(),
        applied["effort"].as_str().unwrap_or_default().into(),
    ))
}

/// The models in an `initialize` reply.
fn models(reply: &Value) -> Result<Vec<Model>> {
    let mut models: Vec<Model> = Vec::new();
    for entry in reply["response"]["models"]
        .as_array()
        .context("missing Claude models")?
    {
        let text = |key| entry[key].as_str().context("invalid Claude model");
        // An alias such as `opus` lists the model it resolves to, which a session
        // reports. Aliases share models: `default`, then `opus`, name Opus.
        let id = text("resolvedModel").or_else(|_| text("value"))?;
        let name = text("displayName")?.to_owned();
        let efforts: Vec<String> = if entry["supportsEffort"] == true {
            serde_json::from_value(entry["supportedEffortLevels"].clone())?
        } else {
            Vec::new()
        };
        match models.iter_mut().find(|model| model.id == id) {
            Some(model) => model.name = name,
            None => models.push(Model {
                id: id.into(),
                name,
                efforts: efforts.iter().map(|level| Choice::effort(level)).collect(),
            }),
        }
    }
    Ok(models)
}

/// The subscription's limits in the `windows` of a `rate_limit_event`.
fn limits(windows: &Value) -> Result<Vec<UsageLimit>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Window {
        /// A fraction.
        utilization: f64,
        /// Seconds since the Unix epoch.
        resets_at: u64,
    }
    let mut limits = Vec::new();
    for (name, hours) in [("five_hour", 5), ("seven_day", 7 * 24)] {
        if let Some(window) = windows.get(name) {
            let window = Window::deserialize(window).context("invalid Claude usage")?;
            limits.push(UsageLimit {
                seconds: hours * 60 * 60,
                used: percent(window.utilization),
                resets: window.resets_at.saturating_mul(1000),
            });
        }
    }
    ensure!(!limits.is_empty(), "Claude told no usage");
    Ok(limits)
}

/// `fraction` as a whole percentage.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a cast takes any number to the nearest percentage there is"
)]
fn percent(fraction: f64) -> u32 {
    (fraction * 100.0).round() as u32
}

/// The variables to launch Claude with, so it keeps its settings and conversations in `home` and
/// ignores the user's Claude settings and the inherited `ANTHROPIC_*` and `CLAUDE*` variables. It
/// still leaves a copy of each image of a prompt in a temporary directory of its own.
fn environment(home: &Path) -> Vec<(OsString, Option<OsString>)> {
    env::vars_os()
        .map(|(key, _)| key)
        .filter(|key| {
            key.to_str()
                .is_some_and(|k| k.starts_with("ANTHROPIC_") || k.starts_with("CLAUDE"))
        })
        .map(|key| (key, None))
        .chain([("CLAUDE_CONFIG_DIR".into(), Some(home.into()))])
        .collect()
}

/// Claude Code manages its own account for Ox.
#[must_use]
pub fn providers() -> Vec<ox_harness::Provider> {
    vec![ox_harness::Provider {
        id: ID,
        name: NAME,
        login,
    }]
}

fn login(home: &Path) -> Result<()> {
    let mut command = std::process::Command::new(PROGRAM);
    for (key, value) in environment(home) {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    let status = command
        .args(["auth", "login"])
        .status()
        .context("starting `claude auth login`")?;
    ensure!(status.success(), "`claude auth login` failed: {status}");
    Ok(())
}

/// How to ask Claude, with its files in `home`, for its models. [`listed`] reads the answer.
#[must_use]
pub fn list_models(home: &Path) -> Launch {
    let args = ARGS.iter().chain(&["--no-session-persistence"]);
    Launch {
        program: PROGRAM.into(),
        args: args.map(OsString::from).collect(),
        env: environment(home),
        first: control("1", &json!({"subtype":"initialize"})),
    }
}

/// The models Claude offers, if `line` of its output has them.
///
/// # Errors
/// Invalid output or a refusal.
pub fn listed(line: &str) -> Result<Option<Vec<Model>>> {
    let record = record(line)?;
    if record["type"] != "control_response" {
        return Ok(None);
    }
    let reply = &record["response"];
    ensure!(
        reply["subtype"] == "success",
        "Claude didn't list its models: {}",
        reply["error"].as_str().unwrap_or_default()
    );
    models(reply).map(Some)
}

/// How to have Claude's small model answer `text` as `instructions` say, in a conversation it
/// doesn't save. Claude keeps its files in `home`. [`answered`] reads the answer.
#[must_use]
pub fn ask(home: &Path, instructions: &str, text: &str) -> Launch {
    let system = format!("--system-prompt={instructions}");
    let args = ARGS
        .iter()
        .chain(&["--no-session-persistence", "--model=haiku"]);
    Launch {
        program: PROGRAM.into(),
        args: args.map(OsString::from).chain([system.into()]).collect(),
        env: environment(home),
        first: user(text, &[]),
    }
}

/// Claude's answer, if `line` of its output ends its work.
///
/// # Errors
/// Invalid output or a failure.
pub fn answered(line: &str) -> Result<Option<String>> {
    let record = record(line)?;
    if record["type"] != "result" {
        return Ok(None);
    }
    ensure!(!failed(&record), "{}", error_text(&record));
    let answer = record["result"].as_str().context("Claude gave no answer")?;
    Ok(Some(answer.into()))
}

/// The ID of the call that Claude makes with an MCP request with the metadata `meta`, if
/// Claude made it.
#[must_use]
pub fn call_id(meta: &Map<String, Value>) -> Option<String> {
    Some(meta.get("claudecode/toolUseId")?.as_str()?.into())
}

fn record(line: &str) -> Result<Value> {
    // Claude can report a failure as plain text.
    serde_json::from_str(line).map_err(|_invalid| anyhow!("Claude: {}", line.trim()))
}

/// The ID of the conversation of `session`.
fn conversation(session: i64) -> String {
    format!("00000000-0000-4000-8000-{session:012x}")
}

/// Delete the conversation of `session` from `home`, with the output and subagents Claude saved
/// beside it.
///
/// # Errors
/// A file can't be deleted.
pub fn delete(home: &Path, session: i64) -> io::Result<()> {
    let found = |result: io::Result<()>| match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    };
    let conversation = conversation(session);
    // Claude names the directory in it after the one the session started in.
    let projects = match fs::read_dir(home.join("projects")) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        projects => projects?,
    };
    for project in projects {
        let saved = project?.path().join(&conversation);
        found(fs::remove_file(saved.with_extension("jsonl")))?;
        found(fs::remove_dir_all(saved))?;
    }
    Ok(())
}

impl Claude {
    /// Start the conversation of `session`, resuming it once an earlier run reported
    /// [`Change::Saved`].
    ///
    /// Claude keeps its configuration, login and conversations in `home`, a directory of its
    /// own. The conversation ID is a UUID made from `session`. `tools` is its only MCP server.
    #[must_use]
    pub fn start(
        session: i64,
        saved: bool,
        home: &Path,
        tools: &ToolServer,
        skills: Option<&str>,
    ) -> (Self, Launch) {
        let conversation = conversation(session);
        let name = if saved {
            format!("--resume={conversation}")
        } else {
            format!("--session-id={conversation}")
        };
        // With `alwaysLoad`, the first request has the tools.
        let server = json!({"command":tools.program, "args":tools.args, "alwaysLoad":true});
        let servers = format!("--mcp-config={}", json!({"mcpServers":{"ox":server}}));
        // A snapshot would keep a resumed conversation on the skills it began with.
        let skills = skills.map(|skills| {
            let skills = format!("--append-system-prompt={skills}");
            [skills.into(), "--system-prompt-snapshot=off".into()]
        });
        let mut first = control("1", &json!({"subtype":"get_settings"}));
        first.extend(control("2", &json!({"subtype":"initialize"})));
        let claude = Self {
            unsaved: (!saved).then_some(conversation),
            serial: 2,
            ..Self::default()
        };
        let launch = Launch {
            program: PROGRAM.into(),
            args: ARGS
                .iter()
                .map(OsString::from)
                .chain(skills.into_iter().flatten())
                .chain([servers.into(), name.into()])
                .collect(),
            env: environment(home),
            first,
        };
        (claude, launch)
    }

    /// The model and, if it takes one, the effort, as Claude last reported them.
    fn settings(&self) -> Vec<Setting> {
        let (model, effort) = self.applied.clone().expect("reported at startup");
        Setting::on_model(self.models.as_deref().unwrap_or_default(), model, effort)
    }

    /// Encode a change of `setting`, the model or the effort, to `value`. A new model keeps
    /// the effort if it takes it. Claude reports [`Change::Configured`] once it applies or
    /// refuses the change.
    ///
    /// # Panics
    ///
    /// If Claude has not reported [`Change::Ready`].
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        let (model, effort) = self.applied.as_ref().expect("reported at startup");
        let (model, effort) = if setting == MODEL {
            let mut models = self.models.iter().flatten();
            let new = models.find(|model| model.id == value);
            let kept = new.is_some_and(|new| new.efforts.iter().any(|e| e.value == *effort));
            (value, if kept { effort.as_str() } else { "" })
        } else {
            (model.as_str(), value)
        };
        // A null effort leaves it to Claude.
        let effort = Some(effort).filter(|e| !e.is_empty());
        let request = json!({"subtype":"apply_flag_settings",
            "settings":{"model":model, "effortLevel":effort}});
        self.serial += 1;
        let id = self.serial.to_string();
        self.configure = Some(id.clone());
        control(&id, &request)
    }

    /// Release, after an entire read, the messages the read made necessary.
    pub fn deferred(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.deferred)
    }

    /// Encode a prompt with its images.
    #[must_use]
    pub fn prompt(&self, prompt: &str, images: &[ImageData]) -> Vec<u8> {
        user(prompt, images)
    }

    /// Encode the steer `id` with its images, which Claude takes into the work at its next
    /// opportunity, and remember it until Claude takes or drops it.
    pub fn steer(&mut self, id: i64, steer: &str, images: &[ImageData]) -> Vec<u8> {
        // The UUID names the message in the conversation, which outlives this process.
        let uuid = uuid::Uuid::new_v4().to_string();
        let command = json!({"type":"user", "session_id":"", "uuid":uuid, "priority":"next",
            "message":{"role":"user", "content":content(steer, images)}});
        self.steers.insert(uuid, id);
        write(&command)
    }

    /// Encode an interrupt that also drops steers not yet taken, and remember the reply
    /// to expect.
    pub fn interrupt(&mut self) -> Vec<u8> {
        self.serial += 1;
        let id = self.serial.to_string();
        let command = control(&id, &json!({"subtype":"interrupt", "cancel_queued":true}));
        self.interrupt = Some(id);
        self.interrupted = true;
        command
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
        ensure!(
            len <= MAX_RECORD - self.line.len(),
            "Claude record too long"
        );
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
        let record = self::record(line)?;
        match record["type"]
            .as_str()
            .context("missing Claude record type")?
        {
            "control_response" => self.reply(&record["response"], out)?,
            "result" if phase == Phase::Starting => bail!("{}", error_text(&record)),
            "result" => self.result(&record),
            "command_lifecycle" => {
                let uuid = record["command_uuid"]
                    .as_str()
                    .context("missing Claude command UUID")?;
                match record["state"].as_str() {
                    Some("started") => {
                        let taken = self.steers.remove(uuid).map(Change::Taken);
                        out.changes.extend(taken);
                    }
                    Some("cancelled") => {
                        self.steers.remove(uuid);
                    }
                    _ => {}
                }
            }
            "system" => match record["subtype"].as_str() {
                Some("init") => out.changes.push(Change::Begin),
                // By the first model request, the transcript holds the prompt.
                Some("status") if record["status"] == "requesting" => {
                    if let Some(conversation) = self.unsaved.take() {
                        out.changes.push(Change::Saved(conversation));
                    }
                }
                // A steer that reached Claude as it went idle starts another turn.
                Some("session_state_changed")
                    if record["state"] == "idle"
                        && phase == Phase::Busy
                        && self.steers.is_empty() =>
                {
                    self.interrupted = false;
                    self.calls.clear();
                    self.start_message("");
                    out.changes.push(Change::Finish(
                        self.outcome.take().unwrap_or(Outcome::Completed),
                    ));
                }
                _ => {}
            },
            // Once a conversation has a turn, Claude replays each settings change as the
            // output of a local command, whether a turn is running or not.
            "user" if record.get("local_command_run").is_some() => {}
            "rate_limit_event" => {
                let limits = limits(&record["rate_limit_info"]["unifiedWindows"]);
                let usage = limits.map(|limits| Usage {
                    harness: ID.into(),
                    models: String::new(),
                    limits,
                });
                out.changes
                    .push(Change::Usage(usage.map_err(|error| format!("{error:#}"))));
            }
            "stream_event" | "assistant" | "user" if phase != Phase::Busy => {
                bail!("Claude sent work outside a run")
            }
            "stream_event" => self.stream(&record["event"], out)?,
            "assistant" => self.assistant(&record["message"], out)?,
            "user" => self.results(&record["message"]["content"], out)?,
            _ => {}
        }
        Ok(())
    }

    fn reply(&mut self, reply: &Value, out: &mut Record<'_>) -> Result<()> {
        let id = reply["request_id"]
            .as_str()
            .context("missing Claude request ID")?;
        let success = reply["subtype"] == "success";
        if (id == "1" && self.applied.is_none()) || (id == "2" && self.models.is_none()) {
            ensure!(
                success,
                "Claude startup failed: {}",
                reply["error"].as_str().unwrap_or_default()
            );
            if id == "1" {
                self.applied = Some(applied(reply)?);
            } else {
                self.models = Some(models(reply)?);
            }
            if self.applied.is_some() && self.models.is_some() {
                out.changes.push(Change::Ready(self.settings()));
            }
        } else if self.configure.as_deref() == Some(id) {
            self.configure = None;
            if success {
                // Claude reports what the change left, such as an effort it chose.
                self.serial += 1;
                let id = self.serial.to_string();
                self.deferred
                    .extend(control(&id, &json!({"subtype":"get_settings"})));
                self.reread = Some(id);
            } else {
                let error = reply["error"].as_str().unwrap_or("Claude refused");
                out.changes.push(Change::Configured(Err(error.into())));
            }
        } else if self.reread.as_deref() == Some(id) {
            self.reread = None;
            ensure!(success, "Claude didn't report its settings");
            self.applied = Some(applied(reply)?);
            out.changes.push(Change::Settings(self.settings()));
            out.changes.push(Change::Configured(Ok(())));
        } else if self.interrupt.as_deref() == Some(id) {
            self.interrupt = None;
            if !success {
                out.changes.push(Change::InterruptFailed);
            }
        } else if self.context.as_deref() == Some(id) {
            self.context = None;
            let percent = reply["response"]["percentage"].as_u64();
            let percent = percent.and_then(|percent| u32::try_from(percent).ok());
            out.changes.push(Change::Context(percent));
        }
        Ok(())
    }

    fn result(&mut self, result: &Value) {
        let aborted = result["terminal_reason"]
            .as_str()
            .is_some_and(|reason| reason.starts_with("aborted"));
        self.outcome = Some(if aborted {
            Outcome::Interrupted
        } else if failed(result) {
            Outcome::Failed(error_text(result))
        } else {
            Outcome::Completed
        });
    }

    fn start_message(&mut self, id: &str) {
        if self.message != id {
            id.clone_into(&mut self.message);
            self.lines = 0;
            self.blocks.clear();
        }
    }

    fn text(
        &mut self,
        out: &mut Record<'_>,
        index: usize,
        thinking: bool,
        content: &str,
        append: bool,
    ) -> Result<usize> {
        let Some(&ix) = self.blocks.get(&index) else {
            let ix = out.add(Item::Text {
                text: content.into(),
                thinking,
                complete: false,
            });
            self.blocks.insert(index, ix);
            return Ok(ix);
        };
        let Item::Text {
            text,
            thinking: kind,
            ..
        } = &out.items[ix]
        else {
            bail!("Claude changed block type")
        };
        ensure!(*kind == thinking, "Claude changed text type");
        if append {
            out.changes.push(Change::Append(ix, content.into()));
        } else if text != content {
            out.changes.push(Change::ReplaceText(ix, content.into()));
        }
        Ok(ix)
    }

    fn stream(&mut self, event: &Value, out: &mut Record<'_>) -> Result<()> {
        match event["type"].as_str() {
            Some("message_start") => self.start_message(
                event["message"]["id"]
                    .as_str()
                    .context("missing Claude message ID")?,
            ),
            Some("content_block_delta") => {
                let delta = &event["delta"];
                let (thinking, text) = match delta["type"].as_str() {
                    Some("text_delta") => (false, &delta["text"]),
                    Some("thinking_delta") => (true, &delta["thinking"]),
                    _ => return Ok(()),
                };
                let text = text.as_str().context("missing Claude delta")?;
                // Without a thinking summary, thinking deltas are empty.
                if !text.is_empty() {
                    let index = event["index"].as_u64().context("missing Claude index")?;
                    self.text(out, usize::try_from(index)?, thinking, text, true)?;
                }
            }
            // The window Claude works to, where it compacts, can change at any request, and only
            // this tells it. The summary counts nothing anew, so it makes no request of its own.
            Some("message_stop") => {
                self.serial += 1;
                let id = self.serial.to_string();
                let request = json!({"subtype":"get_context_usage", "detail":"summary"});
                self.deferred.extend(control(&id, &request));
                self.context = Some(id);
            }
            _ => {}
        }
        Ok(())
    }

    // Each line of one model message carries its next blocks, so the count of earlier
    // lines' blocks is the stream index.
    fn assistant(&mut self, message: &Value, out: &mut Record<'_>) -> Result<()> {
        self.start_message(
            message["id"]
                .as_str()
                .context("missing Claude message ID")?,
        );
        let content = message["content"]
            .as_array()
            .context("missing Claude content")?;
        let first = self.lines;
        self.lines += content.len();
        for (i, block) in content.iter().enumerate() {
            let index = first + i;
            match block["type"].as_str() {
                Some(kind @ ("text" | "thinking")) => {
                    let text = block[kind].as_str().context("invalid Claude text")?;
                    if text.is_empty() && !self.blocks.contains_key(&index) {
                        continue;
                    }
                    let ix = self.text(out, index, kind == "thinking", text, false)?;
                    out.changes.push(Change::CompleteText(ix));
                }
                Some("tool_use") => {
                    let id = block["id"].as_str().context("missing Claude tool ID")?;
                    ensure!(!self.calls.contains_key(id), "duplicate Claude tool ID");
                    // Permissions are bypassed, so the call may start at once.
                    let name = block["name"].as_str();
                    let ix = out.add(Item::Tool {
                        id: id.into(),
                        name: tool_name(name.context("missing Claude tool name")?).into(),
                        arguments: block["input"].clone(),
                        status: ToolStatus::Running,
                        result: Vec::new(),
                    });
                    self.calls.insert(id.into(), ix);
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn results(&mut self, content: &Value, out: &mut Record<'_>) -> Result<()> {
        // A string is a prompt, not tool results.
        let Some(blocks) = content.as_array() else {
            return Ok(());
        };
        for block in blocks.iter().filter(|b| b["type"] == "tool_result") {
            let id = block["tool_use_id"]
                .as_str()
                .context("missing Claude tool result ID")?;
            let ix = *self.calls.get(id).context("unknown Claude tool call")?;
            // An interrupted call may have run in part.
            let status = match (block["is_error"] == true, self.interrupted) {
                (false, _) => ToolStatus::Succeeded,
                (true, false) => ToolStatus::Failed,
                (true, true) => ToolStatus::Unknown,
            };
            let result = match &block["content"] {
                Value::String(text) => vec![json!({"type":"text", "text":text})],
                // Images are large, and oxd keeps those of Ox's tools itself.
                Value::Array(blocks) => {
                    let blocks = blocks.iter().filter(|block| block["type"] != "image");
                    blocks.cloned().collect()
                }
                _ => bail!("invalid Claude tool result"),
            };
            out.changes.push(Change::ToolFinished(ix, status, result));
        }
        Ok(())
    }
}

#[test]
fn a_conversation_is_deleted_wherever_it_started_and_no_other_is() {
    let home = tempfile::tempdir().unwrap();
    delete(home.path(), 26).unwrap();
    let projects = home.path().join("projects");
    let output = projects.join(format!("-b/{}/tool-results", conversation(26)));
    fs::create_dir_all(&output).unwrap();
    fs::create_dir_all(projects.join("-a/memory")).unwrap();
    let saved = |id| projects.join(format!("-b/{}.jsonl", conversation(id)));
    for id in [26, 27] {
        fs::write(saved(id), "").unwrap();
    }
    delete(home.path(), 26).unwrap();
    assert_eq!(
        [saved(26), saved(27)].map(|file| file.exists()),
        [false, true]
    );
    assert!(!output.parent().unwrap().exists());
    assert!(projects.join("-a/memory").exists());
}
