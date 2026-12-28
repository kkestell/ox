//! What happened to a pull request that the agent of its session should hear of.

use serde::{Deserialize, Serialize};

use crate::query::{Actor, Details, Overview};

/// What others did to a pull request that concerns the user, and how it stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Happened {
    /// The reviews and comments, or the requests for the user's review, each with when it came,
    /// as GitHub writes times, which sort as text.
    events: Vec<(String, String)>,
    /// Its last commit.
    head: String,
    failing: bool,
    conflicting: bool,
    /// Whether it was merged or closed, after which there is no more news.
    pub ended: bool,
    /// How it ended, if another than the user's accounts ended it.
    end: Option<&'static str>,
}

/// What an agent was told of its pull request. The default is nothing.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Told {
    /// When the latest event came that it heard of.
    since: String,
    /// The commit whose checks it heard failed.
    failed: Option<String>,
    /// The commit it heard has conflicts.
    conflicted: Option<String>,
}

/// Whether one with this association belongs to the repository or its organization, so that an
/// agent may act on what they say. On a public one, anybody can comment.
fn trusted(association: &str) -> bool {
    matches!(association, "OWNER" | "MEMBER" | "COLLABORATOR")
}

impl Happened {
    /// What `pull`, which someone else opened, and its `details` tell the account `login`: only
    /// that it was asked for its review, and by another than the accounts in `own`.
    pub(crate) fn asked(pull: &Overview, details: &Details, login: &str, own: &[String]) -> Self {
        let ended = pull.state != "OPEN";
        let requests = details.requests.nodes.iter().filter(|_| !ended);
        let events = requests.filter_map(|request| {
            let reviewer = request.requested_reviewer.as_ref()?.login.as_ref()?;
            let author = &request.actor.as_ref()?.login;
            (reviewer == login && !own.contains(author)).then(|| {
                let event = format!("{author} requested your review.");
                (request.created_at.clone(), event)
            })
        });
        Self {
            events: events.collect(),
            head: pull.head_ref_oid.clone(),
            failing: false,
            conflicting: false,
            ended,
            end: None,
        }
    }

    /// What `pull`, one of the user's own, and its `details` tell, but for what the accounts in
    /// `own` did, as an agent writes as one of them.
    pub(crate) fn new(pull: &Overview, details: &Details, own: &[String]) -> Self {
        let other = |author: &Actor| !own.contains(&author.login);
        // Bots that review were let in to do that. Their comments mostly report on each push.
        let reviews = details.reviews.nodes.iter().filter_map(|review| {
            let author = review.author.as_ref()?;
            let heard = author.is_bot() || trusted(&review.author_association);
            let did = match &*review.state {
                "APPROVED" => "approved it",
                "CHANGES_REQUESTED" => "requested changes",
                "COMMENTED" => "reviewed it",
                _ => return None,
            };
            let at = review.submitted_at.clone()?;
            (heard && other(author)).then(|| (at, format!("{} {did}.", author.login)))
        });
        let comments = details.comments.nodes.iter().filter_map(|comment| {
            let author = comment.author.as_ref()?;
            let heard = author.is_person() && trusted(&comment.author_association);
            let event = || {
                (
                    comment.created_at.clone(),
                    format!("{} commented.", author.login),
                )
            };
            (heard && other(author)).then(event)
        });
        let mut events: Vec<_> = reviews.chain(comments).collect();
        events.sort();
        let closed = details.timeline_items.nodes.last();
        let closed = closed.and_then(|closed| closed.actor.as_ref());
        let end = match &*pull.state {
            "OPEN" => None,
            "MERGED" => Some("It was merged."),
            _ => Some("It was closed without being merged."),
        };
        let rollup = pull.status_check_rollup.as_ref();
        Self {
            events,
            head: pull.head_ref_oid.clone(),
            failing: rollup.is_some_and(|rollup| matches!(&*rollup.state, "FAILURE" | "ERROR")),
            conflicting: pull.merge_state_status == "DIRTY",
            ended: end.is_some(),
            end: end.filter(|_| closed.is_none_or(other)),
        }
    }

    /// What there is to tell an agent that was `told` this much, in sentences, and what it was
    /// told then. Checks and conflicts are news once for each commit.
    #[must_use]
    pub fn since(&self, told: &Told) -> Option<(String, Told)> {
        let mut now = told.clone();
        let mut news: Vec<&str> = Vec::new();
        for (at, event) in &self.events {
            if *at > told.since {
                now.since.clone_from(at);
                // One who comments on many lines at once is told of once.
                if !news.contains(&&**event) {
                    news.push(event);
                }
            }
        }
        news.extend(self.end);
        if !self.ended {
            if self.failing && now.failed.as_ref() != Some(&self.head) {
                now.failed = Some(self.head.clone());
                news.push("A check failed.");
            }
            if self.conflicting && now.conflicted.as_ref() != Some(&self.head) {
                now.conflicted = Some(self.head.clone());
                news.push("It conflicts with its base branch.");
            }
        }
        (!news.is_empty()).then(|| (news.join(" "), now))
    }
}
