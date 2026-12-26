//! How to run an agent, conversation items, settings and the changes an agent reports to a
//! session.

use std::ffi::OsString;
use std::fmt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// A provider a harness can sign the user in to, even before it has an account.
#[derive(Debug)]
pub struct Provider {
    /// The argument to `urd login`, unique across harnesses.
    pub id: &'static str,
    /// Name to show.
    pub name: &'static str,
    /// Sign in interactively, given the harness's own directory.
    pub login: fn(&Path) -> anyhow::Result<()>,
}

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

impl fmt::Display for Outcome {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Completed => f.write_str("Turn completed."),
            Self::Interrupted => f.write_str("Turn interrupted."),
            Self::Truncated => f.write_str("Turn stopped at the output limit."),
            Self::Failed(error) => write!(f, "Turn failed: {error}"),
        }
    }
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

/// How a process ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChildExit {
    /// Normal exit with this code.
    Code(i32),
    /// Termination by this signal.
    Signal(i32),
}

/// Who wrote a message to an agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Author {
    /// The user.
    User,
    /// Ur itself.
    Ur,
    /// The session with this name, a parent or child of the one that gets the message.
    Session(String),
    /// Ur, telling that a shell command of the agent's ended. The text is what it printed.
    Command {
        /// The work that started it.
        work: usize,
        /// The label the agent gave the command.
        description: String,
        /// The command's ID.
        process: String,
        /// How it ended.
        exit: ChildExit,
        /// Whether it was asked to stop.
        stopped: bool,
    },
}

/// A format of image that every agent reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ImageType {
    /// PNG.
    #[serde(rename = "image/png")]
    Png,
    /// JPEG.
    #[serde(rename = "image/jpeg")]
    Jpeg,
    /// GIF.
    #[serde(rename = "image/gif")]
    Gif,
    /// WebP.
    #[serde(rename = "image/webp")]
    Webp,
}

/// An image of a message, without its contents, which only those that show it need.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Image {
    /// ID to read its contents by, never used for another.
    pub id: String,
    /// Its format.
    pub media_type: ImageType,
}

/// The contents of an image.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImageData {
    /// Their format.
    pub media_type: ImageType,
    /// The file in base64, as agents and clients exchange it.
    pub base64: String,
}

/// A message to an agent, which begins or steers its work. One yet to be saved holds the contents
/// of its images, `Message<ImageData>`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message<I = Image> {
    /// Its author.
    pub from: Author,
    /// What it says, which can be nothing if it has images.
    pub text: String,
    /// The images attached to it.
    pub images: Vec<I>,
    /// What the agent gets in place of the text, if that runs a skill.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
}

/// One conversation item, identified by its position within the session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Item {
    /// A message the agent took.
    Message(Message),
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
        /// The agent program's ID for the call, unique within the turn. Ur's tool server gets it
        /// with the call.
        id: String,
        /// Tool name.
        name: String,
        /// Call arguments.
        arguments: serde_json::Value,
        /// Execution status.
        status: ToolStatus,
        /// Result content, empty before completion or when Ur has its own output for a success.
        result: Vec<serde_json::Value>,
    },
    /// End of one piece of work.
    Outcome(Outcome),
}

/// A value a setting takes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    /// ID to choose it by.
    pub value: String,
    /// Name to show.
    pub name: String,
}

/// A setting of a conversation, as its agent reports it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Setting {
    /// ID to change it by.
    pub id: String,
    /// Name to show.
    pub name: String,
    /// The current value.
    pub value: String,
    /// The values it takes, in the agent's order. None yet if another session chose the value
    /// and the agent has not started.
    pub choices: Vec<Choice>,
}

impl Choice {
    /// The effort level `level`, as agents name it.
    #[must_use]
    pub fn effort(level: &str) -> Self {
        let mut chars = level.chars();
        let first = chars.next().map(|c| c.to_uppercase().to_string());
        Self {
            value: level.into(),
            name: first.unwrap_or_default() + chars.as_str(),
        }
    }
}

/// A model an agent offers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    /// ID to choose it by, as the value of the setting [`MODEL`].
    pub id: String,
    /// Name to show.
    pub name: String,
    /// Values the setting [`EFFORT`] takes on it, in the agent's order. None if it takes no
    /// effort.
    pub efforts: Vec<Choice>,
}

