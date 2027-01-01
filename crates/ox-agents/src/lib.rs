//! The harnesses this build runs, behind one interface. The only crate that names them.

use std::io;
use std::path::Path;

use anyhow::{Context, Result};
use ox_claude::Claude;
use ox_harness::{Change, ImageData, Item, Launch, Model, Phase, Provider, ToolServer};
use ox_native::Native;
use serde_json::{Map, Value};

/// Every sign-in this build offers, with the harness that owns it.
pub fn providers() -> impl Iterator<Item = (Harness, Provider)> {
    Harness::ALL.into_iter().flat_map(|harness| {
        let offered = match harness {
            Harness::Native => ox_native::providers(),
            Harness::Claude => ox_claude::providers(),
        };
        offered.into_iter().map(move |provider| (harness, provider))
    })
}

/// Resolve the argument of `oxd login`.
///
/// # Errors
/// If no harness offers `id`.
pub fn provider(id: &str) -> Result<(Harness, Provider)> {
    providers()
        .find(|(_, provider)| provider.id == id)
        .with_context(|| {
            let ids: Vec<_> = providers().map(|(_, provider)| provider.id).collect();
            format!("no provider {id}, only {}", ids.join(", "))
        })
}

#[test]
fn provider_ids_are_unique_across_harnesses() {
    let mut ids = std::collections::HashSet::new();
    for (_, provider) in providers() {
        assert!(
            ids.insert(provider.id),
            "duplicate provider {}",
            provider.id
        );
    }
}

/// The ID of the tool call that an agent program makes with an MCP request, by the
/// request's metadata. The call's [`Item::Tool`] has it too.
///
/// # Errors
/// If no harness gave the ID.
pub fn call_id(meta: &Map<String, Value>) -> Result<String> {
    ox_native::call_id(meta)
        .or_else(|| ox_claude::call_id(meta))
        .context("the agent program didn’t say which call this is")
}

/// An agent program this build runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Harness {
    /// Ox's own agent.
    Native,
    /// Claude Code.
    Claude,
}

impl Harness {
    /// Every harness, the default first.
    pub const ALL: [Self; 2] = [Self::Native, Self::Claude];

    /// Stable ID, also the name of the harness's directory.
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Claude => ox_claude::ID,
            Self::Native => ox_native::ID,
        }
    }

    /// Name to show.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Claude => ox_claude::NAME,
            Self::Native => ox_native::NAME,
        }
    }

    /// How to ask the harness which models it offers and what efforts each takes, outside any
    /// project. `home` is its own directory, where it runs. [`listed`](Self::listed) reads the
    /// answer.
    #[must_use]
    pub fn list_models(self, home: &Path) -> Launch {
        match self {
            Self::Claude => ox_claude::list_models(home),
            Self::Native => ox_native::list_models(home),
        }
    }

    /// The models the harness offers, in its order, if `line` of its output has them. Empty if it
    /// offers no choice.
    ///
    /// # Errors
    /// Invalid output, or the harness can't list its models.
    pub fn listed(self, line: &str) -> Result<Option<Vec<Model>>> {
        match self {
            Self::Claude => ox_claude::listed(line),
            Self::Native => ox_native::listed(line),
        }
    }

    /// How to have a small model answer `text` as `instructions` say, outside any conversation and
    /// project: one of the provider of `model`, on which a conversation of the harness runs.
    /// `home` is the harness's own directory, where it runs. [`answered`](Self::answered) reads
    /// the answer.
    #[must_use]
    pub fn ask(self, home: &Path, model: &str, instructions: &str, text: &str) -> Launch {
        match self {
            // Claude Code has one provider.
            Self::Claude => ox_claude::ask(home, instructions, text),
            Self::Native => ox_native::ask(home, model, instructions, text),
        }
    }

    /// The model's answer, if `line` of the harness's output has it.
    ///
    /// # Errors
    /// Invalid output, or the model can't answer.
    pub fn answered(self, line: &str) -> Result<Option<String>> {
        match self {
            Self::Claude => ox_claude::answered(line),
            Self::Native => ox_native::answered(line),
        }
    }

    /// Delete what the harness saved of the conversation of `session`, whose agent has ended, if
    /// anything. `home` is its own directory.
    ///
    /// # Errors
    /// A file can't be deleted.
    pub fn delete(self, home: &Path, session: i64) -> io::Result<()> {
        match self {
            Self::Claude => ox_claude::delete(home, session),
            Self::Native => ox_native::delete(home, session),
        }
    }
}

/// Live protocol state for one agent process.
#[derive(Debug)]
pub enum Agent {
    /// Claude Code's state.
    Claude(Box<Claude>),
    /// The state of Ox's own agent.
    Native(Native),
}

impl Agent {
    /// Start the conversation of `session`, or resume `conversation`, the one an earlier run
    /// reported with [`Change::Saved`]. `home` is the harness's own directory, and `skills` what the
    /// model must know to use the skills installed.
    #[must_use]
    pub fn start(
        harness: Harness,
        session: i64,
        conversation: Option<&str>,
        home: &Path,
        tools: &ToolServer,
        skills: Option<&str>,
    ) -> (Self, Launch) {
        match harness {
            Harness::Claude => {
                let (claude, launch) =
                    Claude::start(session, conversation.is_some(), home, tools, skills);
                (Self::Claude(Box::new(claude)), launch)
            }
            Harness::Native => {
                let (native, launch) = Native::start(session, home, tools, skills);
                (Self::Native(native), launch)
            }
        }
    }

    /// Encode a change of `setting` to `value`, one the agent reported it offers. The agent
    /// reports [`Change::Configured`] once it applies or refuses it.
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        match self {
            Self::Claude(claude) => claude.configure(setting, value),
            Self::Native(native) => native.configure(setting, value),
        }
    }

    /// Encode a prompt with its images.
    pub fn prompt(&mut self, prompt: &str, images: &[ImageData]) -> Vec<u8> {
        match self {
            Self::Claude(claude) => claude.prompt(prompt, images),
            Self::Native(native) => native.prompt(prompt, images),
        }
    }

    /// Encode the steer `id` with its images for the running work. The agent reports
    /// [`Change::Taken`] with `id` when it takes the steer; [`Change::Finish`] drops steers not
    /// taken.
    pub fn steer(&mut self, id: i64, steer: &str, images: &[ImageData]) -> Vec<u8> {
        match self {
            Self::Claude(claude) => claude.steer(id, steer, images),
            Self::Native(native) => native.steer(id, steer, images),
        }
    }

    /// Encode an interrupt.
    pub fn interrupt(&mut self) -> Vec<u8> {
        match self {
            Self::Claude(claude) => claude.interrupt(),
            Self::Native(native) => native.interrupt(),
        }
    }

    /// Release, after an entire read, what the agent must be sent in answer.
    pub fn deferred(&mut self) -> Vec<u8> {
        match self {
            Self::Claude(claude) => claude.deferred(),
            Self::Native(_) => Vec::new(),
        }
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
        match self {
            Self::Claude(claude) => claude.feed(bytes, phase, items, changes),
            Self::Native(native) => native.feed(bytes, phase, items, changes),
        }
    }
}
