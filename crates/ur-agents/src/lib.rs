//! The harnesses this build runs, behind one interface. The only crate that names them.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::{self, Write};
use std::path::Path;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use ur_acp::Acp;
use ur_claude::Claude;
use ur_harness::{Change, Item, Launch, Models, Phase, Settings};

/// An agent program this build runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Harness {
    /// An agent the configuration lists, which speaks ACP.
    Acp {
        /// Stable ID, also the name of the agent's directory.
        id: String,
        /// Name to show.
        name: String,
        /// Program and arguments.
        command: Vec<String>,
        /// Variables to set for the agent.
        env: BTreeMap<String, String>,
    },
    /// Claude Code.
    Claude,
}

/// The configuration file, which the user writes.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    #[serde(default)]
    agents: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    name: String,
    command: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

fn variables(env: &BTreeMap<String, String>) -> Vec<(OsString, Option<OsString>)> {
    let variable = |(key, value): (&String, &String)| (key.into(), Some(value.into()));
    env.iter().map(variable).collect()
}

impl Harness {
    /// The ACP agents the configuration at `config` lists, in its order, then Claude Code.
    /// The first is the default. Without the file there are no ACP agents.
    ///
    /// # Errors
    /// An unreadable or invalid configuration.
    pub fn configured(config: &Path) -> Result<Vec<Self>> {
        let text = match std::fs::read_to_string(config) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => "{}".into(),
            text => text.with_context(|| format!("reading {}", config.display()))?,
        };
        let entries = serde_json::from_str::<Config>(&text)
            .with_context(|| format!("invalid {}", config.display()))?
            .agents;
        let mut harnesses = Vec::new();
        for Entry {
            id,
            name,
            command,
            env,
        } in entries
        {
            let valid = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
            ensure!(
                !id.is_empty() && id.chars().all(valid),
                "agent ID {id:?} is not letters, digits, - and _"
            );
            ensure!(
                id != ur_claude::ID && harnesses.iter().all(|h: &Self| h.id() != id),
                "two agents have the ID {id}"
            );
            ensure!(!command.is_empty(), "agent {id} has no command");
            for (key, value) in &env {
                ensure!(
                    !key.is_empty() && !key.contains(['=', '\0']) && !value.contains('\0'),
                    "agent {id} sets the invalid variable {key:?}"
                );
            }
            harnesses.push(Self::Acp {
                id,
                name,
                command,
                env,
            });
        }
        harnesses.push(Self::Claude);
        Ok(harnesses)
    }

    /// Stable ID, also the name of the harness's directory.
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Acp { id, .. } => id,
            Self::Claude => ur_claude::ID,
        }
    }

    /// Name to show.
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Self::Acp { name, .. } => name,
            Self::Claude => ur_claude::NAME,
        }
    }

    /// How to ask the harness, with its files in `home`, for its models.
    #[must_use]
    pub fn discover(&self, home: &Path) -> Launch {
        match self {
            Self::Acp { command, env, .. } => Launch {
                env: variables(env),
                ..ur_acp::discover(command)
            },
            Self::Claude => ur_claude::discover(home),
        }
    }

    /// The models in the output of [`Self::discover`], run in `home`, asking further on
    /// `input` as the harness needs.
    ///
    /// # Errors
    /// Invalid output, a failure the harness reports, or output that ends first.
    pub fn models(
        &self,
        home: &Path,
        lines: impl Iterator<Item = io::Result<String>>,
        input: impl Write,
    ) -> Result<Models> {
        match self {
            Self::Acp { .. } => ur_acp::models(home, lines, input),
            Self::Claude => ur_claude::models(lines),
        }
    }
}

/// Live protocol state for one agent process.
#[derive(Debug)]
pub enum Agent {
    /// An ACP agent's state.
    Acp(Acp),
    /// Claude Code's state.
    Claude(Claude),
}

impl Agent {
    /// Start the conversation of `session` in `directory`, or resume `conversation`, the
    /// one an earlier run reported with [`Change::Saved`], with `settings` or the harness's
    /// own choice. `home` is the harness's own directory.
    #[must_use]
    pub fn start(
        harness: &Harness,
        session: i64,
        conversation: Option<&str>,
        directory: &Path,
        home: &Path,
        settings: Option<&Settings>,
    ) -> (Self, Launch) {
        match harness {
            Harness::Acp { command, env, .. } => {
                let (acp, launch) = Acp::start(command, conversation, directory, settings);
                let env = variables(env);
                (Self::Acp(acp), Launch { env, ..launch })
            }
            Harness::Claude => {
                let saved = conversation.is_some();
                let (claude, launch) = Claude::start(session, saved, home, settings);
                (Self::Claude(claude), launch)
            }
        }
    }

    /// Encode a change to settings the harness offers. The agent reports
    /// [`Change::Configured`] once it applies or refuses them.
    pub fn configure(&mut self, settings: &Settings) -> Vec<u8> {
        match self {
            Self::Acp(acp) => acp.configure(settings),
            Self::Claude(claude) => claude.configure(settings),
        }
    }

    /// Encode a prompt.
    pub fn prompt(&mut self, prompt: &str) -> Vec<u8> {
        match self {
            Self::Acp(acp) => acp.prompt(prompt),
            Self::Claude(claude) => claude.prompt(prompt),
        }
    }

    /// Encode a steer for the running work. The agent reports [`Change::Taken`] when it
    /// takes the steer; [`Change::Finish`] drops steers not taken.
    pub fn steer(&mut self, steer: &str) -> Vec<u8> {
        match self {
            Self::Acp(acp) => {
                acp.steer(steer);
                Vec::new()
            }
            Self::Claude(claude) => claude.steer(steer),
        }
    }

    /// Encode an interrupt.
    pub fn interrupt(&mut self) -> Vec<u8> {
        match self {
            Self::Acp(acp) => acp.interrupt(),
            Self::Claude(claude) => claude.interrupt(),
        }
    }

    /// Release, after an entire read, what the agent must be sent in answer.
    pub fn deferred(&mut self) -> Vec<u8> {
        match self {
            Self::Acp(acp) => acp.deferred(),
            Self::Claude(_) => Vec::new(),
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
            Self::Acp(acp) => acp.feed(bytes, phase, items, changes),
            Self::Claude(claude) => claude.feed(bytes, phase, items, changes),
        }
    }
}
