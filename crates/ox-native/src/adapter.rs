//! Reads the agent process for `oxd`: its launch, commands and the conversation changes its
//! events are.

use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use ox_harness::{
    Change, Choice, ImageData, Item, Launch, MODEL, Phase, Setting, ToolServer, ToolStatus,
};
use serde_json::{Map, Value, json};

use crate::PROGRAM;
use crate::tools::CALL_ID;
use crate::wire::{Command, Event, Model, Picture, Prompt, Question, Start};

/// The most bytes one event can have. The longest carries a tool's output.
const MAX_EVENT: usize = 64 << 20;

/// Live protocol state for one agent process.
#[derive(Debug, Default)]
pub struct Native {
    line: Vec<u8>,
    models: Vec<Model>,
    model: String,
    effort: String,
    /// The position of the text the model is adding to, and whether it is a thought.
    text: Option<(usize, bool)>,
    /// The positions of the turn's tool calls, by their IDs.
    calls: HashMap<String, usize>,
}

fn write(command: &Command) -> Vec<u8> {
    let mut line = serde_json::to_vec(command).expect("a command is JSON");
    line.push(b'\n');
    line
}

/// The agent process, given `first`.
fn launch(first: &Command) -> Launch {
    Launch {
        program: PROGRAM.into(),
        args: Vec::new(),
        env: Vec::new(),
        first: write(first),
    }
}

/// How to ask the agent, with its files in `home`, for its models. [`listed`] reads the answer.
#[must_use]
pub fn list_models(home: &Path) -> Launch {
    launch(&Command::List(home.into()))
}

/// The models the agent offers, if `line` of its output has them.
///
/// # Errors
/// Invalid output, or no account to run models on.
pub fn listed(line: &str) -> Result<Option<Vec<ox_harness::Model>>> {
    match event(line.as_bytes())? {
        Event::Models(models) => Ok(Some(offered(&models))),
        Event::Unready(error) => bail!(error),
        _ => Ok(None),
    }
}

/// How to have a small model of the provider of `model` answer `text` as `instructions` say, outside
/// any conversation. The agent's files are in `home`. [`answered`] reads the answer.
#[must_use]
pub fn ask(home: &Path, model: &str, instructions: &str, text: &str) -> Launch {
    launch(&Command::Ask(Question {
        home: home.into(),
        model: model.into(),
        instructions: instructions.into(),
        text: text.into(),
    }))
}

/// The model's answer, if `line` of the agent's output has it.
///
/// # Errors
/// Invalid output, or the model can't answer.
pub fn answered(line: &str) -> Result<Option<String>> {
    match event(line.as_bytes())? {
        Event::Answer(text) => Ok(Some(text)),
        Event::Unready(error) => bail!(error),
        _ => Ok(None),
    }
}

/// The ID of the call that the agent makes with an MCP request with the metadata `meta`, if it
/// made it.
#[must_use]
pub fn call_id(meta: &Map<String, Value>) -> Option<String> {
    Some(meta.get(CALL_ID)?.as_str()?.into())
}

fn event(line: &[u8]) -> Result<Event> {
    serde_json::from_slice(line).context("invalid agent event")
}

fn offered(models: &[Model]) -> Vec<ox_harness::Model> {
    let models = models.iter().map(|model| ox_harness::Model {
        id: model.id.clone(),
        name: model.name.clone(),
        efforts: model
            .efforts
            .iter()
            .map(|level| Choice::effort(level))
            .collect(),
    });
    models.collect()
}

fn prompt(text: &str, images: &[ImageData]) -> Prompt {
    let images = images.iter().map(|image| Picture {
        media_type: image.media_type,
        base64: image.base64.clone(),
    });
    Prompt {
        text: text.into(),
        images: images.collect(),
    }
}

impl Native {
    /// Start or resume the conversation of `session`, which the agent keeps in `home` with the
    /// user's accounts. `tools` is its server of Ox's tools.
    #[must_use]
    pub fn start(
        session: i64,
        home: &Path,
        tools: &ToolServer,
        skills: Option<&str>,
    ) -> (Self, Launch) {
        let start = Command::Start(Start {
            home: home.into(),
            session,
            program: tools.program.clone(),
            args: tools.args.clone(),
            skills: skills.map(Into::into),
        });
        (Self::default(), launch(&start))
    }

    fn settings(&self) -> Vec<Setting> {
        let (model, effort) = (self.model.clone(), self.effort.clone());
        Setting::on_model(&offered(&self.models), model, effort)
    }

