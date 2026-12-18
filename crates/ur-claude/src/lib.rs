//! Claude Code's stream-json commands, the conversation changes reported by its output and
//! the models it offers.

use std::collections::{HashMap, HashSet};
use std::env;
use std::ffi::OsString;
use std::io;
use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use ur_harness::{Change, Item, Launch, Model, Models, Outcome, Phase, Settings, ToolStatus};

/// Ur's ID for Claude Code, also the name of its directory.
pub const ID: &str = "claude";

/// Name to show.
pub const NAME: &str = "Claude Code";

/// Executable to find on the search path.
pub const PROGRAM: &str = "claude";

/// Launch arguments, before the one that names the conversation.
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
    "--tools=Bash,Read,Edit,Write",
    "--strict-mcp-config",
    "--disable-slash-commands",
    concat!(
        r#"--settings={"crossSessionInbound":"refuse","env":{"#,
        r#""CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS":"1","CLAUDE_CODE_DISABLE_BACKGROUND_TASKS":"1"}}"#,
    ),
];

// Tool results can carry base64 images.
const MAX_RECORD: usize = 64 << 20;

/// Live stream-json state for one Claude process.
#[derive(Debug, Default)]
pub struct Claude {
    line: Vec<u8>,
    /// The conversation ID, until Claude saves the conversation.
    unsaved: Option<String>,
    serial: u64,
    interrupt: Option<String>,
    /// ID of the configuration Claude has not answered.
    configure: Option<String>,
    interrupted: bool,
    outcome: Option<Outcome>,
    message: String,
    lines: usize,
    blocks: HashMap<usize, usize>,
    calls: HashMap<String, usize>,
    /// UUIDs of steers Claude has neither taken nor dropped.
    steers: HashSet<String>,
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

/// Asks Claude, without a conversation, for the settings it starts with and its models.
#[must_use]
pub fn discover(home: &Path) -> Launch {
    let mut first = control("1", &json!({"subtype":"get_settings"}));
    first.extend(control("2", &json!({"subtype":"initialize"})));
    launch(home, Vec::new(), first)
}

/// The models and default settings in Claude's replies to [`discover`], all served by the
/// provider its settings name.
///
/// # Errors
/// Invalid output, a failure, a refused request, or output that ends before both replies.
pub fn models(mut lines: impl Iterator<Item = io::Result<String>>) -> Result<Models> {
    let mut found: (Option<Vec<Model>>, Option<(Settings, String)>) = (None, None);
    loop {
        if let (Some(mut models), Some((default, provider))) = found {
            for model in &mut models {
                model.provider.clone_from(&provider);
            }
            return Ok(Models { models, default });
        }
        let line = lines
            .next()
            .context("Claude exited before listing its models")??;
        let Ok(record) = serde_json::from_str::<Value>(&line) else {
            bail!("Claude: {}", line.trim());
        };
        match record["type"].as_str() {
            Some("result") => bail!("{}", error_text(&record)),
            Some("control_response") => {}
            _ => continue,
        }
        let reply = &record["response"];
        ensure!(
            reply["subtype"] == "success",
            "Claude refused: {}",
            reply["error"].as_str().unwrap_or_default()
        );
        if reply["request_id"] == "1" {
            let provider = match reply["response"]["applied"]["apiProvider"].as_str() {
                Some("firstParty") | None => "anthropic",
                Some(other) => other,
            };
            found.1 = Some((settings(reply)?, provider.to_owned()));
            continue;
        }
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
            let efforts = if entry["supportsEffort"] == true {
                serde_json::from_value(entry["supportedEffortLevels"].clone())?
            } else {
                Vec::new()
            };
            match models.iter_mut().find(|model| model.id == id) {
                Some(model) => model.name = name,
                None => models.push(Model {
                    id: id.into(),
                    provider: String::new(),
                    name,
                    efforts,
                }),
            }
        }
        found.0 = Some(models);
    }
}

fn control(id: &str, request: &Value) -> Vec<u8> {
    write(&json!({"type":"control_request", "request_id":id, "request":request}))
}

/// Runs Claude with its configuration, login and conversations in `home`, ignoring the
/// user's Claude settings and the inherited `ANTHROPIC_*` and `CLAUDE*` variables.
fn launch(home: &Path, args: Vec<OsString>, first: Vec<u8>) -> Launch {
    let inherited = env::vars_os().map(|(key, _)| key).filter(|key| {
        key.to_str()
            .is_some_and(|k| k.starts_with("ANTHROPIC_") || k.starts_with("CLAUDE"))
    });
    Launch {
        program: PROGRAM.into(),
        args: ARGS.iter().map(OsString::from).chain(args).collect(),
        env: inherited
            .map(|key| (key, None))
            .chain([("CLAUDE_CONFIG_DIR".into(), Some(home.into()))])
            .collect(),
        first,
    }
}

