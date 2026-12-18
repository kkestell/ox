//! The harnesses this build runs, behind one interface. The only crate that names them.

use std::path::Path;

use anyhow::Result;
use ur_claude::Claude;
use ur_harness::{Change, Discovered, Item, Launch, Phase, Settings};
use ur_pi::Pi;

/// An agent program this build runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Harness {
    /// Pi.
    Pi,
    /// Claude Code.
    Claude,
}

impl Harness {
    /// Every harness, the default first.
    pub const ALL: [Self; 2] = [Self::Pi, Self::Claude];

    /// The harness with this ID.
    #[must_use]
    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|harness| harness.id() == id)
    }

    /// Stable ID, also the name of the harness's directory.
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Pi => ur_pi::ID,
            Self::Claude => ur_claude::ID,
        }
    }

    /// Name to show.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Pi => ur_pi::NAME,
            Self::Claude => ur_claude::NAME,
        }
    }

    /// Whether the harness can interrupt work without exiting.
    #[must_use]
    pub fn interruptible(self) -> bool {
        match self {
            Self::Pi => ur_pi::INTERRUPTIBLE,
            Self::Claude => ur_claude::INTERRUPTIBLE,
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
}

impl Agent {
    /// Start or resume the conversation of `session` in `home`, the harness's own directory,
    /// with `settings` or the harness's own choice. `saved` is whether an earlier run
    /// reported [`Change::Saved`].
    #[must_use]
    pub fn start(
        harness: Harness,
        session: i64,
        saved: bool,
        home: &Path,
        settings: Option<&Settings>,
    ) -> (Self, Launch) {
        match harness {
            Harness::Pi => {
                let (pi, launch) = Pi::start(session, home, settings);
                (Self::Pi(pi), launch)
            }
            Harness::Claude => {
                let (claude, launch) = Claude::start(session, saved, home, settings);
                (Self::Claude(claude), launch)
            }
        }
    }

    /// Encode a change to settings the harness offers. The agent reports
    /// [`Change::Configured`] once it applies or refuses them.
    pub fn configure(&mut self, settings: &Settings) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.configure(settings),
            Self::Claude(claude) => claude.configure(settings),
        }
    }

    /// The harness this agent runs.
    #[must_use]
    pub fn harness(&self) -> Harness {
        match self {
            Self::Pi(_) => Harness::Pi,
            Self::Claude(_) => Harness::Claude,
        }
    }

    /// Encode a prompt.
    pub fn prompt(&mut self, prompt: &str) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.prompt(prompt),
            Self::Claude(claude) => claude.prompt(prompt),
        }
    }

    /// Encode a steer for the running work. The agent reports [`Change::Taken`] when it
    /// takes the steer; [`Change::Finish`] drops steers not taken.
    pub fn steer(&mut self, steer: &str) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.steer(steer),
            Self::Claude(claude) => claude.steer(steer),
        }
    }

    /// Encode an interrupt, or `None` when the agent sends it later from [`Self::deferred`].
    pub fn interrupt(&mut self) -> Option<Vec<u8>> {
        match self {
            Self::Pi(pi) => pi.interrupt(),
            Self::Claude(claude) => Some(claude.interrupt()),
        }
    }

    /// Release, after an entire read, commands deferred until the agent can take them.
    pub fn deferred(&mut self) -> Vec<u8> {
        match self {
            Self::Pi(pi) => pi.deferred(),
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
            Self::Pi(pi) => pi.feed(bytes, phase, items, changes),
            Self::Claude(claude) => claude.feed(bytes, phase, items, changes),
        }
    }
}

/// Discovery of the models a harness offers.
#[derive(Debug)]
pub enum Discovery {
    /// Pi's discovery.
    Pi(ur_pi::Discovery),
    /// Claude Code's discovery.
    Claude(ur_claude::Discovery),
}

impl Discovery {
    /// Discover the models `harness` offers with its files in `home`.
    #[must_use]
    pub fn start(harness: Harness, home: &Path) -> (Self, Launch) {
        match harness {
            Harness::Pi => {
                let (pi, launch) = ur_pi::Discovery::start(home);
                (Self::Pi(pi), launch)
            }
            Harness::Claude => {
                let (claude, launch) = ur_claude::Discovery::start(home);
                (Self::Claude(claude), launch)
            }
        }
    }

    /// Read one line of the harness's output.
    ///
    /// # Errors
    /// Invalid output or a failure the harness reports.
    pub fn feed(&mut self, line: &str) -> Result<Discovered> {
        match self {
            Self::Pi(pi) => pi.feed(line),
            Self::Claude(claude) => claude.feed(line),
        }
    }
}
