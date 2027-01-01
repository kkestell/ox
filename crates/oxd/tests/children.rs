//! Exercise child sessions through a real daemon and the tools it gives scripted agents.

mod common;

use std::fs;
use std::thread;

use ox_protocol::{ApprovalMode, Paths, Purpose, RequestBody, ResponseBody, SessionState, Stop};
use rusqlite::Connection;
use serde_json::{Value, json};

use common::{
    Agent, Client, HARNESS, call, received, request, roots, scripted, session, sessions, until,
};

/// Creates a session in `folder` whose agent has answered `begin`.
fn start(paths: &Paths, folder: &str) -> i64 {
    let start = common::starting(paths, folder, HARNESS, &[], ApprovalMode::Yolo, "begin");
    let id = common::started(request(paths, start));
    until("the agent answering", || {
        let info = sessions(paths).into_iter().find(|s| s.id == id)?;
        (info.title == "begin" && info.state == SessionState::Ready).then_some(id)
    })
}

/// Prompts that begin and end a turn of the parent's.
const TURN: [&str; 2] = ["wait", "rest"];

/// The messages other than `begin` and those of [`TURN`] that the agent in `parent` took, once
/// there are `count`.
fn told(paths: &Paths, count: usize) -> Vec<String> {
    until(&format!("{count} messages reaching the parent"), || {
        let mut told = received(paths, "parent", 1).split_off(1);
        told.retain(|line| !TURN.contains(&&**line));
        (told.len() >= count).then_some(told)
    })
}

/// Has the agent in `parent` make `calls` in a turn, as it starts sessions only during one.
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

/// Has the agent in `parent` start `name` in the folder `name`, and
/// returns what it is told.
fn child(paths: &Paths, name: &str, message: &str) -> String {
    fs::create_dir_all(paths.state().join(name)).unwrap();
    let arguments = json!({"name":name, "message":message, "directory":format!("../{name}")});
    working(paths, || {
        call(paths, "parent", "create_session", &arguments).unwrap()
    })
}

fn message(paths: &Paths, to: &str, text: &str) -> Result<String, String> {
    let arguments = json!({"to":to, "message":text});
    call(paths, "parent", "send_message", &arguments)
}

fn send(paths: &Paths, session: i64, text: &str) -> ResponseBody {
    request(paths, common::prompt(session, text))
}

/// The first `count` messages the agent in `folder` took, without the headings of those from
/// other sessions.
fn bodies(paths: &Paths, folder: &str, count: usize) -> Vec<String> {
    let received = received(paths, folder, count).into_iter();
    let bodies = received.map(|text| text.rsplit(r"\n\n").next().unwrap().to_owned());
    bodies.collect()
}

/// What the parent's agent reads when `name` reports `text`.
fn report(name: &str, text: &str) -> String {
    format!("Message from {name}, a session you started, not from the user:\\n\\n{text}")
}

#[test]
fn a_child_reports_each_turn_to_its_parent_and_takes_its_messages() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent");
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
        assert!(unknown.ends_with("only ox, claude"), "{unknown}");
    });

    // The tools in the folder are now another session's, whose child or parent none of them is.
    start(&paths, "parent");
    session(&paths, "parent-2");
    for other in ["parent-1", "tests"] {
        message(&paths, other, "three").unwrap_err();
    }
    assert_eq!(sessions(&paths).len(), 3);
}

#[test]
fn a_child_reports_once_the_commands_it_started_have_ended() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "parent");
    child(&paths, "tests", "wait");
    received(&paths, "tests", 1);
    let wait = json!({"command":"until [ -e go ]; do sleep 0.01; done; echo built",
        "description":"Build", "background":true});
    call(&paths, "tests", "shell", &wait).unwrap();
    message(&paths, "tests", "building").unwrap();
    common::idle(&paths, session(&paths, "tests").id);
    fs::write(paths.state().join("tests/go"), []).unwrap();
    let told = told(&paths, 1);
    let [report] = &*told else { panic!("{told:?}") };
    let [building, built] = ["building", "exit code 0"].map(|text| report.find(text).unwrap());
    assert!(building < built, "{report}");
}

