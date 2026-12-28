//! What is asked of GitHub, and its answers. A cheap overview of every pull request says which
//! changed, and only those have their details read.

use std::collections::{BTreeMap, HashSet};
use std::fmt::Write;

use anyhow::{Context, Result};
use ox_protocol::PullRequestUrl;
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// Whatever changes about a pull request shows in this.
const OVERVIEW: &str = "
fragment overview on PullRequest{
  id url title state updatedAt isDraft headRefOid mergeStateStatus reviewDecision
  author{login} reviewRequests{totalCount}
  reviewThreads(first:100){nodes{isResolved}}
  statusCheckRollup{state contexts(first:1){
    checkRunCountsByState{state count} statusContextCountsByState{state count}}}}";

const DETAILS: &str = "
fragment comment on Comment{author{__typename login} authorAssociation createdAt}
fragment details on PullRequest{
  reviews(last:30){nodes{author{__typename login} authorAssociation state submittedAt}}
  mine:reviews(last:1,author:$login,states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]){
    nodes{submittedAt commit{oid}}}
  latestOpinionatedReviews(first:20){nodes{author{login} state commit{oid}}}
  comments(last:30){nodes{...comment}}
  reviewThreads(first:100){nodes{isResolved
    first:comments(first:1){nodes{...comment}} last:comments(last:1){nodes{...comment}}}}
  commits(last:1){nodes{commit{committedDate}}}
  timelineItems(last:1,itemTypes:CLOSED_EVENT){nodes{...on ClosedEvent{actor{login}}}}
  requests:timelineItems(last:30,itemTypes:REVIEW_REQUESTED_EVENT){
    nodes{...on ReviewRequestedEvent{createdAt actor{login} requestedReviewer{...on User{login}}}}}}";

/// A list as GitHub gives one.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct Nodes<T> {
    pub nodes: Vec<T>,
}

/// An account that did something, unless it was deleted since.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Actor {
    #[serde(rename = "__typename", default)]
    kind: String,
    pub login: String,
}

impl Actor {
    pub fn is_person(&self) -> bool {
        self.kind == "User"
    }

