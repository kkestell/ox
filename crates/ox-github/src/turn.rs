//! Whose move a pull request is.

use ox_protocol::PullRequestGroup;

use crate::news::Happened;
use crate::query::{Asked, Comment, Details, Overview};
use crate::{Seen, Turn};

/// `pull` as the account `login` sees it, which was `asked` to review it if so. `own` has the
/// logins of all the user's accounts.
pub fn see(
    pull: &Overview,
    details: &Details,
    login: &str,
    own: &[String],
    asked: Option<Asked>,
) -> Seen {
    let author = pull.author.as_ref().map(|author| author.login.as_str());
    let view = View {
        pull,
        details,
        login,
    };
    let mine = author == Some(login);
    let turn = if pull.state != "OPEN" {
        None
    } else if mine {
        Some(view.own())
    } else {
        view.review(asked)
    };
    Seen {
        url: pull.url.clone(),
        title: pull.title.clone(),
        // GitHub's own name for an account that was deleted.
        author: author.unwrap_or("ghost").into(),
        turn,
        happened: if mine {
            Some(Happened::new(pull, details, own))
        } else if author.is_some_and(|author| own.iter().any(|login| login == author)) {
            None
        } else {
            Some(Happened::asked(pull, details, login, own))
        },
    }
}

struct View<'a> {
    pull: &'a Overview,
    details: &'a Details,
    login: &'a str,
}

fn turn(group: PullRequestGroup, rank: u8, reason: impl Into<String>) -> Turn {
    Turn {
        group,
        rank,
        reason: Some(reason.into()),
    }
}

/// One whose group says it all.
fn plain(group: PullRequestGroup) -> Turn {
    Turn {
        group,
        rank: 0,
        reason: None,
    }
}

