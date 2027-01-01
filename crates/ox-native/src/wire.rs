//! What the agent process reads and writes, one JSON object per line.

use std::path::PathBuf;

use ox_harness::{ImageType, Outcome, Usage};
use serde::{Deserialize, Serialize};

/// An image of a message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Picture {
    pub media_type: ImageType,
    pub base64: String,
}

/// What the user, or Ox for them, tells the model.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prompt {
    pub text: String,
    pub images: Vec<Picture>,
}

/// A model the agent can run on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    /// The provider's ID and its own for the model, as `provider/model`.
    pub id: String,
    pub name: String,
    /// The efforts it takes, none if it takes no effort.
    pub efforts: Vec<String>,
    /// The effort it runs at unless told another, empty if it takes none.
    pub effort: String,
    /// The tokens a conversation can have, 0 if its provider doesn't say.
    pub context: u64,
    /// Whether it reads images.
    pub images: bool,
}

/// How the agent works for one session.
#[derive(Debug, Serialize, Deserialize)]
pub struct Start {
    /// The directory of accounts and conversations.
    pub home: PathBuf,
    pub session: i64,
    /// The tool server's program.
    pub program: PathBuf,
    pub args: Vec<String>,
    /// What the model must know to use the skills installed.
    pub skills: Option<String>,
}

/// What to ask a model outside any conversation.
#[derive(Debug, Serialize, Deserialize)]
pub struct Question {
    /// The directory of accounts.
    pub home: PathBuf,
    /// A model of the provider to ask, whose small model answers if it offers one.
    pub model: String,
    /// How to answer.
    pub instructions: String,
    pub text: String,
}

/// What the agent process is told. The first is [`List`](Self::List), [`Ask`](Self::Ask) or
/// [`Start`](Self::Start).
#[derive(Debug, Serialize, Deserialize)]
pub enum Command {
    /// List the models the accounts in this directory offer, and exit.
    List(PathBuf),
    /// Have a model answer this, and exit.
    Ask(Question),
    /// Serve a session.
    Start(Start),
    /// Run on this model, or at this effort, from the next prompt on.
    Configure { model: String, effort: String },
    /// Work on this. Only given when no work is under way.
    Prompt(Prompt),
    /// Take this into the work, at the next request to the model.
    Steer(i64, Prompt),
    /// End the work.
    Interrupt,
}

/// What the agent process tells.
#[derive(Debug, Serialize, Deserialize)]
pub enum Event {
    /// The models there are, the answer to [`Command::List`].
    Models(Vec<Model>),
    /// What the model said, the answer to [`Command::Ask`].
    Answer(String),
    /// The agent takes prompts and runs on this model.
    Ready {
        models: Vec<Model>,
        model: String,
        effort: String,
    },
    /// Startup failed for this reason, or there is no answer.
    Unready(String),
    /// The answer to [`Command::Configure`].
    Configured,
    /// The steer with this ID is in the conversation.
    Taken(i64),
    /// The model said or thought this next.
    Text { thinking: bool, text: String },
    /// The model finished what it was saying or thinking.
    TextEnd,
    /// The model's answer broke off, and it begins again.
    Retry,
    /// The model calls a tool.
    Call {
        id: String,
        name: String,
        arguments: serde_json::Value,
    },
    /// The tool call with this ID runs.
    CallStarted(String),
    /// The tool call with this ID ended with this text.
    CallEnded {
        id: String,
        text: String,
        failed: bool,
    },
    /// The work ended. Steers not taken are dropped.
    Finish(Outcome),
    /// The percentage of the model's context window that the conversation takes up as of its answer.
    Context(u32),
    /// How much of the model's subscription is used, or why that is unknown.
    Usage(Result<Usage, String>),
}
