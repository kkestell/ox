//! Exercise child sessions through a real daemon, the tools it gives a scripted Claude Code
//! and scripted children.

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::thread;

use rusqlite::Connection;
use serde_json::{Value, json};
use ur_protocol::{ApprovalMode, Paths, RequestBody, ResponseBody, SessionState, Stop};

use common::{Client, call, received, request, roots, scripted, session, sessions, until};

/// Creates a session on `harness` in `folder` whose agent has answered `begin`.
fn start(paths: &Paths, folder: &str, harness: &str) -> i64 {
    let start = common::starting(paths, folder, harness, &[], ApprovalMode::Yolo, "begin");
    let id = common::started(request(paths, start));
    until("the agent answering", || {
        let info = sessions(paths).into_iter().find(|s| s.id == id)?;
        (info.title == "begin" && info.state == SessionState::Ready).then_some(id)
    })
}

/// Prompts that begin and end a turn of the parent's.
const TURN: [&str; 2] = ["wait", "rest"];

/// The messages other than `begin` and those of [`TURN`] that the Claude in `parent` took, once
/// there are `count`.
fn told(paths: &Paths, count: usize) -> Vec<String> {
    until(&format!("{count} messages reaching the parent"), || {
        let mut told = received(paths, "parent", 1).split_off(1);
        told.retain(|line| !TURN.contains(&&**line));
        (told.len() >= count).then_some(told)
    })
}

/// Has the Claude in `parent` make `calls` in a turn, as it starts sessions only during one.
fn working<T>(paths: &Paths, calls: impl FnOnce() -> T) -> T {
    let parent = session(paths, "parent-1").id;
    let prompt = |text: &str| {
        let taken = || {
            let received = received(paths, "parent", 1);
            received.iter().filter(|line| *line == text).count()
        };
        let before = taken();
        assert_eq!(send(paths, parent, text), ResponseBody::Accepted);
        until("the parent taking its prompt", || {
            (taken() > before).then_some(())
        });
    };
    let [begin, end] = TURN;
    common::idle(paths, parent);
    prompt(begin);
    let result = calls();
    prompt(end);
    result
}

/// Has the Claude in `parent` start `name` on the scripted agent in the folder `name`, and
/// returns what it is told.
fn child(paths: &Paths, name: &str, message: &str) -> String {
    fs::create_dir_all(paths.state().join(name)).unwrap();
    let arguments = json!({"name":name, "message":message, "directory":format!("../{name}"),
        "harness":"fixture"});
    working(paths, || {
        call(paths, "parent", "create_session", &arguments).unwrap()
    })
}

fn message(paths: &Paths, to: &str, text: &str) -> Result<String, String> {
    let arguments = json!({"to":to, "message":text});
    call(paths, "parent", "send_message", &arguments)
}

fn send(paths: &Paths, session: i64, text: &str) -> ResponseBody {
    let text = text.into();
    request(paths, RequestBody::Send { session, text })
}

/// What the parent's agent reads when `name` reports `text`.
fn report(name: &str, text: &str) -> String {
    format!("Message from {name}, a session you started, not from the user:\\n\\n{text}")
}

#[test]
fn a_child_reports_each_turn_to_its_parent_and_takes_its_messages() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent", "claude");
    child(&paths, "tests", "one");
    let told = |count| told(&paths, count);
    assert_eq!(told(1), [report("tests", "Turn completed.\\n\\none")]);
    message(&paths, "tests", "two").unwrap();
    assert_eq!(told(2)[1], report("tests", "Turn completed.\\n\\ntwo"));
    message(&paths, "tests", "quit").unwrap();
    let failed = "Turn failed: Agent exited during work";
    assert_eq!(told(3)[2], report("tests", failed));

    let tests = session(&paths, "tests");
    assert_eq!(tests.parent, Some(parent));
    assert_eq!(session(&paths, "parent-1").parent, None);
    start(&paths, "parent", "fixture");
    session(&paths, "parent-2");

    working(&paths, || {
        let refused =
            |arguments: Value| call(&paths, "parent", "create_session", &arguments).unwrap_err();
        let again = refused(json!({"name":"tests", "message":"three"}));
        assert_eq!(again, "you already have a child named tests");
        for name in ["", "not a name"] {
            let invalid = refused(json!({"name":name, "message":"three"}));
            assert_eq!(invalid, "a name is letters, digits, - and _");
        }
        refused(json!({"name":"lost", "message":"three", "directory":"missing"}));
        let unknown = refused(json!({"name":"lost", "message":"three", "harness":"missing"}));
        assert!(unknown.ends_with("only pi, claude, fixture"), "{unknown}");
    });
    message(&paths, "parent-2", "three").unwrap_err();
    assert_eq!(sessions(&paths).len(), 3);
}

