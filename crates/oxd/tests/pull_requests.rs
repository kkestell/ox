//! Exercise the list of pull requests, and the news of them that agents get, through a real daemon
//! with a scripted `gh`.

mod common;

use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;

use ox_protocol::{ApprovalMode, Paths, PullRequest, PullRequestGroup, RequestBody, ResponseBody};
use serde_json::{Value, json};

use common::{Agent, Client, idle, prompt, received, request, roots, scripted, session};

const URL: &str = "https://github.com/o/r/pull/7";

/// Installs a `gh` signed in as alice, which sees the pull request that `publish` last wrote.
fn install_gh(paths: &Paths) {
    fs::create_dir_all(paths.state()).unwrap();
    let script = format!(
        r#"#!/bin/sh
cd '{}' || exit 1
case "$*" in
"auth status"*) echo '{{"hosts":{{"github.com":[{{"login":"alice"}}]}}}}' ;;
"auth token"*) echo token ;;
"pr create"*) echo {URL} ;;
*) case $(cat) in
   *"fragment overview"*) cat overviews.json ;;
   *) cat details.json ;;
   esac ;;
esac
"#,
        paths.state().display()
    );
    let gh = paths.state().join("gh");
    fs::write(&gh, script).unwrap();
    fs::set_permissions(gh, Permissions::from_mode(0o755)).unwrap();
}

/// Has GitHub show alice's pull request with `comments`, last changed at `minute`.
fn publish(paths: &Paths, minute: u8, state: &str, comments: &[Value]) {
    let updated = format!("2026-12-01T10:{minute:02}:00Z");
    let pull = json!({"id":"PR_7", "url":URL, "number":7, "title":"Fix it", "state":state,
        "updatedAt":updated, "isDraft":false, "headRefOid":"new", "mergeStateStatus":"CLEAN",
        "reviewDecision":null, "author":{"login":"alice"}, "repository":{"nameWithOwner":"o/r"},
        "reviewRequests":{"totalCount":0}, "reviewThreads":{"nodes":[]},
        "statusCheckRollup":null});
    let none = json!({"nodes":[]});
    let details = json!({"reviews":none, "mine":none, "latestOpinionatedReviews":none,
        "comments":{"nodes":comments}, "reviewThreads":none, "commits":none,
        "statusCheckRollup":null});
    // Ahead of the overview that has oxd read them.
    let write = |name: &str, answer: Value| {
        let next = paths.state().join("next");
        fs::write(&next, json!({"data":answer}).to_string()).unwrap();
        fs::rename(next, paths.state().join(name)).unwrap();
    };
    write("details.json", json!({"p0":details}));
    let overviews = json!({"involved":none, "asked":none, "itself":none, "f0":pull});
    write("overviews.json", overviews);
}

fn comment(minute: u8) -> Value {
    json!({"author":{"__typename":"User", "login":"bob"}, "authorAssociation":"MEMBER",
        "createdAt":format!("2026-12-01T10:{minute:02}:00Z")})
}

/// The next pull requests that `list`, which watches the sessions, hears of.
fn listed(list: &mut Client) -> Vec<PullRequest> {
    loop {
        if let ResponseBody::PullRequests { pulls, problems } = list.reply(1) {
            assert_eq!(problems, Vec::<String>::new());
            return pulls;
        }
    }
}

#[test]
fn the_agent_that_opened_a_pull_request_hears_its_news() {
    let (_dir, paths) = roots();
    install_gh(&paths);
    publish(&paths, 1, "OPEN", &[]);
    // Nobody follows it before it is opened, so nothing finds it.
    let nothing = json!({"data":{"involved":{"nodes":[]}, "asked":{"nodes":[]},
        "itself":{"nodes":[]}}});
    let overviews = paths.state().join("overviews.json");
    let open = fs::read(&overviews).unwrap();
    fs::write(&overviews, nothing.to_string()).unwrap();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let mut list = Client::new(&paths);
    list.send(1, RequestBody::WatchSessions);
    assert_eq!(listed(&mut list), []);

    fs::write(&overviews, open).unwrap();
    let create = json!({"command":"gh pr create --fill", "description":"Open a pull request"});
    agent.call("shell", &create).unwrap();
    let pull = PullRequest {
        url: URL.into(),
        repository: "o/r".into(),
        number: 7,
        title: "Fix it".into(),
        author: "alice".into(),
        account: "alice".into(),
        group: PullRequestGroup::Merge,
        reason: "Ready to merge.".into(),
        session: Some(agent.id),
    };
    assert_eq!(listed(&mut list), [pull]);
    agent.accepted(prompt(agent.id, "finish"));
    received(&paths, "project", 2);
    idle(&paths, agent.id);

    // An idle agent takes it up, and the user hears of that.
    let look = || {
        assert_eq!(
            request(&paths, RequestBody::RefreshPullRequests),
            ResponseBody::Accepted
        );
    };
    publish(&paths, 2, "OPEN", &[comment(2)]);
    look();
    let news = received(&paths, "project", 3).remove(2);
    assert!(
        news.contains(URL) && news.contains("bob commented."),
        "{news}"
    );
    assert!(news.contains("gh auth token --user alice"), "{news}");
    idle(&paths, agent.id);
    assert!(session(&paths, "project-1").unread.is_some());
    assert_eq!(listed(&mut list)[0].reason, "1 unanswered comment.");

    // An archived one hears it once it is back, and then no more.
    let archive = |archived| {
        let session = agent.id;
        agent.accepted(RequestBody::ArchiveSession { session, archived });
    };
    archive(true);
    publish(&paths, 3, "MERGED", &[comment(2)]);
    look();
    assert_eq!(listed(&mut list), []);
    archive(false);
    look();
    let news = received(&paths, "project", 4).remove(3);
    assert!(news.contains("It was merged."), "{news}");
    assert!(!news.contains("bob"), "{news}");
}
