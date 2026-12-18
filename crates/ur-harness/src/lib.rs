//! How to run an agent, conversation items, models and the changes an agent reports to a
//! session.

use std::ffi::OsString;

use serde::{Deserialize, Serialize};

/// How one piece of work finished.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Outcome {
    /// Normal completion.
    Completed,
    /// Interrupted during work.
    Interrupted,
    /// Output limit reached.
    Truncated,
    /// Work failed for this reason.
    Failed(String),
}

/// Progress of a tool call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ToolStatus {
    /// Requested, not yet started.
    Pending,
    /// Execution started.
    Running,
    /// Successful result.
    Succeeded,
    /// Execution failed.
    Failed,
    /// Never executed.
    NotRun,
    /// The outcome is unknown; execution may or may not have started.
    Unknown,
}

/// One conversation item, identified by its position within the session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Item {
    /// Submitted prompt.
    User(String),
    /// Assistant output.
    Text {
        /// Block content so far.
        text: String,
        /// Thought rather than answer.
        thinking: bool,
        /// Whether the agent finished this block.
        complete: bool,
    },
    /// One call, updated in place as it runs.
    Tool {
        /// Tool name.
        name: String,
        /// Call arguments.
        arguments: serde_json::Value,
        /// Execution status.
        status: ToolStatus,
        /// Result content so far.
        result: Vec<serde_json::Value>,
    },
    /// End of one piece of work.
    Outcome(Outcome),
}

/// A model and effort level, by the harness's own IDs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// Model ID.
    pub model: String,
    /// Effort level, empty for a model that takes none.
    pub effort: String,
}

/// A model a harness offers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    /// ID to choose it by.
    pub id: String,
    /// Who serves it, as the harness names it, or empty when the harness names no one.
    pub provider: String,
    /// Name to show.
    pub name: String,
    /// Effort levels it takes, none if it takes no effort.
    pub efforts: Vec<String>,
}

/// The models a harness offers and the settings it starts with when given none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Models {
    /// Every model, in the harness's order.
    pub models: Vec<Model>,
    /// Settings of a session started without any.
    pub default: Settings,
}

impl Models {
    /// Whether the harness offers `settings`.
    #[must_use]
    pub fn offers(&self, settings: &Settings) -> bool {
        self.models.iter().any(|model| {
            model.id == settings.model
                && (model.efforts.contains(&settings.effort)
                    || model.efforts.is_empty() && settings.effort.is_empty())
        })
    }
}

/// What model discovery needs after a line of output.
#[derive(Debug)]
pub enum Discovered {
    /// The next line.
    Read,
    /// To write these bytes, then read on.
    Write(Vec<u8>),
    /// Nothing more: the harness offers these.
    Done(Models),
}

/// Apply in order. Positions count from zero in the session's item list.
#[derive(Debug)]
pub enum Change {
    /// Startup succeeded with these settings.
    Ready(Settings),
    /// The agent applied the settings last configured, or refused them for this reason.
    Configured(Result<(), String>),
    /// Work began, possibly without a user prompt.
    Begin,
    /// The agent refused the interrupt.
    InterruptFailed,
    /// The agent took the oldest steer not yet taken into the conversation.
    Taken,
    /// Add an item at the end of the conversation.
    Add(Item),
    /// Extend the text at this position.
    Append(usize, String),
    /// Replace the text at this position.
    ReplaceText(usize, String),
    /// Mark the block complete if it is text.
    CompleteText(usize),
    /// Execution began for this call.
    ToolStarted(usize),
    /// Replace the partial result for this call.
    ToolProgress(usize, Vec<serde_json::Value>),
    /// Record the final status and result for this call.
    ToolFinished(usize, ToolStatus, Vec<serde_json::Value>),
    /// Close open items while still waiting for the agent to accept new work.
    CloseItems,
    /// Close open items, drop steers not taken and end the current work.
    Finish(Outcome),
    /// The agent saved its conversation; later launches resume it.
    Saved,
}

/// How to run one agent.
#[derive(Debug)]
pub struct Launch {
    /// Executable to find on the search path.
    pub program: &'static str,
    /// Arguments.
    pub args: Vec<OsString>,
    /// Variables to set, or to remove when `None`, in order.
    pub env: Vec<(OsString, Option<OsString>)>,
    /// First input, a query whose reply ends startup or begins discovery.
    pub first: Vec<u8>,
}

/// Session state needed to interpret a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// Waiting for the startup reply.
    Starting,
    /// Can accept a prompt.
    Ready,
    /// Processing or draining work.
    Busy,
}
