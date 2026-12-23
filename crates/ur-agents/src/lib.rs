//! The harnesses this build runs, behind one interface. The only crate that names them.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io;
use std::path::Path;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use ur_acp::Acp;
use ur_claude::Claude;
use ur_harness::{Change, Item, Launch, Listed, Phase, ToolServer};
use ur_pi::Pi;

/// An agent program this build runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Harness {
    /// Pi.
    Pi,
    /// Claude Code.
    Claude,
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
    /// Pi and Claude Code, then the ACP agents the configuration at `config` lists, in its
    /// order. The first is the default. Without the file there are no ACP agents.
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
        let mut harnesses = vec![Self::Pi, Self::Claude];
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
                harnesses.iter().all(|h| h.id() != id),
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
        Ok(harnesses)
    }

    /// Stable ID, also the name of the harness's directory.
    #[must_use]
    pub fn id(&self) -> &str {
        match self {
            Self::Pi => ur_pi::ID,
            Self::Claude => ur_claude::ID,
            Self::Acp { id, .. } => id,
        }
    }

    /// Name to show.
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Self::Pi => ur_pi::NAME,
            Self::Claude => ur_claude::NAME,
            Self::Acp { name, .. } => name,
        }
    }
}

/// `env` as a launch sets it.
fn variables(env: &BTreeMap<String, String>) -> Vec<(OsString, Option<OsString>)> {
    env.iter()
        .map(|(key, value)| (key.into(), Some(value.into())))
        .collect()
}

/// Live protocol state for one agent process that is asked for its models and does no work.
#[derive(Debug)]
pub enum Listing {
    /// Pi's, which answers at once.
    Pi,
    /// Claude Code's, which answers at once.
    Claude,
    /// An ACP agent's state.
    Acp(ur_acp::Listing),
}

impl Listing {
    /// Ask `harness` which models it offers and what efforts each takes, outside any project.
    /// `home` is the harness's own directory, where it runs.
    #[must_use]
    pub fn start(harness: &Harness, home: &Path) -> (Self, Launch) {
        match harness {
            Harness::Pi => (Self::Pi, ur_pi::list_models(home)),
            Harness::Claude => (Self::Claude, ur_claude::list_models(home)),
            Harness::Acp { command, env, .. } => {
                let (listing, launch) = ur_acp::Listing::start(command, home);
                let env = variables(env);
                (Self::Acp(listing), Launch { env, ..launch })
            }
        }
    }

    /// Read one line of the agent's output, and return what to do about it, if anything.
    ///
    /// # Errors
    /// Invalid output, or the agent can't list its models.
    pub fn read(&mut self, line: &str) -> Result<Option<Listed>> {
        match self {
            Self::Pi => Ok(ur_pi::listed(line)?.map(Listed::Models)),
            Self::Claude => Ok(ur_claude::listed(line)?.map(Listed::Models)),
            Self::Acp(listing) => listing.read(line),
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
    /// An ACP agent's state.
    Acp(Acp),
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
        tools: &ToolServer,
    ) -> (Self, Launch) {
        match harness {
            Harness::Pi => {
                let (pi, launch) = Pi::start(session, home, tools);
                (Self::Pi(pi), launch)
            }
            Harness::Claude => {
                let (claude, launch) = Claude::start(session, conversation.is_some(), home, tools);
                (Self::Claude(claude), launch)
            }
            Harness::Acp { command, env, .. } => {
                let (acp, launch) = Acp::start(command, conversation, directory, tools);
                let env = variables(env);
                (Self::Acp(acp), Launch { env, ..launch })
            }
        }
    }

    /// Encode a change of `setting` to `value`, one the agent reported it offers. The agent
    /// reports [`Change::Configured`] once it applies or refuses it.
    pub fn configure(&mut self, setting: &str, value: &str) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.configure(setting, value),
            Self::Claude(claude) => claude.configure(setting, value),
            Self::Acp(acp) => acp.configure(setting, value),
        }
    }

    /// Encode a prompt.
    pub fn prompt(&mut self, prompt: &str) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.prompt(prompt),
            Self::Claude(claude) => claude.prompt(prompt),
            Self::Acp(acp) => acp.prompt(prompt),
        }
    }

    /// Encode the steer `id` for the running work. The agent reports [`Change::Taken`] with
    /// `id` when it takes the steer; [`Change::Finish`] drops steers not taken.
    pub fn steer(&mut self, id: i64, steer: &str) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.steer(id, steer),
            Self::Claude(claude) => claude.steer(id, steer),
            Self::Acp(acp) => {
                acp.steer(id, steer);
                Vec::new()
            }
        }
    }

    /// Encode an interrupt.
    pub fn interrupt(&mut self) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.interrupt(),
            Self::Claude(claude) => claude.interrupt(),
            Self::Acp(acp) => acp.interrupt(),
        }
    }

    /// Release, after an entire read, what the agent must be sent in answer.
    pub fn deferred(&mut self) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.deferred(),
            Self::Claude(claude) => claude.deferred(),
            Self::Acp(acp) => acp.deferred(),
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
            Self::Acp(acp) => acp.feed(bytes, phase, items, changes),
        }
    }
}