#[test]
fn a_parent_chooses_a_childs_model_and_effort_from_those_the_user_allows() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    start(&paths, "parent");
    let create = |name: &str, settings: Value| {
        fs::create_dir_all(paths.state().join(name)).unwrap();
        let arguments = json!({"name":name, "message":"one", "directory":format!("../{name}"),
            "settings":settings});
        working(&paths, || {
            call(&paths, "parent", "create_session", &arguments)
        })
    };
    let listed = || call(&paths, "parent", "list_models", &json!({})).unwrap();
    let own = r#"{"efforts":[],"harness":"ox","model":"test/fixture","name":"Fixture"}"#;
    assert_eq!(listed(), own);
    let high = || json!({"effort":"high", "model":"test/reflect"});
    let refusal = "the user doesn’t allow a child on that model and effort. These are allowed:\n";
    assert_eq!(create("chosen", high()), Err(format!("{refusal}{own}")));

    // At once, for an agent already at work.
    let reflect = common::child_model("test/reflect", "Reflect", &["low", "high"]);
    common::allow(&paths, vec![reflect]);
    let line =
        r#"{"efforts":["low","high"],"harness":"ox","model":"test/reflect","name":"Reflect"}"#;
    let both = format!("{own}\n{line}");
    assert_eq!(listed(), both);
    for refused in [
        json!({"model":"test/gone"}),
        json!({"model":"test/reflect"}),
        json!({"model":"test/reflect", "effort":"medium"}),
    ] {
        assert_eq!(create("chosen", refused), Err(format!("{refusal}{both}")));
    }
    create("chosen", high()).unwrap();
    let completed = report("chosen", "Turn completed.\\n\\none");
    assert_eq!(told(&paths, 1), [completed]);
    let listed = call(&paths, "parent", "list_sessions", &json!({})).unwrap();
    let chosen = r#""settings":{"effort":"high","model":"test/reflect"}"#;
    assert!(listed.contains(chosen), "{listed}");

    // The model can be gone since the user allowed it.
    let gone = common::child_model("test/gone", "Gone", &[]);
    common::allow(&paths, vec![gone.clone()]);
    create("wrong", json!({"model":"test/gone"})).unwrap();
    let failed = told(&paths, 2).remove(1);
    let stopped = report("wrong", "Stopped before its next turn:");
    assert!(failed.starts_with(&stopped), "{failed}");
    // It runs as its agent started once it gets another message.
    message(&paths, "wrong", "two").unwrap();
    received(&paths, "wrong", 2);

    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    let models = vec![gone];
    let read = |purpose| request(&paths, RequestBody::ReadChosenModels { purpose });
    let kept = ResponseBody::HarnessModels { models };
    assert_eq!(read(Purpose::Children), kept);
    // What the user picks from is a choice of its own.
    let models = Vec::new();
    let none = ResponseBody::HarnessModels { models };
    assert_eq!(read(Purpose::Sessions), none);
}

#[test]
fn an_agent_lists_and_reads_the_other_sessions() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent");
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

    let archived = start(&paths, "old");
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
    start(&paths, "parent");
    child(&paths, "startup", "one");
    let taken = told(&paths, 1);
    assert!(taken[0].contains("fixture startup failed"), "{taken:?}");

    // The next oxd finds a message for an agent it can't run.
    child(&paths, "delayed", "two");
    drop(daemon);
    fs::rename(paths.state().join("delayed"), paths.state().join("gone")).unwrap();
    let _daemon = scripted(&paths, &[]);
    let failed = report("delayed", "Stopped before its next turn:");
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
    start(&paths, "parent");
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
        child(&paths, "delayed", "first wait");
    });
    fs::write(paths.state().join("delayed/start"), []).unwrap();
    assert_eq!(bodies(&paths, "delayed", 2), ["first wait", "user"]);
    // The user took part, so the answers are not the parent's.
    let ended = "Turn ended. The user took part, so the answer went to them.";
    assert_eq!(told(&paths, 1), [report("delayed", ended)]);
}

#[test]
fn an_interrupted_session_refuses_messages_and_holds_reports_until_the_user_prompts_it() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent");
    child(&paths, "tests", "stream");
    received(&paths, "tests", 1);
    let stop = |session| {
        common::idle(&paths, session);
        assert_eq!(send(&paths, session, "wait"), ResponseBody::Accepted);
        common::interrupt(&paths, session);
    };
    stop(parent);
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
    stop(tests);
    let refused = message(&paths, "tests", "more").unwrap_err();
    assert!(refused.contains("the user stopped"), "{refused}");
    // A prompt no agent could take leaves the session as it was.
    common::park(&paths, tests);
    let [folder, aside] = ["tests", "aside"].map(|name| paths.state().join(name));
    fs::rename(&folder, &aside).unwrap();
    assert!(matches!(
        send(&paths, tests, "go on"),
        ResponseBody::Error { .. }
    ));
    message(&paths, "tests", "more").unwrap_err();
    fs::rename(aside, folder).unwrap();
    assert_eq!(send(&paths, tests, "go on"), ResponseBody::Accepted);
    message(&paths, "tests", "more").unwrap();
}

