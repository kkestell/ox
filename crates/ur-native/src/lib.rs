//! Ur's own agent, which runs models on a `ChatGPT` or `OpenCode` Go subscription or on `OpenRouter`,
//! and the adapter that reads it. The two talk in the JSON lines of [`wire`].

mod accounts;
mod adapter;
mod agent;
mod chatgpt;
mod conversation;
mod http;
mod opencode;
mod openrouter;
mod provider;
mod responses;
mod system;
mod tools;
mod wire;

#[cfg(test)]
mod tests;

pub use adapter::{Native, call_id, list_models, listed};
pub use agent::run;
pub use provider::providers;

/// Ur's ID for its own agent, also the name of its directory.
pub const ID: &str = "ur";

/// Executable, which is built with `urd` and stays beside it.
pub const PROGRAM: &str = "ur-agent";

/// Name to show.
pub const NAME: &str = "Ur";
