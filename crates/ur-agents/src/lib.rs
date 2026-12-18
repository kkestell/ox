//! The harnesses this build runs, behind one interface. The only crate that names them.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use ur_acp::Acp;
use ur_claude::Claude;
use ur_harness::{Change, Item, Launch, Phase};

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
    /// one an earlier run reported with [`Change::Saved`]. `home` is the harness's own
    /// directory.
    #[must_use]
    pub fn start(
        harness: &Harness,
        session: i64,
        conversation: Option<&str>,
        directory: &Path,
        home: &Path,
    ) -> (Self, Launch) {
        match harness {
            Harness::Acp { command, env, .. } => {
                let (acp, launch) = Acp::start(command, conversation, directory);
                let variable = |(key, value): (&String, &String)| (key.into(), Some(value.into()));
                let env = env.iter().map(variable).collect();
                (Self::Acp(acp), Launch { env, ..launch })
            }
            Harness::Claude => {
                let (claude, launch) = Claude::start(session, conversation.is_some(), home);
                (Self::Claude(claude), launch)
            }
        }
    }

    /// Encode a change of `setting` to `value`, one the agent reported it offers. The agent
    /// reports [`Change::Configured`] once it applies or refuses it.
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        match self {
            Self::Acp(acp) => acp.configure(setting, value),
            Self::Claude(claude) => claude.configure(setting, value),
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
            Self::Claude(claude) => claude.deferred(),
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
