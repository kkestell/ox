//! Exercise the titles that the user and a small model give sessions, with scripted agents.

mod common;

use std::fs;
use std::process::Command;

use ox_protocol::{ApprovalMode, Paths, RequestBody, ResponseBody};
use serde_json::json;

use common::{
    Agent, HARNESS, idle, open, park, prompt, received, request, roots, scripted, session, started,
    starting, until,
};

/// Starts a session on `harness` with a turn that answers `text` with the same.
fn start(paths: &Paths, harness: &str, text: &str) -> i64 {
    let start = starting(paths, "project", harness, &[], ApprovalMode::Yolo, text);
    started(request(paths, start))
}

fn title(paths: &Paths) -> String {
    session(paths, "project-1").title
}

fn rename(paths: &Paths, session: i64, title: &str) -> ResponseBody {
    let title = title.into();
    request(paths, RequestBody::SetTitle { session, title })
}

/// What models were asked to title, once that is `count` conversations.
fn asked(paths: &Paths, count: usize) -> Vec<String> {
    let file = paths.data().join(HARNESS).join("asked");
    until("a model being asked", || {
        let asked = fs::read_to_string(&file).ok()?;
        let asked: Vec<_> = asked.lines().map(String::from).collect();
        (asked.len() >= count).then_some(asked)
    })
}

/// Waits for oxd to log that it has no title for `reason`.
fn untitled(paths: &Paths, reason: &str) {
    until("the reason for no title", || {
        let log = fs::read_to_string(paths.log()).unwrap();
        log.contains(&format!("writing its title: {reason}"))
            .then_some(())
    });
}

/// How many items the conversation of `session` has.
fn length(paths: &Paths, session: i64) -> usize {
    let mut client = common::Client::new(paths);
    client.send(1, open(session));
    let replies = std::iter::from_fn(|| Some(client.reply(1)));
    replies
        .take_while(|reply| *reply != ResponseBody::SnapshotEnd)
        .filter(|reply| matches!(reply, ResponseBody::Item { .. }))
        .count()
}

#[test]
fn a_model_titles_a_session_once_a_turn_ends_and_only_once() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let id = start(&paths, HARNESS, "one");
    // The scripted model has no title yet, so the next turn's end tries again.
    untitled(&paths, "no title");
    assert_eq!(title(&paths), "one");
    fs::write(paths.data().join(HARNESS).join("title"), "Count to two").unwrap();
    assert_eq!(request(&paths, prompt(id, "two")), ResponseBody::Accepted);
    until("the title", || {
        (title(&paths) == "Count to two").then_some(())
    });
    let asked_twice = asked(&paths, 2);
    for said in ["User: one", "Agent: one", "User: two", "Agent: two"] {
        assert!(asked_twice[1].contains(said), "{asked_twice:?}");
    }
    // Each turn has a prompt, an answer and an outcome, and the title added nothing.
    assert_eq!(length(&paths, id), 6);

    assert_eq!(request(&paths, prompt(id, "three")), ResponseBody::Accepted);
    received(&paths, "project", 3);
    idle(&paths, id);
    park(&paths, id);
    assert_eq!(asked(&paths, 2).len(), 2);
    assert_eq!(title(&paths), "Count to two");
}

#[test]
fn claude_titles_its_sessions() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "claude", "one");
    until("the title", || (title(&paths) == "ok").then_some(()));
}

#[test]
fn a_title_being_written_delays_no_turn_and_gives_way_to_the_users() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let pipe = paths.data().join(HARNESS).join("title");
    fs::create_dir_all(pipe.parent().unwrap()).unwrap();
    // The scripted model answers once this has something.
    assert!(
        Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap()
            .success()
    );
    let id = start(&paths, HARNESS, "one");
    asked(&paths, 1);
    let refused = rename(&paths, id, " ");
    assert!(matches!(refused, ResponseBody::Error { .. }), "{refused:?}");
    assert_eq!(rename(&paths, id, " Mine "), ResponseBody::Accepted);
    assert_eq!(request(&paths, prompt(id, "two")), ResponseBody::Accepted);
    received(&paths, "project", 2);
    idle(&paths, id);
    let unread = session(&paths, "project-1").unread;
    fs::write(&pipe, "Count to two").unwrap();
    untitled(&paths, "the user chose");
    assert_eq!(title(&paths), "Mine");
    assert_eq!(session(&paths, "project-1").unread, unread);

    // The same without an agent, and for the next oxd and agent.
    park(&paths, id);
    assert_eq!(rename(&paths, id, "Still mine"), ResponseBody::Accepted);
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    assert_eq!(title(&paths), "Still mine");
    assert_eq!(request(&paths, prompt(id, "three")), ResponseBody::Accepted);
    received(&paths, "project", 3);
    idle(&paths, id);
    park(&paths, id);
    assert_eq!(title(&paths), "Still mine");
    assert_eq!(asked(&paths, 1).len(), 1);
}

#[test]
fn a_child_goes_by_its_name() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = Agent::working(&paths, ApprovalMode::Yolo);
    fs::create_dir(paths.state().join("project/kid")).unwrap();
    let kid = json!({"name":"kid", "message":"one", "directory":"kid"});
    parent.call("create_session", &kid).unwrap();
    let kid = session(&paths, "kid").id;
    idle(&paths, kid);
    let refused = rename(&paths, kid, "Mine");
    assert!(matches!(refused, ResponseBody::Error { .. }), "{refused:?}");
    // The child's report ends the parent's turn.
    received(&paths, "project", 2);
    idle(&paths, parent.id);
    let asked = asked(&paths, 1);
    assert!(
        asked.iter().all(|one| one.contains("User: wait")),
        "{asked:?}"
    );
}
