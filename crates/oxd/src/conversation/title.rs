//! What a session goes by, and who may change that.

use anyhow::{Result, bail};
use ox_protocol::SessionTitle;
use serde::{Deserialize, Serialize};

/// Who gave a session its title, from the one whose title anyone may replace to the one whose title
/// no other may.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) enum Titler {
    /// Nobody, so it is the start of the user's first prompt.
    #[default]
    Prompt,
    /// Ox, which had a model write it.
    Ox,
    /// The session's agent.
    Agent,
    /// The user, in an app or by asking the agent.
    User,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Title {
    /// Empty until the user's first prompt with text.
    pub text: String,
    pub by: Titler,
}

impl Title {
    /// Go by the first line of `prompt`, the user's, if there is no title yet. A blank one, as with
    /// only images, gives none.
    pub fn prompted(&mut self, prompt: &str) {
        if self.text.is_empty() {
            let line = prompt.trim_start().lines().next().unwrap_or_default();
            self.text = line.chars().take(SessionTitle::LONGEST).collect();
        }
    }

    /// Change it to `title`, which `by` gives. Fails if that may not replace the one there is.
    pub fn change(&mut self, title: SessionTitle, by: Titler) -> Result<()> {
        if by < self.by {
            bail!(if self.by == Titler::User {
                "the user chose this session’s title. Change it only if they ask you to, and then \
                 say so with asked"
            } else {
                "the agent has titled the session"
            });
        }
        self.text = title.into();
        self.by = by;
        Ok(())
    }
}

#[test]
fn only_the_user_replaces_every_title() {
    let titlers = [Titler::Ox, Titler::Agent, Titler::User];
    let title = |text: &str| SessionTitle::try_from(text.to_owned()).unwrap();
    for (place, by) in titlers.into_iter().enumerate() {
        for (rank, new) in titlers.into_iter().enumerate() {
            let mut current = Title::default();
            current.prompted("\n Current status?\nAnd then?");
            assert_eq!(current.text, "Current status?");
            current.change(title("Old"), by).unwrap();
            assert_eq!(current.change(title("New"), new).is_ok(), rank >= place);
            assert_eq!(current.text, if rank >= place { "New" } else { "Old" });
        }
    }
}
