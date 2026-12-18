use std::collections::HashMap;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};

use super::Command;
use super::session::{Item, Outcome, Session, State, ToolStatus};

pub(super) const ARGS: &[&str] = &[
    "--mode",
    "rpc",
    "--no-session",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--tools",
    "read,bash,edit,write",
];

// Pi repeats the entire run in one agent_end record.
const MAX_RECORD: usize = 64 << 20;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Pi {
    #[serde(skip)]
    line: Vec<u8>,
    serial: u64,
    prompt: Option<String>,
    abort: Abort,
    run: Run,
    outcome: Option<Outcome>,
    blocks: HashMap<usize, usize>,
    split: HashMap<usize, String>,
    calls: HashMap<String, usize>,
}

#[derive(Default, PartialEq, Serialize, Deserialize)]
enum Run {
    #[default]
    Idle,
    Active,
    Settled,
}

#[derive(Default, Serialize, Deserialize)]
enum Abort {
    #[default]
    None,
    Deferred,
    Sent(String),
}

fn write(command: &Value) -> Command {
    let mut line = command.to_string().into_bytes();
    line.push(b'\n');
    Command::Write(line)
}

impl Pi {
    pub fn start() -> (Self, Command) {
        let pi = Self {
            serial: 1,
            ..Self::default()
        };
        (pi, write(&json!({"id":"1", "type":"get_state"})))
    }

    pub fn can_handoff(&self) -> bool {
        self.prompt.is_none() && matches!(self.abort, Abort::None)
    }

    pub fn prompt(&mut self, prompt: &str) -> Command {
        self.serial += 1;
        self.prompt = Some(self.serial.to_string());
        write(&json!({"id":self.prompt, "type":"prompt", "message":prompt}))
    }

    pub fn interrupt(&mut self) -> Option<Command> {
        if self.run != Run::Active {
            self.abort = Abort::Deferred;
            return None;
        }
        self.serial += 1;
        let id = self.serial.to_string();
        let command = write(&json!({"id":id, "type":"abort"}));
        self.abort = Abort::Sent(id);
        Some(command)
    }

    pub fn feed(&mut self, bytes: &[u8], session: &mut Session) -> Result<Option<Command>> {
        for part in bytes.split_inclusive(|&b| b == b'\n') {
            ensure!(
                part.len() <= MAX_RECORD - self.line.len(),
                "Pi record too long"
            );
            self.line.extend_from_slice(part);
            if part.ends_with(b"\n") {
                let mut line = std::mem::take(&mut self.line);
                self.record(&line, session)?;
                line.clear();
                self.line = line;
            }
        }
        if matches!(self.abort, Abort::Deferred)
            && self.run == Run::Active
            && matches!(session.state, State::Interrupting(_))
        {
            return Ok(self.interrupt());
        }
        Ok(None)
    }