#[test]
fn a_childs_agent_messages_its_parent_and_acts_only_while_it_runs() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    start(&paths, "parent");
    fs::create_dir(paths.state().join("kid")).unwrap();
    // On another harness than its parent.
    let mut model = common::child_model("fixture", "Fixture", &[]);
    model.harness = "claude".into();
    common::allow(&paths, vec![model]);
    let arguments = json!({"name":"kid", "message":"one", "directory":"../kid",
        "harness":"claude", "settings":{"model":"fixture"}});
    working(&paths, || {
        call(&paths, "parent", "create_session", &arguments).unwrap()
    });
    let heading = "Message from parent-1, the session that started you, not from the user. \
        Your answers go to it when your turn ends, but not while shell commands you started \
        still run. Stop any you no longer need, and use send_message for what can’t wait:";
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
    common::idle(&paths, session);
    let archived = true;
    let archive = RequestBody::ArchiveSession { session, archived };
    assert_eq!(request(&paths, archive), ResponseBody::Accepted);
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
    start(&paths, "parent");
    let interrupt = |arguments: Value| call(&paths, "parent", "interrupt_session", &arguments);
    child(&paths, "tests", "hold one");
    received(&paths, "tests", 1);
    message(&paths, "tests", "never").unwrap();
    let tests = session(&paths, "tests").id;
    assert_eq!(send(&paths, tests, "wait"), ResponseBody::Accepted);
    interrupt(json!({"name":"tests", "message":"two"})).unwrap();
    assert_eq!(bodies(&paths, "tests", 3), ["hold one", "wait", "two"]);
    // The user's prompt and the parent's message make one turn.
    let ended = "Turn ended. The user took part, so the answer went to them.";
    let reports = ["Turn interrupted.", ended].map(|text| report("tests", text));
    assert_eq!(told(&paths, 2), reports);
    assert!(!session(&paths, "tests").paused);

    // One without work takes the message, and one the user stopped refuses.
    interrupt(json!({"name":"tests", "message":"three"})).unwrap();
    let completed = report("tests", "Turn completed.\\n\\nthree");
    assert_eq!(told(&paths, 3)[2], completed);
    assert_eq!(send(&paths, tests, "wait"), ResponseBody::Accepted);
    common::interrupt(&paths, tests);
    let refused = interrupt(json!({"name":"tests"})).unwrap_err();
    assert!(refused.contains("the user stopped"), "{refused}");
    let unknown = interrupt(json!({"name":"parent-1"})).unwrap_err();
    assert_eq!(unknown, "you have no child named parent-1");
}

#[test]
fn a_family_is_archived_and_restored_together() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let parent = start(&paths, "parent");
    child(&paths, "tests", "hold one");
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
    assert_eq!(send(&paths, tests, "hold two"), ResponseBody::Accepted);
    received(&paths, "tests", 2);
    common::interrupt(&paths, tests);
    assert_eq!(send(&paths, parent, "go on"), ResponseBody::Accepted);
    told(&paths, 2);
    let name = json!({"name":"tests"});
    call(&paths, "parent", "archive_session", &name).unwrap();
    assert_eq!(archived(), [false, true]);
    let refused = message(&paths, "tests", "more").unwrap_err();
    assert_eq!(refused, "session is archived");
    call(&paths, "parent", "unarchive_session", &name).unwrap();
    let refused = message(&paths, "tests", "more").unwrap_err();
    assert!(refused.contains("the user stopped"), "{refused}");
}

#[test]
fn an_agent_retitles_its_session_for_good_but_a_child_keeps_its_name() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Manual);
    let title = || session(&paths, "project-1").title;
    assert_eq!(title(), "wait");
    let renamed = json!({"title":"Fix the parser"});
    agent.call("rename_session", &renamed).unwrap();
    assert_eq!(title(), "Fix the parser");
    let blank = agent.call("rename_session", &json!({"title":" "}));
    assert_eq!(
        blank.unwrap_err(),
        "a title is one line of up to 80 characters"
    );

    fs::create_dir(paths.state().join("project/kid")).unwrap();
    let kid = json!({"name":"kid", "message":"wait", "directory":"kid"});
    agent.call("create_session", &kid).unwrap();
    let refused = call(&paths, "project/kid", "rename_session", &renamed).unwrap_err();
    assert!(refused.contains("goes by its name"), "{refused}");

    // One the user chose is theirs, unless they ask.
    agent.accepted(RequestBody::SetTitle {
        session: agent.id,
        title: "Mine".into(),
    });
    let refused = agent.call("rename_session", &renamed).unwrap_err();
    assert!(refused.contains("the user chose"), "{refused}");
    assert_eq!(title(), "Mine");
    let asked = json!({"title":"Fix the parser", "asked":true});
    agent.call("rename_session", &asked).unwrap();
    assert_eq!(title(), "Fix the parser");

    // The next oxd has the agent go on, so both the list and the running session have the title.
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    received(&paths, "project", 2);
    assert_eq!(title(), "Fix the parser");
}