    pub fn is_bot(&self) -> bool {
        self.kind == "Bot"
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub id: String,
    pub url: PullRequestUrl,
    pub title: String,
    pub state: String,
    updated_at: String,
    pub is_draft: bool,
    pub head_ref_oid: String,
    pub merge_state_status: String,
    pub review_decision: Option<String>,
    pub author: Option<Actor>,
    pub review_requests: Total,
    review_threads: Nodes<Value>,
    pub status_check_rollup: Option<Rollup>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Total {
    pub total_count: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Rollup {
    pub state: String,
    contexts: Value,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub reviews: Nodes<Review>,
    pub mine: Nodes<Mine>,
    pub latest_opinionated_reviews: Nodes<Opinion>,
    pub comments: Nodes<Comment>,
    pub review_threads: Nodes<Thread>,
    pub commits: Nodes<Committed>,
    /// The last time it was closed, as merging it does too.
    pub timeline_items: Nodes<Closed>,
    /// Each time someone was asked for a review, the last time last.
    pub requests: Nodes<Ask>,
    pub status_check_rollup: Option<Checks>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub author: Option<Actor>,
    pub author_association: String,
    pub state: String,
    /// None while it is being written.
    pub submitted_at: Option<String>,
}

/// The account's own latest review.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mine {
    pub submitted_at: String,
    pub commit: Option<Commit>,
}

/// A reviewer's latest approval or request for changes.
#[derive(Clone, Debug, Deserialize)]
pub struct Opinion {
    pub author: Option<Actor>,
    pub state: String,
    pub commit: Option<Commit>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Commit {
    pub oid: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub author: Option<Actor>,
    pub author_association: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub is_resolved: bool,
    pub first: Nodes<Comment>,
    pub last: Nodes<Comment>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Committed {
    pub commit: Dated,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dated {
    pub committed_date: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Closed {
    pub actor: Option<Actor>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub created_at: String,
    pub actor: Option<Actor>,
    pub requested_reviewer: Option<Reviewer>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Reviewer {
    /// None for a team.
    pub login: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Checks {
    pub contexts: Nodes<Check>,
}

/// A check run, which has a conclusion, or a commit status, which has a state.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    conclusion: Option<String>,
    state: Option<String>,
    pub is_required: bool,
}

impl Check {
    pub fn failed(&self) -> bool {
        matches!(
            self.conclusion.as_deref().or(self.state.as_deref()),
            Some(
                "FAILURE"
                    | "ERROR"
                    | "TIMED_OUT"
                    | "CANCELLED"
                    | "ACTION_REQUIRED"
                    | "STARTUP_FAILURE"
            )
        )
    }
}

/// How the account was asked to review a pull request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    Itself,
    ItsTeam,
}

/// The pull requests an account sees.
pub struct Found {
    /// Each once, the latest to change first.
    pub pulls: Vec<Overview>,
    /// The addresses of those it was asked to review, itself or as one of a team.
    asked: HashSet<String>,
    /// The addresses of those it was asked to review itself.
    itself: HashSet<String>,
}

impl Found {
    pub fn asked(&self, url: &str) -> Option<Asked> {
        if self.itself.contains(url) {
            return Some(Asked::Itself);
        }
        self.asked.contains(url).then_some(Asked::ItsTeam)
    }
}

/// The query for the overviews of the open pull requests that involve the account and of those
/// at the addresses `followed`, with its variables. Many that involve the account can crowd out
/// those it was asked to review, so these are searched for on their own too.
pub fn overviews(followed: &[String]) -> (String, Value) {
    let mut variables = Map::new();
    let (mut parameters, mut fields) = (String::new(), String::new());
    for (index, url) in followed.iter().enumerate() {
        let _ = write!(parameters, ",$f{index}:URI!");
        let _ = write!(
            fields,
            "\n  f{index}:resource(url:$f{index}){{...overview}}"
        );
        variables.insert(format!("f{index}"), url.as_str().into());
    }
    let open = |rest: &str| Value::from(format!("is:pr is:open sort:updated-desc {rest}"));
    let involved = "(involves:@me OR review-requested:@me OR reviewed-by:@me)";
    variables.insert("involved".into(), open(involved));
    variables.insert("asked".into(), open("review-requested:@me"));
    variables.insert("itself".into(), open("user-review-requested:@me"));
    let query = format!(
        "{OVERVIEW}
query($involved:String!,$asked:String!,$itself:String!{parameters}){{
  involved:search(query:$involved,type:ISSUE_ADVANCED,first:50){{nodes{{...overview}}}}
  asked:search(query:$asked,type:ISSUE_ADVANCED,first:50){{nodes{{...overview}}}}
  itself:search(query:$itself,type:ISSUE_ADVANCED,first:50){{nodes{{...on PullRequest{{url}}}}}}{fields}}}"
    );
    (query, variables.into())
}

/// The answer to [`overviews`]. One the account can't see is null or empty.
pub fn found(mut answer: BTreeMap<String, Value>) -> Result<Found> {
    let mut search = |name: &str| -> Result<Vec<Value>> {
        let found = answer.remove(name).unwrap_or_default();
        let found: Nodes<Value> = serde_json::from_value(found).context("searching GitHub")?;
        Ok(found.nodes)
    };
    let addresses = |nodes: &[Value]| -> HashSet<String> {
        let urls = nodes.iter().filter_map(|node| node["url"].as_str());
        urls.map(String::from).collect()
    };
    let (involved, asked, itself) = (search("involved")?, search("asked")?, search("itself")?);
    let (asked_urls, itself) = (addresses(&asked), addresses(&itself));
    let mut listed = HashSet::new();
    let mut pulls = Vec::new();
    for node in involved
        .into_iter()
        .chain(asked)
        .chain(answer.into_values())
    {
        let Some(id) = node["id"].as_str() else {
            continue;
        };
        if listed.insert(id.to_owned()) {
            pulls.push(serde_json::from_value(node).context("reading a pull request")?);
        }
    }
    Ok(Found {
        pulls,
        asked: asked_urls,
        itself,
    })
}

/// The query for the details of `pulls`, in order under `p0` and so on, as the account `login`
/// sees them, with its variables. GitHub tells whether a check is required only for a pull request
/// that the query names, so each has a field of its own.
pub fn details(login: &str, pulls: &[&Overview]) -> (String, Value) {
    let mut variables = Map::from_iter([("login".into(), login.into())]);
    let (mut parameters, mut fields) = (String::new(), String::new());
    for (index, pull) in pulls.iter().enumerate() {
        let _ = write!(parameters, ",$i{index}:ID!");
        let required = format!("isRequired(pullRequestId:$i{index})");
        let _ = write!(
            fields,
            "\n  p{index}:node(id:$i{index}){{...on PullRequest{{...details
    statusCheckRollup{{contexts(first:100){{nodes{{
      ...on CheckRun{{conclusion {required}}} ...on StatusContext{{state {required}}}}}}}}}}}}}"
        );
        variables.insert(format!("i{index}"), json!(pull.id));
    }
    let query = format!("{DETAILS}\nquery($login:String!{parameters}){{{fields}}}");
    (query, variables.into())
}
