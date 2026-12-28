//! Exercise the list of pull requests, and the news of them that agents get, through a real daemon
//! with a scripted `gh`.

mod common;

use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::process::Command;

use ox_protocol::{
    ApprovalMode, Paths, PullRequest, PullRequestGroup, RequestBody, ResponseBody, WorkspaceRequest,
};
use serde_json::{Value, json};

use common::{
    Agent, Client, idle, prompt, received, request, roots, scripted, session, started, starting,
};

const URL: &str = "https://github.com/o/r/pull/7";

/// Installs a `gh` signed in as alice, which sees the pull request that `publish` last wrote. It
/// answers nothing while there is a file `held`.
fn install_gh(paths: &Paths) {
    fs::create_dir_all(paths.state()).unwrap();
    let script = format!(
        r#"#!/bin/sh
cd '{}' || exit 1
while [ -e held ]; do sleep 0.01; done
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

/// Has GitHub show the pull request of `author` with `comments`, for which bob has asked for
/// alice's review at the minutes `asked`, last changed at `minute`, as its title says. If it isn't
/// open, bob closed it.
fn publish(
    paths: &Paths,
    author: &str,
    (minute, state): (u8, &str),
    comments: &[Value],
    asked: &[u8],
) {
    let updated = format!("2026-12-01T10:{minute:02}:00Z");
    let pull = json!({"id":"PR_7", "url":URL, "title":title(minute), "state":state,
        "updatedAt":updated, "isDraft":false, "headRefOid":"new", "mergeStateStatus":"CLEAN",
        "reviewDecision":null, "author":{"login":author},
        "reviewRequests":{"totalCount":0}, "reviewThreads":{"nodes":[]},
        "statusCheckRollup":null});
    let none = json!({"nodes":[]});
    let requests: Vec<_> = (asked.iter())
        .map(|minute| {
            json!({"createdAt":format!("2026-12-01T10:{minute:02}:00Z"),
                "actor":{"login":"bob"}, "requestedReviewer":{"login":"alice"}})
        })
        .collect();
    let details = json!({"reviews":none, "mine":none, "latestOpinionatedReviews":none,
        "comments":{"nodes":comments}, "reviewThreads":none, "commits":none,
        "timelineItems":{"nodes":[{"actor":{"login":"bob"}}]},
 "requests":{"nodes":requests}, "statusCheckRollup":null});
    // Ahead of the overview that has oxd read them.
    let write = |name: &str, answer: Value| {
        let next = paths.state().join("next");
        fs::write(&next, json!({"data":answer}).to_string()).unwrap();
        fs::rename(next, paths.state().join(name)).unwrap();
    };
    write("details.json", json!({"p0":details}));
    let itself = if asked.is_empty() {
        &none
    } else {
        &json!({"nodes":[{"url":URL}]})
    };
    let involved = json!({"nodes":if author == "alice" { vec![] } else { vec![&pull] }});
    let overviews = json!({"involved":involved, "asked":none, "itself":itself, "f0":pull});
    write("overviews.json", overviews);
}

fn title(minute: u8) -> String {
    format!("Change {minute}")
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

/// Has oxd look at GitHub.
fn look(paths: &Paths) {
    let looked = request(paths, RequestBody::RefreshPullRequests);
    assert_eq!(looked, ResponseBody::Accepted);
}

#[test]
fn a_session_started_for_a_review_hears_when_it_is_asked_for_again() {
    let (_dir, paths) = roots();
    install_gh(&paths);
    let ask = |minute, state, asked: &[u8]| {
        publish(&paths, "bob", (minute, state), &[comment(minute)], asked);
    };
    ask(1, "OPEN", &[1]);
    let mut start = starting(&paths, "project", "ox", &[], ApprovalMode::Yolo, "review");
    let project = paths.state().join("project");
    for args in [
        &["init", "--quiet"][..],
        &["remote", "add", "origin", "git@work:o/r.git"],
    ] {
        let mut git = Command::new("git");
        assert!(
            git.args(args)
                .current_dir(&project)
                .status()
                .unwrap()
                .success()
        );
    }
    let project = project.canonicalize().unwrap().display().to_string();
    let _daemon = scripted(&paths, &[]);
    let add = WorkspaceRequest::Add {
        path: project.clone(),
    };
    request(&paths, RequestBody::Workspace(add));
    let mut list = Client::new(&paths);
    list.send(1, RequestBody::WatchSessions);
    // The first look may have been before the workspace was there.
    look(&paths);
    let pull = PullRequest {
        url: URL.to_owned().try_into().unwrap(),
        title: title(1),
        author: "bob".into(),
        account: "alice".into(),
        group: PullRequestGroup::Review,
        reason: None,
        session: None,
        workspace: Some(project),
    };
    while listed(&mut list) != [pull.clone()] {}

    let RequestBody::StartSession(new) = &mut start else {
        unreachable!()
    };
    new.pull = Some(URL.to_owned().try_into().unwrap());
    // Its session shows without waiting for GitHub.
    let held = paths.state().join("held");
    fs::write(&held, "").unwrap();
    let id = started(request(&paths, start));
    let session = Some(id);
    assert_eq!(listed(&mut list), [PullRequest { session, ..pull }]);
    fs::remove_file(held).unwrap();
    received(&paths, "project", 1);
    idle(&paths, id);

    // What it was started for and what the author does since are no news, but a new request is.
    // Looks take turns, so the second of these began once the session was there, and has ended
    // when the next begins.
    for minute in [2, 3] {
        ask(minute, "OPEN", &[1]);
        look(&paths);
        while listed(&mut list)[0].title != title(minute) {}
    }
    ask(4, "OPEN", &[1, 4]);
    look(&paths);
    let news = received(&paths, "project", 2).remove(1);
    let asked = "bob requested your review.";
    assert!(news.contains(URL) && news.contains(asked), "{news}");
    idle(&paths, id);

    // Nothing follows it once it ends.
    ask(5, "MERGED", &[1, 4]);
    look(&paths);
    while !listed(&mut list).is_empty() {}
    ask(6, "OPEN", &[1, 4, 6]);
    look(&paths);
    assert_eq!(listed(&mut list)[0].session, None);
}

#[test]
fn the_agent_that_opened_a_pull_request_hears_its_news() {
    let (_dir, paths) = roots();
    install_gh(&paths);
    publish(&paths, "alice", (1, "OPEN"), &[], &[]);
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
        url: URL.to_owned().try_into().unwrap(),
        title: title(1),
        author: "alice".into(),
        account: "alice".into(),
        group: PullRequestGroup::Merge,
        reason: None,
        session: Some(agent.id),
        workspace: None,
    };
    assert_eq!(listed(&mut list), [pull]);
    agent.accepted(prompt(agent.id, "finish"));
    received(&paths, "project", 2);
    idle(&paths, agent.id);

    // An idle agent takes it up, and the user hears of that.
    let look = || look(&paths);
    publish(&paths, "alice", (2, "OPEN"), &[comment(2)], &[]);
    look();
    let news = received(&paths, "project", 3).remove(2);
    assert!(
        news.contains(URL) && news.contains("bob commented."),
        "{news}"
    );
    assert!(news.contains("gh auth token --user alice"), "{news}");
    idle(&paths, agent.id);
    assert!(session(&paths, "project-1").unread.is_some());
    assert_eq!(
        listed(&mut list)[0].reason.as_deref(),
        Some("1 unanswered comment")
    );

    // An archived one hears it once it is back, and then no more.
    let archive = |archived| {
        let session = agent.id;
        agent.accepted(RequestBody::ArchiveSession { session, archived });
    };
    archive(true);
    publish(&paths, "alice", (3, "MERGED"), &[comment(2)], &[]);
    look();
    assert_eq!(listed(&mut list), []);
    archive(false);
    look();
    let news = received(&paths, "project", 4).remove(3);
    assert!(news.contains("It was merged."), "{news}");
    assert!(!news.contains("bob"), "{news}");
}
