//! Exercise what a real daemon marks unread for the user, with scripted agents.

mod common;

use std::fs;

use serde_json::json;
use ur_protocol::{ApprovalMode, Paths, RequestBody, ResponseBody, SessionState};

use common::{
    Agent, break_pi, received, request, roots, scripted, session, started, starting, until,
};

fn accepted(paths: &Paths, body: RequestBody) {
    assert_eq!(request(paths, body), ResponseBody::Accepted);
}

fn send(paths: &Paths, session: i64, text: &str) {
    let text = text.into();
    accepted(paths, RequestBody::Send { session, text });
}

fn read(paths: &Paths, session: i64, unread: &str) {
    let unread = unread.into();
    accepted(paths, RequestBody::MarkRead { session, unread });
}

/// What session `name` has unread, once that is something other than `before`.
fn unread(paths: &Paths, name: &str, before: Option<&str>) -> String {
    until("the session being unread", || {
        let unread = session(paths, name).unread;
        unread.filter(|unread| Some(unread.as_str()) != before)
    })
}

#[test]
fn a_turns_end_stays_unread_until_the_user_has_seen_that_one() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let start = starting(&paths, "project", "claude", &[], ApprovalMode::Yolo, "one");
    let id = started(request(&paths, start));
    let current = || session(&paths, "project-1").unread;
    let first = unread(&paths, "project-1", None);
    read(&paths, id, &first);
    assert_eq!(current(), None);

    send(&paths, id, "two");
    let second = unread(&paths, "project-1", Some(&first));
    // As from a page that has yet to hear of the second.
    read(&paths, id, &first);
    assert_eq!(current(), Some(second.clone()));

    // The same without an agent.
    drop(daemon);
    let daemon = scripted(&paths, &[]);
    assert_eq!(current(), Some(second.clone()));
    read(&paths, id, &first);
    assert_eq!(current(), Some(second.clone()));
    read(&paths, id, &second);
    assert_eq!(current(), None);
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    assert_eq!(current(), None);
}

#[test]
fn a_prompt_no_agent_could_take_leaves_the_session_unread() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let folder = paths.state().join("startup");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("start"), []).unwrap();
    let start = starting(&paths, "startup", "pi", &[], ApprovalMode::Yolo, "one");
    let session = started(request(&paths, start));
    let first = unread(&paths, "startup-1", None);
    accepted(&paths, RequestBody::StopSession { session });
    until("the agent stopping", || {
        let state = common::session(&paths, "startup-1").state;
        matches!(state, SessionState::Stopped(_)).then_some(())
    });
    let current = || common::session(&paths, "startup-1").unread;
    assert_eq!(current().as_ref(), Some(&first));
    fs::remove_file(folder.join("start")).unwrap();
    send(&paths, session, "two");
    let failed = unread(&paths, "startup-1", Some(&first));
    // As from a page that has yet to hear of the failure.
    read(&paths, session, &first);
    assert_eq!(current(), Some(failed));
}

/// Has `agent` start a child called `kid` on Pi, in a folder of that name, on `message`.
fn child(agent: &Agent, message: &str) -> i64 {
    let kid = json!({"name":"kid", "message":message, "harness":"pi", "directory":"../kid"});
    agent.call("create_session", &kid).unwrap();
    session(agent.paths, "kid").id
}

#[test]
fn a_childs_work_for_the_user_that_cannot_go_on_leaves_it_unread() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    fs::create_dir(paths.state().join("kid")).unwrap();
    let kid = child(&agent, "one");
    received(&paths, "kid", 1);
    common::idle(&paths, kid);
    assert_eq!(session(&paths, "kid").unread, None);
    send(&paths, kid, "wait");
    received(&paths, "kid", 2);
    drop(daemon);
    break_pi(&paths);
    let _daemon = scripted(&paths, &[]);
    unread(&paths, "kid", None);
}

#[test]
fn an_agent_notifies_the_user_only_during_a_turn() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let folder = paths.state().join("kid");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("events"), "").unwrap();
    let answer = json!({"type":"message_update",
        "assistantMessageEvent":{"type":"text_delta", "contentIndex":0, "delta":"now wait"}});
    fs::write(folder.join("answer"), format!("{answer}\n")).unwrap();
    child(&agent, "inspect");
    send(&paths, agent.id, "two");
    let first = unread(&paths, "project-1", None);

    // A turn on the child's report, which would end quietly.
    fs::write(folder.join("finish"), "").unwrap();
    received(&paths, "project", 3);
    assert_eq!(agent.call("notify_user", &json!({})).unwrap(), "Done.");
    // The command's end is what ends it, as the user's prompt would make it theirs.
    let command = json!({"command":"true", "description":"Try it", "background":true});
    agent.call("shell", &command).unwrap();
    unread(&paths, "project-1", Some(&first));
    let idle = agent.call("notify_user", &json!({})).unwrap_err();
    assert_eq!(idle, "tools only run during your turn");
}