#[test]
fn a_parent_chooses_a_childs_settings_from_those_its_agent_offers() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "parent", "claude");
    let create = |name: &str, settings: Value| {
        fs::create_dir(paths.state().join(name)).unwrap();
        let arguments = json!({"name":name, "message":"one", "directory":format!("../{name}"),
            "harness":"fixture", "settings":settings});
        working(&paths, || {
            call(&paths, "parent", "create_session", &arguments).unwrap()
        });
    };
    // Only Reflect takes a high effort.
    create("chosen", json!({"effort":"high", "model":"reflect"}));
    let completed = report("chosen", "Turn completed.\\n\\none");
    assert_eq!(told(&paths, 1), [completed]);
    let listed = call(&paths, "parent", "list_sessions", &json!({})).unwrap();
    let chosen = r#""settings":{"effort":"high","model":"reflect"}"#;
    assert!(listed.contains(chosen), "{listed}");
    // Ahead of any real one on the search path.
    let broken = paths.state().join("pi");
    fs::write(&broken, "#!/bin/sh\necho broken >&2\nexit 1\n").unwrap();
    fs::set_permissions(broken, fs::Permissions::from_mode(0o700)).unwrap();
    let agents = call(&paths, "parent", "list_agents", &json!({})).unwrap();
    let agents: Vec<Value> = (agents.lines())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let failed = "Pi exited during startup: Code(1) broken";
    assert_eq!(agents[0], json!({"id":"pi", "name":"Pi", "error":failed}));
    let model = json!({"id":"fixture", "name":"fixture", "efforts":["off"]});
    assert_eq!(agents[2]["models"][0], model);

    create("wrong", json!({"effort":"high"}));
    let refused = "Stopped before taking your message: the agent set effort to off, not high. \
        It offers off";
    assert_eq!(told(&paths, 2)[1], report("wrong", refused));
    // It runs as its agent started once it gets another message.
    message(&paths, "wrong", "two").unwrap();
    received(&paths, "wrong", 2);
}

#[test]
fn an_agent_lists_and_reads_the_other_sessions() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent", "claude");
    let started = child(&paths, "tests", "one");
    // Its report could end the turn that starts the next.
    told(&paths, 1);
    child(&paths, "slow", "stream");
    received(&paths, "slow", 1);
    until("the first child finishing", || {
        let tests = session(&paths, "tests");
        (tests.state == SessionState::Ready).then_some(())
    });
    message(&paths, "slow", "next").unwrap();
    let call = |tool, arguments| call(&paths, "parent", tool, &arguments);

    let archived = start(&paths, "old", "fixture");
    let archive = RequestBody::ArchiveSession {
        session: archived,
        archived: true,
    };
    until("the session being ready to archive", || {
        (request(&paths, archive.clone()) == ResponseBody::Accepted).then_some(())
    });
    let listed = call("list_sessions", json!({})).unwrap();
    let listed: Vec<Value> = (listed.lines())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let names: Vec<_> = listed.iter().map(|s| &s["name"]).collect();
    assert_eq!(names, ["parent-1", "tests", "slow"]);
    assert_eq!(listed[0]["parent"], Value::Null);
    assert_eq!(listed[1]["parent"], parent);
    let expected = format!("Started session {}.", listed[1]["id"]);
    assert!(started.starts_with(&expected), "{started}");
    assert_eq!(listed[2]["state"], "working");

    let read = |session: &Value| call("read_session", json!({"session":session})).unwrap();
    assert_eq!(
        read(&listed[1]["id"]),
        "Message from parent-1: one\n\nAgent: one\n\nTurn completed.\n\nState: idle"
    );
    let slow = read(&listed[2]["id"]);
    assert!(slow.starts_with("Message from parent-1: stream"), "{slow}");
    let end = "Not yet taken: Message from parent-1: next\n\nState: working";
    assert!(slow.ends_with(end), "{slow}");
    let missing = call("read_session", json!({"session":99})).unwrap_err();
    assert_eq!(missing, "no session 99");
}

#[test]
fn a_child_that_cannot_start_reports_why() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    start(&paths, "parent", "claude");
    child(&paths, "startup", "one");
    let taken = told(&paths, 1);
    assert!(taken[0].contains("fixture startup failed"), "{taken:?}");

    // The next urd finds a message for an agent it can't run.
    child(&paths, "delayed", "two");
    drop(daemon);
    fs::write(paths.state().join("agent"), []).unwrap();
    let _daemon = scripted(&paths, &[]);
    let failed = report("delayed", "Stopped before taking your message:");
    until("the delayed child's failure reaching its parent", || {
        let taken = told(&paths, 1);
        taken
            .iter()
            .any(|line| line.starts_with(&failed))
            .then_some(())
    });
}

