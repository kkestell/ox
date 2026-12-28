use serde::{Deserialize, Serialize};

/// An open pull request on GitHub that concerns one of the user's accounts there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullRequest {
    /// Its address, which with the account names it.
    pub url: PullRequestUrl,
    /// Its title.
    pub title: String,
    /// The login of the account that opened it.
    pub author: String,
    /// The login of the user's account that it concerns.
    pub account: String,
    /// What it waits on.
    pub group: PullRequestGroup,
    /// Why it is in the group, in a few words, unless the group says it all.
    pub reason: Option<String>,
    /// The session it belongs to, if one does, which can be archived: the one whose agent opened
    /// it or that the user started for it.
    pub session: Option<i64>,
    /// The workspace to start a session for it in: one with a clone of its repository, if any has.
    pub workspace: Option<String>,
}

/// The address of a pull request on GitHub, such as `https://github.com/owner/name/pull/7`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PullRequestUrl(String);

impl PullRequestUrl {
    /// The address's text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for PullRequestUrl {
    type Error = &'static str;

    fn try_from(url: String) -> Result<Self, Self::Error> {
        let path = url.strip_prefix("https://github.com/").unwrap_or_default();
        let parts: Vec<_> = path.split('/').collect();
        let named = |part: &str| {
            let mut chars = part.chars();
            !part.is_empty() && chars.all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        };
        match *parts {
            [owner, name, "pull", number]
                if named(owner) && named(name) && number.parse::<u64>().is_ok() =>
            {
                Ok(Self(url))
            }
            _ => Err("not the address of a pull request on GitHub"),
        }
    }
}

impl From<PullRequestUrl> for String {
    fn from(url: PullRequestUrl) -> Self {
        url.0
    }
}

/// What a pull request waits on. The first groups are the most pressing, and only the last needs
/// nothing of the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PullRequestGroup {
    /// The user's own needs work.
    Fix,
    /// Someone answered the user's review.
    Replies,
    /// The user's own can be merged.
    Merge,
    /// The user was asked for a review.
    Review,
    /// Others have to act.
    Waiting,
}

#[test]
fn a_pull_requests_address_is_that_and_no_more() {
    let url = |text: &str| PullRequestUrl::try_from(text.to_owned()).map(String::from);
    let good = "https://github.com/o-1/r_2.js/pull/7";
    assert_eq!(url(good).unwrap(), good);
    for refused in [
        "",
        "https://github.com/o/r/pull/new/fix",
        "https://github.com/o/r/pull/x",
        "https://github.com/o/r/pull/7/files",
        "https://github.com//r/pull/7",
        "https://github.com/o r/r/pull/7",
        "http://github.com/o/r/pull/7",
    ] {
        url(refused).unwrap_err();
    }
}