/// ID of every agent's setting for the model.
pub const MODEL: &str = "model";

/// ID of every agent's setting for the model's reasoning effort.
pub const EFFORT: &str = "effort";

impl Setting {
    /// The settings of a conversation on `model` at `effort`, with an agent that offers
    /// `models`. The effort is left out if the model takes none.
    #[must_use]
    pub fn on_model(models: &[Model], model: String, effort: String) -> Vec<Self> {
        let on = models.iter().find(|offered| offered.id == model);
        let efforts = on.map_or(&[][..], |on| &on.efforts);
        let choices = models.iter().map(|offered| Choice {
            value: offered.id.clone(),
            name: offered.name.clone(),
        });
        let effort = (!efforts.is_empty()).then(|| Self {
            id: EFFORT.into(),
            name: "Effort".into(),
            value: effort,
            choices: efforts.into(),
        });
        let model = Self {
            id: MODEL.into(),
            name: "Model".into(),
            value: model,
            choices: choices.collect(),
        };
        [model].into_iter().chain(effort).collect()
    }
}

/// One limit of a subscription.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageLimit {
    /// How long it counts use before it resets.
    pub seconds: u64,
    /// The percentage of it used.
    pub used: u32,
    /// When it resets, in milliseconds since the Unix epoch.
    pub resets: u64,
}

/// How much of a subscription is used, as its provider last told an agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Usage {
    /// ID of the agent program that runs on the subscription.
    pub harness: String,
    /// What the IDs of the models it pays for begin with.
    pub models: String,
    /// Its limits, the shortest first.
    pub limits: Vec<UsageLimit>,
    /// Its resets to claim, unless it has none ever or the adapter doesn't know yet.
    pub resets: Option<Resets>,
}

/// The resets of a subscription's limits that the user has to claim before they expire.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resets {
    /// The subscription's name to show.
    pub subscription: String,
    /// The page where the user sees and claims them.
    pub page: String,
    /// Those not known to be claimed or expired.
    pub offers: Vec<Reset>,
    /// Why there may be others, if the adapter couldn't find out.
    pub failure: Option<String>,
}

/// A reset to claim.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reset {
    /// Unique among the subscription's.
    pub id: String,
    /// Whether the user's account is known to have it. Otherwise it was announced, and the account
    /// may not have it or no longer.
    pub certain: bool,
    /// When it expires, if known.
    pub expires: Option<Expiry>,
}

/// When a reset expires.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Expiry {
    /// The last it can be claimed, in milliseconds since the Unix epoch.
    pub at: u64,
    /// The date alone, such as `2026-12-10`, if the time of day isn't known. `at` is then its end.
    pub day: Option<String>,
}

/// Apply in order. Positions count from zero in the session's item list.
#[derive(Debug)]
pub enum Change {
    /// Startup succeeded with these settings.
    Ready(Vec<Setting>),
    /// The settings the last configuration left, which [`Change::Configured`] follows.
    Settings(Vec<Setting>),
    /// The agent applied the setting last configured, or refused it for this reason.
    Configured(Result<(), String>),
    /// Work began, possibly without a user prompt.
    Begin,
    /// The agent refused the interrupt.
    InterruptFailed,
    /// The agent took the steer given to it under this ID into the conversation.
    Taken(i64),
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
    /// Record the final status and result for this call.
    ToolFinished(usize, ToolStatus, Vec<serde_json::Value>),
    /// Close open items and end the current work. The agent no longer holds steers not taken.
    Finish(Outcome),
    /// The agent saved its conversation under this ID; later launches resume it.
    Saved(String),
    /// How much of the subscription the agent runs on is used, or why the agent couldn't tell.
    Usage(Result<Usage, String>),
}

/// The MCP server, on its standard streams, that gives one agent Ur's tools.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToolServer {
    /// Executable.
    pub program: PathBuf,
    /// Arguments.
    pub args: Vec<String>,
    /// What the model must know to use the tools. The server also gives them to its client.
    pub instructions: String,
}

/// How to run one agent.
#[derive(Debug)]
pub struct Launch {
    /// Executable to find beside `urd` or on the search path.
    pub program: String,
    /// Arguments.
    pub args: Vec<OsString>,
    /// Variables to set, or to remove when `None`, in order.
    pub env: Vec<(OsString, Option<OsString>)>,
    /// First input: the queries whose replies continue startup.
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