    fn record(&mut self, line: &[u8], session: &mut Session) -> Result<()> {
        let line = str::from_utf8(line)?;
        ensure!(line.trim_start().starts_with('{'), "expected a Pi object");
        let event: Event = serde_json::from_str(line).context("invalid Pi record")?;
        match event.r#type {
            "response" => self.reply(serde_json::from_str(line)?, session)?,
            "agent_settled" | "message_update" | "message_end"
                if matches!(session.state, State::Starting | State::Ready) =>
            {
                bail!("Pi sent work outside a run")
            }
            "agent_start" | "compaction_start" => {
                session.begin(None);
                self.run = Run::Active;
            }
            "turn_start" => self.calls.clear(),
            "message_update" => self.update(event.update.context("missing Pi update")?, session)?,
            "message_end" => {
                let message: Value =
                    serde_json::from_str(event.message.context("missing Pi message")?.get())?;
                if message["role"].as_str().context("missing Pi role")? == "assistant" {
                    self.message(&message, session)?;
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
                let Item::Tool { status, result, .. } = &mut session.items[ix] else {
                    unreachable!()
                };
                session.changed.insert(ix, None);
                if event.r#type == "tool_execution_start" {
                    ensure!(*status == ToolStatus::Pending, "unexpected Pi tool start");
                    *status = ToolStatus::Running;
                    session.dirty.push(ix);
                } else {
                    ensure!(*status == ToolStatus::Running, "Pi tool not running");
                    if event.r#type == "tool_execution_update" {
                        *result = execution
                            .partial_result
                            .context("missing Pi tool update")?
                            .content;
                    } else {
                        let content = execution.result.context("missing Pi tool result")?.content;
                        *status = match execution.is_error.context("missing Pi tool outcome")? {
                            false => ToolStatus::Succeeded,
                            true if execution.duration_ms.is_none() => ToolStatus::NotRun,
                            true => ToolStatus::Failed,
                        };
                        *result = content;
                        session.dirty.push(ix);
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
            && !matches!(self.abort, Abort::Sent(_))
        {
            self.abort = Abort::None;
            self.run = Run::Idle;
            self.calls.clear();
            self.blocks.clear();
            self.split.clear();
            session.finish(self.outcome.take().unwrap_or(Outcome::Completed));
        } else if event.r#type == "agent_settled" {
            session.close_items();
        }
        Ok(())
    }

    fn reply(&mut self, reply: Reply, session: &mut Session) -> Result<()> {
        let id = reply.id.as_str();
        match reply.command.as_str() {
            "get_state" if id == "1" && session.state == State::Starting => {
                ensure!(reply.success, "Pi startup failed");
                let model = &reply.data["model"];
                let available = |s: &Value| {
                    s.as_str()
                        .filter(|v| !v.is_empty() && *v != "unknown")
                        .map(str::to_owned)
                        .context("Pi has no model")
                };
                session.model = Some((
                    available(&model["provider"])?,
                    available(&model["id"])?,
                    reply.data["thinkingLevel"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                ));
                session.state = State::Ready;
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
            "abort" if matches!(&self.abort, Abort::Sent(sent) if sent == id) => {
                self.abort = Abort::None;
                if !reply.success
                    && let State::Interrupting(work) = session.state
                {
                    session.state = State::Working(work);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn text(
        &mut self,
        session: &mut Session,
        index: usize,
        thinking: bool,
        content: &str,
        append: bool,
    ) -> Result<()> {
        let ix = *self.blocks.entry(index).or_insert_with(|| {
            session.add(Item::Text {
                text: String::new(),
                thinking,
                complete: false,
            })
        });
        let Item::Text {
            text,
            thinking: kind,
            ..
        } = &mut session.items[ix]
        else {
            bail!("Pi changed block type")
        };
        ensure!(*kind == thinking, "Pi changed text type");
        if append {
            session.changed.entry(ix).or_insert(Some(text.len()));
            text.push_str(content);
        } else if !content.is_empty() && text != content {
            if content.starts_with(text.as_str()) {
                session.changed.entry(ix).or_insert(Some(text.len()));
            } else {
                session.changed.insert(ix, None);
            }
            content.clone_into(text);
        }
        Ok(())
    }

    fn tool(&mut self, session: &mut Session, index: usize, call: &Value) -> Result<()> {
        let id = call["id"].as_str().context("missing Pi tool ID")?;
        let name = call["name"].as_str().context("missing Pi tool name")?;
        let arguments = call.get("arguments").context("missing Pi tool arguments")?;
        if let Some(&ix) = self.blocks.get(&index) {
            ensure!(self.calls.get(id) == Some(&ix), "Pi changed tool ID");
            let Item::Tool {
                name: previous,
                arguments: args,
                ..
            } = &session.items[ix]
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
        let ix = session.add(Item::Tool {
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

    fn update(&mut self, update: Update<'_>, session: &mut Session) -> Result<()> {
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
                self.text(session, index, thinking, &fragment, true)?;
            }
            "text_end" | "thinking_end" => {
                self.split.remove(&index);
                let content = update.content.context("missing Pi block content")?;
                if !content.is_empty() {
                    self.text(session, index, thinking, &content, false)?;
                }
            }
            "toolcall_end" => self.tool(session, index, &update.tool_call)?,
            _ => {}
        }
        Ok(())
    }

    fn message(&mut self, message: &Value, session: &mut Session) -> Result<()> {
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
                    self.text(session, index, kind == "thinking", text, false)?;
                }
                Some("toolCall") => self.tool(session, index, block)?,
                _ => {}
            }
        }
        if matches!(reason, "stop" | "toolUse") {
            for &ix in self.blocks.values() {
                session.complete_text(ix);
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
    pi.feed(b"xx", &mut Session::new(true)).unwrap_err();
    assert_eq!(pi.line.len(), MAX_RECORD - 1);
}
