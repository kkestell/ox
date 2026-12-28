use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;

use ox_protocol::PullRequestGroup::{Fix, Merge, Replies, Review, Waiting};

use super::*;
use crate::query::Asked;

const URL: &str = "https://github.com/o/r/pull/7";

fn person(login: &str) -> Value {
    json!({"__typename": "User", "login": login})
}

fn comment(login: &str, minute: u8) -> Value {
    json!({"author": person(login), "authorAssociation": "MEMBER", "createdAt": at(minute)})
}

fn at(minute: u8) -> String {
    format!("2026-12-01T10:{minute:02}:00Z")
}

fn thread(first: &Value, last: &Value) -> Value {
    json!({"isResolved": false, "first": {"nodes": [first]}, "last": {"nodes": [last]}})
}

fn review(login: &str, state: &str, minute: u8) -> Value {
    json!({"author": person(login), "authorAssociation": "MEMBER", "state": state,
        "submittedAt": at(minute)})
}

/// Alice's pull request, last pushed to at minute 10 and ready to merge.
fn overview() -> Value {
    json!({"id": "PR_7", "url": URL, "title": "Fix it", "state": "OPEN",
        "updatedAt": at(10), "isDraft": false, "headRefOid": "new", "mergeStateStatus": "CLEAN",
        "reviewDecision": null, "author": {"login": "alice"},
        "reviewRequests": {"totalCount": 0},
        "reviewThreads": {"nodes": []}, "statusCheckRollup": null})
}

fn details() -> Value {
    json!({"reviews": {"nodes": []}, "mine": {"nodes": []},
        "latestOpinionatedReviews": {"nodes": []}, "comments": {"nodes": []},
        "reviewThreads": {"nodes": []},
        "commits": {"nodes": [{"commit": {"committedDate": at(10)}}]},
        "timelineItems": {"nodes": []},
        "statusCheckRollup": null})
}

/// `base` with the fields of `changes` in place of its own.
fn with(mut base: Value, changes: Value) -> Value {
    let Value::Object(changes) = changes else {
        panic!("changes are an object")
    };
    base.as_object_mut().unwrap().extend(changes);
    base
}

fn seen(login: &str, asked: Option<Asked>, pull: Value, more: Value) -> Seen {
    let pull = serde_json::from_value(with(overview(), pull)).unwrap();
    let details = serde_json::from_value(with(details(), more)).unwrap();
    turn::see(
        &pull,
        &details,
        login,
        &["alice".into(), "alice-work".into()],
        asked,
    )
}

#[track_caller]
fn own(pull: Value, more: Value, group: PullRequestGroup, reason: &str) {
    let turn = seen("alice", None, pull, more).turn.unwrap();
    assert_eq!((turn.group, &*turn.reason), (group, reason));
}

#[test]
fn a_pull_request_of_the_users_waits_on_who_must_act() {
    let checks = |required| {
        json!({"statusCheckRollup": {"contexts": {"nodes": [
            {"conclusion": "SUCCESS", "isRequired": true},
            {"conclusion": "FAILURE", "isRequired": required}]}}})
    };
    let requested = |commit| {
        json!({"latestOpinionatedReviews": {"nodes": [
            {"author": {"login": "bob"}, "state": "CHANGES_REQUESTED", "commit": {"oid": commit}}]}})
    };
    let changes = json!({"reviewDecision": "CHANGES_REQUESTED", "mergeStateStatus": "BLOCKED"});
    let none = || json!({});
    own(none(), none(), Merge, "Ready to merge.");
    own(json!({"isDraft": true}), checks(true), Waiting, "Draft.");
    own(none(), checks(true), Fix, "A required check failed.");
    own(none(), checks(false), Merge, "Ready to merge.");
    own(
        json!({"mergeStateStatus": "DIRTY"}),
        none(),
        Fix,
        "Has merge conflicts.",
    );
    own(
        json!({"mergeStateStatus": "BEHIND"}),
        none(),
        Fix,
        "Behind the base branch.",
    );
    own(changes.clone(), requested("new"), Fix, "Changes requested.");
    own(
        changes.clone(),
        requested("old"),
        Waiting,
        "Waiting for another review.",
    );
    own(
        json!({"reviewRequests": {"totalCount": 1}}),
        none(),
        Waiting,
        "Waiting for review.",
    );

    // A comment waits for a reply or a push, except where a push answered the review it was in.
    let talk = |minute| json!({"comments": {"nodes": [comment("bob", minute)]}});
    own(none(), talk(11), Fix, "1 unanswered comment.");
    own(none(), talk(9), Merge, "Ready to merge.");
    let replied = json!({"comments": {"nodes": [comment("bob", 11), comment("alice", 12)]}});
    own(none(), replied, Merge, "Ready to merge.");
    let threads = |minute| {
        let said = comment("bob", minute);
        json!({"reviewThreads": {"nodes": [thread(&said, &said)]}})
    };
    own(none(), threads(9), Fix, "1 unanswered comment.");
    own(
        changes.clone(),
        with(requested("old"), threads(9)),
        Waiting,
        "Waiting for another review.",
    );
    own(
        changes,
        with(requested("old"), threads(11)),
        Fix,
        "1 unanswered comment.",
    );
}