    /// Encode a change of `setting`, the model or the effort, to `value`. A new model keeps the
    /// effort if it takes it. The agent reports [`Change::Configured`] once it applies it.
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        if setting == MODEL {
            value.clone_into(&mut self.model);
            let mut models = self.models.iter();
            if let Some(new) = models.find(|model| model.id == value)
                && !new.efforts.contains(&self.effort)
            {
                self.effort.clone_from(&new.effort);
            }
        } else {
            value.clone_into(&mut self.effort);
        }
        write(&Command::Configure {
            model: self.model.clone(),
            effort: self.effort.clone(),
        })
    }

    /// Encode a prompt with its images.
    #[must_use]
    pub fn prompt(&self, text: &str, images: &[ImageData]) -> Vec<u8> {
        write(&Command::Prompt(prompt(text, images)))
    }

    /// Encode the steer `id` with its images, which the agent takes at its next request to the
    /// model.
    #[must_use]
    pub fn steer(&self, id: i64, text: &str, images: &[ImageData]) -> Vec<u8> {
        write(&Command::Steer(id, prompt(text, images)))
    }

    /// Encode an interrupt, which also drops steers not yet taken.
    #[must_use]
    pub fn interrupt(&self) -> Vec<u8> {
        write(&Command::Interrupt)
    }

    /// Consume through the next LF, buffering any unfinished event.
    /// Apply the changes in order before feeding the next event.
    ///
    /// # Errors
    /// Oversized or invalid output stops decoding.
    pub fn feed(
        &mut self,
        bytes: &mut &[u8],
        phase: Phase,
        items: &[Item],
        changes: &mut Vec<Change>,
    ) -> Result<()> {
        let end = bytes.iter().position(|&byte| byte == b'\n');
        let (part, rest) = bytes.split_at(end.map_or(bytes.len(), |end| end + 1));
        *bytes = rest;
        ensure!(
            part.len() <= MAX_EVENT - self.line.len(),
            "agent event too long"
        );
        self.line.extend_from_slice(part);
        if end.is_some() {
            let event = event(&std::mem::take(&mut self.line))?;
            self.event(event, phase, items.len(), changes)?;
        }
        Ok(())
    }

    /// Give the changes that `event` is in `phase`, with `next` items so far.
    fn event(
        &mut self,
        event: Event,
        phase: Phase,
        next: usize,
        changes: &mut Vec<Change>,
    ) -> Result<()> {
        match event {
            Event::Ready {
                models,
                model,
                effort,
            } => {
                ensure!(phase == Phase::Starting, "the agent started twice");
                (self.models, self.model, self.effort) = (models, model, effort);
                changes.push(Change::Ready(self.settings()));
            }
            Event::Unready(error) => bail!(error),
            Event::Configured => {
                changes.push(Change::Settings(self.settings()));
                changes.push(Change::Configured(Ok(())));
            }
            Event::Usage(usage) => changes.push(Change::Usage(usage)),
            Event::Context(percent) => changes.push(Change::Context(Some(percent))),
            event => {
                ensure!(phase == Phase::Busy, "the agent worked without a prompt");
                self.worked(event, next, changes)?;
            }
        }
        Ok(())
    }

    /// Give the changes that `event`, which only work brings, is.
    fn worked(&mut self, event: Event, next: usize, changes: &mut Vec<Change>) -> Result<()> {
        // One kind of text ends where the other begins.
        if let Event::Text { thinking, .. } = &event
            && let Some((position, _)) = self.text.take_if(|(_, thought)| thought != thinking)
        {
            changes.push(Change::CompleteText(position));
        }
        match event {
            Event::Text { thinking, text } => {
                if let Some((position, _)) = self.text {
                    changes.push(Change::Append(position, text));
                } else {
                    self.text = Some((next, thinking));
                    changes.push(Change::Add(Item::Text {
                        text,
                        thinking,
                        complete: false,
                    }));
                }
            }
            Event::TextEnd => {
                let text = self.text.take();
                changes.extend(text.map(|(position, _)| Change::CompleteText(position)));
            }
            Event::Retry => self.text = None,
            Event::Call {
                id,
                name,
                arguments,
            } => {
                self.calls.insert(id.clone(), next);
                changes.push(Change::Add(Item::Tool {
                    id,
                    name,
                    arguments,
                    status: ToolStatus::Pending,
                    result: Vec::new(),
                }));
            }
            Event::CallStarted(id) => changes.push(Change::ToolStarted(self.position(&id)?)),
            Event::CallEnded { id, text, failed } => {
                let status = if failed {
                    ToolStatus::Failed
                } else {
                    ToolStatus::Succeeded
                };
                let result = vec![json!({"type":"text", "text":text})];
                changes.push(Change::ToolFinished(self.position(&id)?, status, result));
            }
            Event::Taken(id) => changes.push(Change::Taken(id)),
            Event::Finish(outcome) => {
                self.text = None;
                self.calls.clear();
                changes.push(Change::Finish(outcome));
            }
            _ => bail!("unexpected agent event"),
        }
        Ok(())
    }

    fn position(&self, call: &str) -> Result<usize> {
        (self.calls.get(call).copied()).context("the agent ran a call it didn’t announce")
    }
}
