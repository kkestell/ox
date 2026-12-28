use serde::{Deserialize, Serialize};

/// An open pull request on GitHub that concerns one of the user's accounts there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullRequest {
    /// Its address, which with the account names it.
    pub url: String,
    /// Its repository, as `owner/name`.
    pub repository: String,
    /// Its number in the repository.
    pub number: u64,
    /// Its title.
    pub title: String,
    /// The login of the account that opened it.
    pub author: String,
    /// The login of the user's account that it concerns.
    pub account: String,
    /// What it waits on.
    pub group: PullRequestGroup,
    /// Why it is in the group, in a sentence.
    pub reason: String,
    /// The session whose agent opened it, if one did, which can be archived.
    pub session: Option<i64>,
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
