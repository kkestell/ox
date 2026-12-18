//! Pi's RPC commands and the conversation changes reported by its output.

use std::borrow::Cow;
use std::collections::HashMap;
use std::env;
use std::ffi::OsString;
use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use ur_harness::{Change, Item, Launch, Outcome, Phase, ToolStatus};

/// Ur's ID for Pi, also the name of its directory.
pub const ID: &str = "pi";

/// Name to show.
pub const NAME: &str = "Pi";

/// Executable to find on the search path.
pub const PROGRAM: &str = "pi";

/// Whether Pi can interrupt work without exiting.
pub const INTERRUPTIBLE: bool = true;

/// Launch arguments for one conversation over RPC, before `--session <file>`.
const ARGS: &[&str] = &[
    "--mode",
    "rpc",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--tools",
    "read,bash,edit,write",
];

// Pi repeats the entire run in one agent_end record.
const MAX_RECORD: usize = 64 << 20;

/// Live RPC state for one Pi process.
#[derive(Debug, Default)]
pub struct Pi {
    line: Vec<u8>,
    serial: u64,
    prompt: Option<String>,
    /// Whether Pi has yet to echo the prompt as a user message.
    echo: bool,
    /// IDs of steers Pi has not answered.
    steering: Vec<String>,
    /// Steers Pi has not taken.
    steers: usize,
    abort: Abort,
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

impl Pi {
    /// Start or resume the conversation of `session`.
    ///
    /// Pi keeps its settings, logins, models and conversations in `home`, a directory of its
    /// own, and ignores the user's Pi configuration and the inherited `PI_*` variables.
    #[must_use]
    pub fn start(session: i64, home: &Path) -> (Self, Launch) {
        let pi = Self {
            serial: 1,
            ..Self::default()
        };
        let file = home.join("sessions").join(format!("{session}.jsonl"));
        let inherited = env::vars_os()
            .map(|(key, _)| key)
            .filter(|key| key.to_str().is_some_and(|k| k.starts_with("PI_")));
        let launch = Launch {
            program: PROGRAM,
            args: ARGS
                .iter()
                .map(OsString::from)
                .chain(["--session".into(), file.into()])
                .collect(),
            env: inherited
                .map(|key| (key, None))
                .chain([("PI_CODING_AGENT_DIR".into(), Some(home.into()))])
                .collect(),
            first: write(&json!({"id":"1", "type":"get_state"})),
        };
        (pi, launch)
    }

    /// Encode a prompt and remember the reply to expect.
    pub fn prompt(&mut self, prompt: &str) -> Vec<u8> {
        self.serial += 1;
        self.prompt = Some(self.serial.to_string());
        self.echo = true;
        write(&json!({"id":self.prompt, "type":"prompt", "message":prompt}))
    }

    /// Encode a steer, which Pi queues during a run and which starts a run when Pi is idle.
    pub fn steer(&mut self, steer: &str) -> Vec<u8> {
        self.serial += 1;
        let id = self.serial.to_string();
        let command = json!({"id":id, "type":"prompt", "message":steer,
            "streamingBehavior":"steer"});
        self.steering.push(id);
        self.steers += 1;
        write(&command)
    }

    /// Encode an abort that also drops steers not yet taken, or defer it until Pi starts
    /// the run.
    pub fn interrupt(&mut self) -> Option<Vec<u8>> {
        if self.run != Run::Active {
            self.abort = Abort::Deferred;
            return None;
        }
        // A plain abort leaves queued steers to the aborted run or the next one.
        self.serial += 2;
        let clear = (self.serial - 1).to_string();
        let id = self.serial.to_string();
        let mut command = write(&json!({"id":clear, "type":"clear_queue"}));
        command.extend(write(&json!({"id":id, "type":"abort"})));
        self.abort = Abort::Sent(id);
        Some(command)
    }

    /// Release a pending interrupt if the run is active after the entire read.
    pub fn deferred_interrupt(&mut self) -> Option<Vec<u8>> {
        if matches!(self.abort, Abort::Deferred) && self.run == Run::Active {
            return self.interrupt();
        }
        None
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
            "response" => self.reply(serde_json::from_str(line)?, phase, out)?,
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
                if message["role"] == "user" && !std::mem::take(&mut self.echo) && self.steers > 0 {
                    self.steers -= 1;
                    out.changes.push(Change::Taken);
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
            self.steers = 0;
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

    fn reply(&mut self, reply: Reply, phase: Phase, out: &mut Record<'_>) -> Result<()> {
        let id = reply.id.as_str();
        match reply.command.as_str() {
            "get_state" if id == "1" && phase == Phase::Starting => {
                ensure!(reply.success, "Pi startup failed");
                let model = &reply.data["model"];
                let available = |s: &Value| {
                    s.as_str()
                        .filter(|v| !v.is_empty() && *v != "unknown")
                        .map(str::to_owned)
                        .context("Pi has no model")
                };
                out.changes.push(Change::Ready((
                    available(&model["provider"])?,
                    available(&model["id"])?,
                    reply.data["thinkingLevel"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                )));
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
        let name = call["name"].as_str().context("missing Pi tool name")?;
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