fn waiting(reason: &str) -> Turn {
    turn(PullRequestGroup::Waiting, 0, reason)
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// The login of the person who wrote `comment`, unless a bot did.
fn person(comment: &Comment) -> Option<&str> {
    let author = comment.author.as_ref()?;
    author.is_person().then_some(&author.login)
}

impl View<'_> {
    /// Whose move the account's own pull request is.
    fn own(&self) -> Turn {
        use PullRequestGroup::{Fix, Merge};
        let decision = self.pull.review_decision.as_deref();
        let changes = decision == Some("CHANGES_REQUESTED");
        let answered = changes && self.pushed_since_changes_requested();
        let unanswered = self.unanswered_threads(true, answered) + self.unanswered_comment();
        let checks = self.details.status_check_rollup.as_ref();
        let failed = checks.is_some_and(|checks| {
            let mut checks = checks.contexts.nodes.iter();
            checks.any(|check| check.is_required && check.failed())
        });
        let merge = self.pull.merge_state_status.as_str();
        if self.pull.is_draft {
            return waiting("Draft");
        }
        if failed {
            return turn(Fix, 0, "Required check failed");
        }
        match merge {
            "DIRTY" => return turn(Fix, 0, "Merge conflicts"),
            "BEHIND" => return turn(Fix, 0, "Behind the base branch"),
            _ => (),
        }
        if changes && !answered {
            return turn(Fix, 0, "Changes requested");
        }
        // Once a push answers the changes requested, only newer comments count, so they come
        // before waiting for the reviewers.
        if unanswered > 0 {
            let comments = plural(unanswered, "unanswered comment", "unanswered comments");
            return turn(Fix, 0, comments);
        }
        if changes {
            return waiting("Waiting for another review");
        }
        // Without branch protection GitHub lets one merge that reviewers have yet to answer.
        if self.pull.review_requests.total_count > 0 && decision != Some("APPROVED") {
            return waiting("Waiting for review");
        }
        if matches!(merge, "CLEAN" | "HAS_HOOKS" | "UNSTABLE") {
            return plain(Merge);
        }
        let rollup = self.pull.status_check_rollup.as_ref();
        if rollup.is_some_and(|rollup| matches!(&*rollup.state, "PENDING" | "EXPECTED")) {
            return waiting("Checks running");
        }
        if decision == Some("REVIEW_REQUIRED") {
            return waiting("Waiting for review");
        }
        waiting(if merge == "BLOCKED" {
            "Blocked from merging"
        } else {
            "Waiting on GitHub"
        })
    }

    /// Whose move someone else's pull request is, unless it is none of the account's concern.
    fn review(&self, asked: Option<Asked>) -> Option<Turn> {
        use PullRequestGroup::{Replies, Review};
        if asked == Some(Asked::Itself) {
            return Some(plain(Review));
        }
        let mut opinions = self.details.latest_opinionated_reviews.nodes.iter();
        let opinion = opinions.find(|opinion| {
            let author = opinion.author.as_ref();
            author.is_some_and(|author| author.login == self.login)
        });
        let changes = opinion.is_some_and(|opinion| opinion.state == "CHANGES_REQUESTED");
        if changes && self.author_responded() {
            return Some(turn(Replies, 0, "Updated since you requested changes"));
        }
        let unanswered = self.unanswered_threads(false, false);
        if unanswered > 0 {
            let replies = plural(unanswered, "reply", "replies");
            return Some(turn(Replies, 1, format!("{replies} to your comments")));
        }
        if asked == Some(Asked::ItsTeam) && opinion.is_none() {
            return Some(turn(Review, 1, "Your team was asked"));
        }
        changes.then(|| waiting("You requested changes"))
    }

    /// Whether a push came after every request for changes that stands, which leaves the pull
    /// request to the reviewers.
    fn pushed_since_changes_requested(&self) -> bool {
        let mut opinions = self.details.latest_opinionated_reviews.nodes.iter();
        !opinions.any(|opinion| {
            let commit = opinion.commit.as_ref();
            opinion.state == "CHANGES_REQUESTED"
                && commit.is_some_and(|commit| commit.oid == self.pull.head_ref_oid)
        })
    }

    /// Whether the author pushed or wrote since the account's latest review.
    fn author_responded(&self) -> bool {
        let Some(review) = self.details.mine.nodes.first() else {
            return false;
        };
        let author = self.pull.author.as_ref().map(|author| &*author.login);
        let commit = review.commit.as_ref();
        let threads = self.details.review_threads.nodes.iter();
        let mut comments = (self.details.comments.nodes.iter())
            .chain(threads.flat_map(|thread| &thread.last.nodes));
        commit.is_none_or(|commit| commit.oid != self.pull.head_ref_oid)
            || comments.any(|comment| {
                author.is_some()
                    && person(comment) == author
                    && comment.created_at > review.submitted_at
            })
    }

    /// How many unresolved review threads someone else spoke last in, among those the account
    /// started or, on its own pull request, among them all. Only those since the last commit
    /// count if a push `answered` the review.
    fn unanswered_threads(&self, mine: bool, answered: bool) -> usize {
        let threads = self.details.review_threads.nodes.iter();
        let waits = threads.filter(|thread| {
            let started = thread.first.nodes.first().and_then(person) == Some(self.login);
            let last = thread.last.nodes.last();
            !thread.is_resolved
                && (mine || started)
                && last.is_some_and(|last| {
                    person(last).is_some_and(|login| login != self.login)
                        && (!answered || self.since_last_commit(last))
                })
        });
        waits.count()
    }

    /// 1 if the last person to comment on the account's own pull request is someone else, whom
    /// no commit since has answered, or else 0. GitHub tells when a commit was made, not pushed.
    fn unanswered_comment(&self) -> usize {
        let mut comments = self.details.comments.nodes.iter().rev();
        let last = comments.find_map(|comment| Some((person(comment)?, comment)));
        usize::from(
            last.is_some_and(|(login, comment)| {
                login != self.login && self.since_last_commit(comment)
            }),
        )
    }

    fn since_last_commit(&self, comment: &Comment) -> bool {
        let last = self.details.commits.nodes.last();
        last.is_none_or(|last| comment.created_at > last.commit.committed_date)
    }
}