/// The resolved model and effort in a `get_settings` reply.
fn settings(reply: &Value) -> Result<Settings> {
    let applied = &reply["response"]["applied"];
    Ok(Settings {
        model: applied["model"]
            .as_str()
            .context("Claude has no model")?
            .into(),
        effort: applied["effort"].as_str().unwrap_or_default().into(),
    })
}

impl Claude {
    /// Start the conversation of `session` with `settings`, or with the model and effort
    /// Claude chooses, resuming it once an earlier run reported [`Change::Saved`].
    ///
    /// Claude keeps its files in `home`, a directory of its own. The conversation ID is a
    /// UUID made from `session`.
    #[must_use]
    pub fn start(
        session: i64,
        saved: bool,
        home: &Path,
        settings: Option<&Settings>,
    ) -> (Self, Launch) {
        let conversation = format!("00000000-0000-4000-8000-{session:012x}");
        let name = if saved {
            format!("--resume={conversation}")
        } else {
            format!("--session-id={conversation}")
        };
        let mut args = Vec::new();
        if let Some(Settings { model, effort }) = settings {
            args.push(format!("--model={model}").into());
            if !effort.is_empty() {
                args.push(format!("--effort={effort}").into());
            }
        }
        args.push(name.into());
        let first = control("1", &json!({"subtype":"get_settings"}));
        let claude = Self {
            unsaved: (!saved).then_some(conversation),
            serial: 1,
            ..Self::default()
        };
        (claude, launch(home, args, first))
    }

    /// Encode a change to `settings`. Claude reports [`Change::Configured`] once it applies
    /// or refuses them.
    pub fn configure(&mut self, settings: &Settings) -> Vec<u8> {
        self.serial += 1;
        let id = self.serial.to_string();
        // A null effort clears it for a model that takes none.
        let effort = Some(&settings.effort).filter(|e| !e.is_empty());
        let request = json!({"subtype":"apply_flag_settings",
            "settings":{"model":settings.model, "effortLevel":effort}});
        self.configure = Some(id.clone());
        control(&id, &request)
    }

    /// Encode a prompt.
    #[must_use]
    pub fn prompt(&self, prompt: &str) -> Vec<u8> {
        write(&json!({"type":"user", "session_id":"",
            "message":{"role":"user", "content":prompt}}))
    }

    /// Encode a steer, which Claude takes into the work at its next opportunity, and
    /// remember it until Claude takes or drops it.
    pub fn steer(&mut self, steer: &str) -> Vec<u8> {
        // The UUID names the message in the conversation, which outlives this process.
        let uuid = uuid::Uuid::new_v4().to_string();
        let command = json!({"type":"user", "session_id":"", "uuid":uuid, "priority":"next",
            "message":{"role":"user", "content":steer}});
        self.steers.insert(uuid);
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
        // Claude can report a failure as plain text.
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            bail!("Claude: {}", line.trim());
        };
        match record["type"]
            .as_str()
            .context("missing Claude record type")?
        {
            "control_response" => self.reply(&record["response"], phase, out)?,
            "result" if phase == Phase::Starting => bail!("{}", error_text(&record)),
            "result" => self.result(&record),
            "command_lifecycle" => {
                let uuid = record["command_uuid"]
                    .as_str()
                    .context("missing Claude command UUID")?;
                match record["state"].as_str() {
                    Some("started") if self.steers.remove(uuid) => {
                        out.changes.push(Change::Taken);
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

    fn reply(&mut self, reply: &Value, phase: Phase, out: &mut Record<'_>) -> Result<()> {
        let id = reply["request_id"]
            .as_str()
            .context("missing Claude request ID")?;
        let success = reply["subtype"] == "success";
        if id == "1" && phase == Phase::Starting {
            ensure!(
                success,
                "Claude startup failed: {}",
                reply["error"].as_str().unwrap_or_default()
            );
            out.changes.push(Change::Ready(settings(reply)?));
        } else if self.configure.as_deref() == Some(id) {
            self.configure = None;
            out.changes.push(Change::Configured(if success {
                Ok(())
            } else {
                Err(reply["error"].as_str().unwrap_or("Claude refused").into())
            }));
        } else if self.interrupt.as_deref() == Some(id) {
            self.interrupt = None;
            if !success {
                out.changes.push(Change::InterruptFailed);
            }
        }
        Ok(())
    }

    fn result(&mut self, result: &Value) {
        let aborted = result["terminal_reason"]
            .as_str()
            .is_some_and(|reason| reason.starts_with("aborted"));
        let failed = result["is_error"] == true || result["subtype"] != "success";
        self.outcome = Some(if aborted {
            Outcome::Interrupted
        } else if failed {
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
                    let ix = out.add(Item::Tool {
                        name: block["name"]
                            .as_str()
                            .context("missing Claude tool name")?
                            .into(),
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
                Value::Array(blocks) => blocks.clone(),
                _ => bail!("invalid Claude tool result"),
            };
            out.changes.push(Change::ToolFinished(ix, status, result));
        }
        Ok(())
    }
}