#[test]
fn a_pull_request_of_anothers_waits_on_the_user_when_they_can_act() {
    let turn = |asked, more| {
        let author = json!({"author": {"login": "bob"}});
        let turn = seen("alice", asked, author, more).turn?;
        Some((turn.group, turn.reason))
    };
    let expect = |group, reason: &str| Some((group, reason.to_owned()));
    let mine = |commit| {
        json!({"mine": {"nodes": [{"submittedAt": at(5), "commit": {"oid": commit}}]},
            "latestOpinionatedReviews": {"nodes": [{"author": {"login": "alice"},
                "state": "CHANGES_REQUESTED", "commit": {"oid": commit}}]}})
    };
    assert_eq!(turn(None, json!({})), None);
    let asked = expect(Review, "Review requested.");
    assert_eq!(turn(Some(Asked::Itself), mine("new")), asked);
    let team = expect(Review, "Review requested from your team.");
    assert_eq!(turn(Some(Asked::ItsTeam), json!({})), team);
    let updated = expect(Replies, "Updated since you requested changes.");
    assert_eq!(turn(None, mine("old")), updated);
    let answered = with(
        mine("new"),
        json!({"comments": {"nodes": [comment("bob", 6)]}}),
    );
    assert_eq!(turn(None, answered), updated);
    let waits = expect(Waiting, "You requested changes.");
    assert_eq!(turn(None, mine("new")), waits);
    let threads = |starter| {
        let thread = thread(&comment(starter, 1), &comment("bob", 2));
        json!({"reviewThreads": {"nodes": [thread]}})
    };
    let replies = expect(Replies, "1 reply to your comments.");
    assert_eq!(turn(None, threads("alice")), replies);
    assert_eq!(turn(None, threads("carol")), None);
}

/// What an agent that was `told` this hears, and what it was told then.
fn news(pull: Value, more: Value, told: &Told) -> Option<(String, Told)> {
    let seen = seen("alice", None, pull, more);
    seen.happened.unwrap().since(told)
}

#[test]
fn an_agent_hears_each_piece_of_news_once() {
    let nothing = Told::default();
    assert_eq!(news(json!({}), json!({}), &nothing), None);
    let first = json!({"reviews": {"nodes": [review("bob", "CHANGES_REQUESTED", 11)]},
        "comments": {"nodes": [comment("carol", 12), comment("carol", 13)]}});
    let (text, told) = news(json!({}), first.clone(), &nothing).unwrap();
    assert_eq!(text, "bob requested changes. carol commented.");
    assert_eq!(news(json!({}), first, &told), None);
    let later = json!({"comments": {"nodes": [comment("carol", 13), comment("bob", 14)]}});
    let (text, told) = news(json!({}), later, &told).unwrap();
    assert_eq!(text, "bob commented.");

    // Once for each commit.
    let bad = |commit| {
        json!({"headRefOid": commit, "mergeStateStatus": "DIRTY",
            "statusCheckRollup": {"state": "FAILURE", "contexts": {}}})
    };
    let (text, told) = news(bad("one"), json!({}), &told).unwrap();
    assert_eq!(text, "A check failed. It conflicts with its base branch.");
    assert_eq!(news(bad("one"), json!({}), &told), None);
    news(bad("two"), json!({}), &told).unwrap();
}

#[test]
fn an_agent_hears_that_its_pull_request_ended_unless_the_user_ended_it() {
    let end = |state, login| {
        let by = json!({"timelineItems": {"nodes": [{"actor": {"login": login}}]}});
        let happened = seen("alice", None, json!({"state": state}), by).happened;
        let happened = happened.unwrap();
        assert!(happened.ended);
        happened.since(&Told::default()).map(|(text, _)| text)
    };
    assert_eq!(end("MERGED", "bob").unwrap(), "It was merged.");
    let closed = "It was closed without being merged.";
    assert_eq!(end("CLOSED", "bob").unwrap(), closed);
    assert_eq!(end("MERGED", "alice"), None);
    assert_eq!(end("CLOSED", "alice-work"), None);
}

