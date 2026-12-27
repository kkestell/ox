//! Exercise deleting sessions through a real daemon, with scripted agents.

mod common;

use std::fs;

use ox_protocol::{ApprovalMode, Attachments, Output, Paths, RequestBody, ResponseBody};
use rusqlite::Connection;
use serde_json::json;

use common::{
    Agent, Client, HARNESS, open, prompt, received, request, roots, scripted, session, sessions,
    started, starting, until,
};

/// The start of a PNG file, in base64.
const PNG: &str = "iVBORw0KGgo=";

/// The rows of each table that holds what is said in sessions.
fn rows(paths: &Paths) -> [i64; 5] {
    let db = Connection::open(paths.database()).unwrap();
    ["sessions", "items", "outputs", "inbox", "images"].map(|table| {
        let count = format!("SELECT count(*) FROM {table}");
        db.query_row(&count, [], |row| row.get(0)).unwrap()
    })
}

fn delete(paths: &Paths, session: i64) -> ResponseBody {
    request(paths, RequestBody::DeleteSession { session })
}

#[test]
fn a_family_leaves_nothing_behind_but_its_files() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let other = started(request(
        &paths,
        starting(&paths, "other", HARNESS, &[], ApprovalMode::Yolo, "stay"),
    ));
    // The session is also idle before its agent takes the first prompt.
    received(&paths, "other", 1);
    common::idle(&paths, other);
    let kept = rows(&paths);

    let mut agent = Agent::working(&paths, ApprovalMode::Yolo);
    let parent = agent.id;
    let file = paths.state().join("project/red.png");
    fs::write(&file, b"\x89PNG\r\n\x1a\n").unwrap();
    let show = json!({"path":"red.png", "caption":"Red"});
    agent.call("show_image", &show).unwrap();
    assert!(matches!(agent.called().2, Output::Shown { .. }));
    let sleep = json!({"command":"sleep 1000", "description":"Sleep", "background":true});
    agent.call("shell", &sleep).unwrap();
    fs::create_dir(paths.state().join("tests")).unwrap();
    let start = json!({"name":"tests", "message":"hold", "directory":"../tests"});
    agent.call("create_session", &start).unwrap();
    received(&paths, "tests", 1);
    let child = session(&paths, "tests").id;
    // As the real agents save them.
    let conversation = |id| paths.data().join(format!("ox/sessions/{id}.jsonl"));
    fs::create_dir_all(conversation(0).parent().unwrap()).unwrap();
    for id in [other, parent, child] {
        fs::write(conversation(id), "{}\n").unwrap();
    }

    let look = RequestBody::Send {
        session: parent,
        text: "rest".into(),
        images: Attachments::try_from(vec![PNG.to_owned()]).unwrap(),
        queued: false,
    };
    agent.accepted(look);
    common::idle(&paths, parent);
    let ResponseBody::Error { message } = delete(&paths, parent) else {
        panic!("deleted a session whose child works")
    };
    assert_eq!(message, "tests is busy or has a message waiting");
    common::interrupt(&paths, child);
    // The child's report begins a turn of the parent's.
    received(&paths, "project", 3);
    common::idle(&paths, parent);

    let mut list = Client::new(&paths);
    list.send(1, RequestBody::WatchSessions);
    while list.reply(1) != ResponseBody::SnapshotEnd {}
    assert_eq!(delete(&paths, parent), ResponseBody::Accepted);
    let deleted = loop {
        if let ResponseBody::SessionsDeleted { sessions } = list.reply(1) {
            break sessions;
        }
    };
    assert_eq!(deleted, [parent, child]);
    let left = || sessions(&paths).iter().map(|s| s.id).collect::<Vec<_>>();
    assert_eq!(left(), [other]);
    assert_eq!(rows(&paths), kept);
    let files = [other, parent, child].map(|id| conversation(id).exists());
    assert_eq!(files, [true, false, false]);
    assert_eq!(fs::read_dir(paths.shell()).unwrap().count(), 0);
    assert!(file.exists());

    for body in [prompt(parent, "more"), open(parent)] {
        let reply = request(&paths, body);
        let message = format!("no session {parent}");
        assert_eq!(reply, ResponseBody::Error { message });
    }
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    assert_eq!(left(), [other]);
}

#[test]
fn a_child_is_deleted_alone_and_its_name_is_free() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    fs::create_dir(paths.state().join("tests")).unwrap();
    let start = json!({"name":"tests", "message":"one", "directory":"../tests"});
    agent.call("create_session", &start).unwrap();
    let child = session(&paths, "tests").id;
    until("the child being idle", || {
        (delete(&paths, child) == ResponseBody::Accepted).then_some(())
    });
    let left: Vec<_> = sessions(&paths).iter().map(|s| s.id).collect();
    assert_eq!(left, [agent.id]);
    // After the child's report, which ended the first.
    agent.work(3);
    agent.call("create_session", &start).unwrap();
    assert_ne!(session(&paths, "tests").id, child);
}