#[test]
fn a_child_has_its_first_message_before_anyone_sees_it() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "parent", "claude");
    let mut list = Client::new(&paths);
    list.send(1, RequestBody::WatchSessions);
    thread::scope(|scope| {
        scope.spawn(|| {
            loop {
                if let ResponseBody::Session { session } = list.reply(1)
                    && session.name == "delayed"
                {
                    let sent = send(&paths, session.id, "user");
                    assert_eq!(sent, ResponseBody::Accepted);
                    return;
                }
            }
        });
        child(&paths, "delayed", "first");
    });
    fs::write(paths.state().join("delayed/start"), []).unwrap();
    let taken = received(&paths, "delayed", 2);
    let taken = taken.iter().map(|line| line.split_once(' ').unwrap().1);
    assert_eq!(taken.collect::<Vec<_>>(), ["first", "user"]);
    // The user took part, so the answers are not the parent's.
    let ended = "Turn ended. The user took part, so the answer went to them.";
    assert_eq!(told(&paths, 1), [report("delayed", ended)]);
}

#[test]
fn a_stopped_session_refuses_messages_and_holds_reports_until_the_user_prompts_it() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent", "claude");
    child(&paths, "tests", "stream");
    received(&paths, "tests", 1);
    let stop = |session| request(&paths, RequestBody::StopSession { session });
    assert_eq!(stop(parent), ResponseBody::Accepted);
    until("the parent stopping", || {
        let state = session(&paths, "parent-1").state;
        (state == SessionState::Stopped(Stop::User)).then_some(())
    });
    fs::write(paths.state().join("tests/finish"), []).unwrap();
    let db = Connection::open(paths.database()).unwrap();
    until("the report waiting", || {
        let sql = "SELECT count(*) FROM inbox WHERE session=?";
        let count: i64 = db.query_row(sql, [parent], |row| row.get(0)).unwrap();
        (count == 1).then_some(())
    });
    assert!(session(&paths, "parent-1").paused);
    assert_eq!(send(&paths, parent, "go on"), ResponseBody::Accepted);
    let completed = report("tests", "Turn completed.\\n\\nprefix middle end");
    assert_eq!(told(&paths, 2), [&*completed, "go on"]);
    assert!(!session(&paths, "parent-1").paused);

    let tests = session(&paths, "tests").id;
    assert_eq!(stop(tests), ResponseBody::Accepted);
    let refused = message(&paths, "tests", "more").unwrap_err();
    assert!(refused.contains("the user stopped"), "{refused}");
    // A prompt no agent could take leaves the session as it was.
    until("the child stopping", || {
        let state = session(&paths, "tests").state;
        (state == SessionState::Stopped(Stop::User)).then_some(())
    });
    let agent = paths.state().join("agent");
    let aside = paths.state().join("aside");
    fs::rename(&agent, &aside).unwrap();
    assert!(matches!(
        send(&paths, tests, "go on"),
        ResponseBody::Error { .. }
    ));
    message(&paths, "tests", "more").unwrap_err();
    fs::rename(&aside, &agent).unwrap();
    assert_eq!(send(&paths, tests, "go on"), ResponseBody::Accepted);
    message(&paths, "tests", "more").unwrap();
}

#[test]
fn a_childs_agent_messages_its_parent_and_acts_only_while_it_runs() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "parent", "claude");
    fs::create_dir(paths.state().join("kid")).unwrap();
    let arguments = json!({"name":"kid", "message":"one", "directory":"../kid"});
    working(&paths, || {
        call(&paths, "parent", "create_session", &arguments).unwrap()
    });
    let heading = "Message from parent-1, the session that started you, not from the user. \
        Your answers go to it when your turn ends:";
    let taken = received(&paths, "kid", 1);
    assert_eq!(taken, [format!("{heading}\\n\\none")]);
    let done = report("kid", "Turn completed.\\n\\nok");
    assert_eq!(told(&paths, 1), [done]);

    let nested = json!({"name":"nested", "message":"one"});
    let refused = call(&paths, "kid", "create_session", &nested).unwrap_err();
    assert_eq!(refused, "a child session can’t start sessions");
    let up = json!({"to":"parent-1", "message":"halfway"});
    call(&paths, "kid", "send_message", &up).unwrap();
    assert_eq!(told(&paths, 2)[1], report("kid", "halfway"));

    let session = session(&paths, "kid").id;
    let stopped = request(&paths, RequestBody::StopSession { session });
    assert_eq!(stopped, ResponseBody::Accepted);
    until("the child's agent ending", || {
        let refused = call(&paths, "kid", "send_message", &up).err()?;
        assert_eq!(refused, "this agent has been stopped");
        Some(())
    });
}

