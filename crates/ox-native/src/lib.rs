//! Ox's own agent, which runs models on a `ChatGPT` or `OpenCode` Go subscription or on `OpenRouter`,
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

pub use adapter::{Native, answered, ask, call_id, list_models, listed};
pub use agent::{delete, run};
pub use provider::providers;

/// Ox's ID for its own agent, also the name of its directory.
pub const ID: &str = "ox";

/// Executable, which is built with `oxd` and stays beside it.
pub const PROGRAM: &str = "ox-agent";

/// Name to show.
pub const NAME: &str = "Ox";
