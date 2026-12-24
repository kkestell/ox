//! The harnesses this build runs, behind one interface. The only crate that names them.

use std::path::Path;

use anyhow::{Context, Result};
use serde_json::Value;
use ur_claude::Claude;
use ur_harness::{Change, ImageData, Item, Launch, Model, Phase, ToolServer};
use ur_native::Native;
pub use ur_native::{login, run as run_agent};
use ur_pi::Pi;

/// Take the ID of the tool call that an agent program makes with the MCP request `params`, which
/// the call's [`Item::Tool`] has too. What is left is what the model asked for.
///
/// # Errors
/// If no harness gave the ID.
pub fn take_call_id(params: &mut Value) -> Result<String> {
    ur_pi::take_call_id(params)
        .or_else(|| ur_claude::call_id(params))
        .or_else(|| ur_native::call_id(params))
        .context("the agent program didn’t say which call this is")
}

/// An agent program this build runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Harness {
    /// Pi.
    Pi,
    /// Claude Code.
    Claude,
    /// Ur's own agent.
    Native,
}

impl Harness {
    /// Every harness, the default first.
    pub const ALL: [Self; 3] = [Self::Pi, Self::Claude, Self::Native];

    /// Stable ID, also the name of the harness's directory.
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Pi => ur_pi::ID,
            Self::Claude => ur_claude::ID,
            Self::Native => ur_native::ID,
        }
    }

    /// Name to show.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Pi => ur_pi::NAME,
            Self::Claude => ur_claude::NAME,
            Self::Native => ur_native::NAME,
        }
    }

    /// How to ask the harness which models it offers and what efforts each takes, outside any
    /// project. `home` is its own directory, where it runs. [`listed`](Self::listed) reads the
    /// answer.
    #[must_use]
    pub fn list_models(self, home: &Path) -> Launch {
        match self {
            Self::Pi => ur_pi::list_models(home),
            Self::Claude => ur_claude::list_models(home),
            Self::Native => ur_native::list_models(home),
        }
    }

    /// The models the harness offers, in its order, if `line` of its output has them. Empty if it
    /// offers no choice.
    ///
    /// # Errors
    /// Invalid output, or the harness can't list its models.
    pub fn listed(self, line: &str) -> Result<Option<Vec<Model>>> {
        match self {
            Self::Pi => ur_pi::listed(line),
            Self::Claude => ur_claude::listed(line),
            Self::Native => ur_native::listed(line),
        }
    }
}

/// Live protocol state for one agent process.
#[derive(Debug)]
pub enum Agent {
    /// Pi's state.
    Pi(Pi),
    /// Claude Code's state.
    Claude(Claude),
    /// The state of Ur's own agent.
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
            Harness::Pi => {
                let (pi, launch) = Pi::start(session, home, tools, skills);
                (Self::Pi(pi), launch)
            }
            Harness::Claude => {
                let (claude, launch) =
                    Claude::start(session, conversation.is_some(), home, tools, skills);
                (Self::Claude(claude), launch)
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
            Self::Pi(pi) => pi.configure(setting, value),
            Self::Claude(claude) => claude.configure(setting, value),
            Self::Native(native) => native.configure(setting, value),
        }
    }

    /// Encode a prompt with its images.
    pub fn prompt(&mut self, prompt: &str, images: &[ImageData]) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.prompt(prompt, images),
            Self::Claude(claude) => claude.prompt(prompt, images),
            Self::Native(native) => native.prompt(prompt, images),
        }
    }

    /// Encode the steer `id` with its images for the running work. The agent reports
    /// [`Change::Taken`] with `id` when it takes the steer; [`Change::Finish`] drops steers not
    /// taken.
    pub fn steer(&mut self, id: i64, steer: &str, images: &[ImageData]) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.steer(id, steer, images),
            Self::Claude(claude) => claude.steer(id, steer, images),
            Self::Native(native) => native.steer(id, steer, images),
        }
    }

    /// Encode an interrupt.
    pub fn interrupt(&mut self) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.interrupt(),
            Self::Claude(claude) => claude.interrupt(),
            Self::Native(native) => native.interrupt(),
        }
    }

    /// Release, after an entire read, what the agent must be sent in answer.
    pub fn deferred(&mut self) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.deferred(),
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
            Self::Pi(pi) => pi.feed(bytes, phase, items, changes),
            Self::Claude(claude) => claude.feed(bytes, phase, items, changes),
            Self::Native(native) => native.feed(bytes, phase, items, changes),
        }
    }
}