#[test]
fn a_parent_interrupts_its_child_and_gives_it_other_work() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "parent", "claude");
    let interrupt = |arguments: Value| call(&paths, "parent", "interrupt_session", &arguments);
    child(&paths, "tests", "wait one");
    received(&paths, "tests", 1);
    message(&paths, "tests", "never").unwrap();
    let tests = session(&paths, "tests").id;
    assert_eq!(send(&paths, tests, "user"), ResponseBody::Accepted);
    interrupt(json!({"name":"tests", "message":"two"})).unwrap();
    let taken = received(&paths, "tests", 3);
    let taken = taken.iter().map(|line| line.split_once(' ').unwrap().1);
    assert_eq!(taken.collect::<Vec<_>>(), ["wait one", "user", "two"]);
    // The user's prompt and the parent's message make one turn.
    let ended = "Turn ended. The user took part, so the answer went to them.";
    let reports = ["Turn interrupted.", ended].map(|text| report("tests", text));
    assert_eq!(told(&paths, 2), reports);
    assert!(!session(&paths, "tests").paused);

    // One without work takes the message, and one the user stopped refuses.
    interrupt(json!({"name":"tests", "message":"three"})).unwrap();
    let completed = report("tests", "Turn completed.\\n\\nthree");
    assert_eq!(told(&paths, 3)[2], completed);
    let stop = RequestBody::StopSession { session: tests };
    assert_eq!(request(&paths, stop), ResponseBody::Accepted);
    let refused = interrupt(json!({"name":"tests"})).unwrap_err();
    assert!(refused.contains("the user stopped"), "{refused}");
    let unknown = interrupt(json!({"name":"parent-1"})).unwrap_err();
    assert_eq!(unknown, "you have no child named parent-1");
}

#[test]
fn a_family_is_archived_and_restored_together() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent", "claude");
    child(&paths, "tests", "wait one");
    received(&paths, "tests", 1);
    common::idle(&paths, parent);
    let tests = session(&paths, "tests").id;
    let archive =
        |session, archived| request(&paths, RequestBody::ArchiveSession { session, archived });
    let archived = || ["parent-1", "tests"].map(|name| session(&paths, name).archived);
    let ResponseBody::Error { message: busy } = archive(parent, true) else {
        panic!("archived a working child")
    };
    assert_eq!(busy, "tests is busy or has a message waiting");
    assert_eq!(archived(), [false, false]);

    call(
        &paths,
        "parent",
        "interrupt_session",
        &json!({"name":"tests"}),
    )
    .unwrap();
    told(&paths, 1);
    until("the family being idle", || {
        (archive(parent, true) == ResponseBody::Accepted).then_some(())
    });
    assert_eq!(archived(), [true, true]);
    until("the agents stopping", || {
        let parked = SessionState::Stopped(Stop::Parked);
        let mut sessions = sessions(&paths).into_iter();
        sessions.all(|s| s.state == parked).then_some(())
    });
    let ResponseBody::Error { message: orphan } = archive(tests, false) else {
        panic!("restored a child without its parent")
    };
    assert_eq!(orphan, "its parent, parent-1, is archived");
    assert_eq!(archive(parent, false), ResponseBody::Accepted);
    assert_eq!(archived(), [false, false]);

    // A parent archives its child alone, which keeps the user's pause.
    assert_eq!(send(&paths, tests, "wait two"), ResponseBody::Accepted);
    received(&paths, "tests", 2);
    let stop = RequestBody::StopSession { session: tests };
    assert_eq!(request(&paths, stop), ResponseBody::Accepted);
    assert_eq!(send(&paths, parent, "go on"), ResponseBody::Accepted);
    told(&paths, 2);
    let name = json!({"name":"tests"});
    until("the child stopping", || {
        call(&paths, "parent", "archive_session", &name).ok()
    });
    assert_eq!(archived(), [false, true]);
    let refused = message(&paths, "tests", "more").unwrap_err();
    assert_eq!(refused, "session is archived");
    call(&paths, "parent", "unarchive_session", &name).unwrap();
    let refused = message(&paths, "tests", "more").unwrap_err();
    assert!(refused.contains("the user stopped"), "{refused}");
}