#[test]
fn an_agent_hears_nothing_of_strangers_or_the_users_accounts() {
    let stranger = |mut said: Value| {
        said["authorAssociation"] = "CONTRIBUTOR".into();
        said
    };
    let mut bot = stranger(comment("ci", 11));
    bot["author"]["__typename"] = "Bot".into();
    let quiet = json!({
        "reviews": {"nodes": [stranger(review("mallory", "APPROVED", 11)),
            review("alice", "COMMENTED", 11), review("bob", "PENDING", 11)]},
        "comments": {"nodes": [stranger(comment("mallory", 11)), comment("alice-work", 11), bot]}});
    assert_eq!(news(json!({}), quiet, &Told::default()), None);
    let mut reviewer = stranger(review("reviewer", "COMMENTED", 11));
    reviewer["author"]["__typename"] = "Bot".into();
    let told = news(
        json!({}),
        json!({"reviews": {"nodes": [reviewer]}}),
        &Told::default(),
    );
    assert_eq!(told.unwrap().0, "reviewer reviewed it.");
}

#[test]
fn a_command_that_opens_pull_requests_names_them() {
    let printed = format!("pushing\nhttps://github.com/o/r/pull/new/fix\nsee {URL}1\n{URL}\n");
    assert_eq!(opened("git push && gh pr create --fill", &printed), [URL]);
    assert_eq!(opened("gh pr view 7", &printed), Vec::<String>::new());
}

/// A `gh` with the accounts alice and bob, which records the queries it is asked and answers each
/// with the next file of `answers`, failing as it does when an account can't see all it asked for.
fn github(answers: &[Value]) -> (tempfile::TempDir, GitHub) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    for (index, answer) in answers.iter().enumerate() {
        fs::write(
            path.join(format!("{index}.json")),
            json!({"data": answer}).to_string(),
        )
        .unwrap();
    }
    let script = format!(
        r#"#!/bin/sh
cd '{}' || exit 1
case "$*" in
"auth status"*) echo '{{"hosts":{{"github.com":[{{"login":"alice"}},{{"login":"bob"}}]}}}}' ;;
"auth token --hostname github.com --user "*) echo "token-$6" ;;
*) count=$(ls asked.* 2>/dev/null | wc -l | tr -d ' ')
   {{ echo "$GH_TOKEN"; cat; }} > "asked.$count"
   cat "$count.json" && echo "one is hidden" >&2 && exit 1 ;;
esac
"#,
        path.display()
    );
    fs::write(path.join("gh"), script).unwrap();
    fs::set_permissions(path.join("gh"), Permissions::from_mode(0o755)).unwrap();
    let github = GitHub::new(format!("{}:/usr/bin:/bin", path.display()).into());
    (directory, github)
}

#[test]
fn only_a_changed_pull_request_has_its_details_read_again() {
    let found = |pull: &Value| {
        json!({"involved": {"nodes": [pull]}, "asked": {"nodes": []}, "itself": {"nodes": []},
            "f0": pull, "f1": null})
    };
    let pushed = with(
        overview(),
        json!({"updatedAt": at(20), "mergeStateStatus": "BLOCKED"}),
    );
    let answers = [
        found(&overview()),
        json!({"p0": details()}),
        found(&overview()),
        found(&pushed),
        json!({"p0": details()}),
    ];
    let (directory, github) = github(&answers);
    let logins = github.logins().unwrap();
    assert_eq!(logins, ["alice", "bob"]);
    let followed = [URL.into(), "https://github.com/o/hidden/pull/1".into()];
    let mut alice = Account::new("alice".into());
    let mut read = || {
        let seen = alice.read(&github, &logins, &followed).unwrap();
        let [pull] = &*seen else {
            panic!("expected one pull request")
        };
        pull.turn.clone().unwrap().reason
    };
    assert_eq!(read(), "Ready to merge.");
    assert_eq!(read(), "Ready to merge.");
    assert_eq!(read(), "Blocked from merging.");
    let asked = |index: usize| fs::read_to_string(directory.path().join(format!("asked.{index}")));
    let first = asked(0).unwrap();
    assert!(first.starts_with("token-alice\n") && first.contains(URL));
    asked(4).unwrap();
    asked(5).unwrap_err();
}

#[test]
fn a_failed_look_says_why() {
    let (_directory, github) = github(&[]);
    let mut alice = Account::new("alice".into());
    let error = alice.read(&github, &[], &[]).unwrap_err();
    assert!(error.to_string().contains("0.json"), "{error:#}");
}
