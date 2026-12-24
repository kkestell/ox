use std::path::Path;

use serde_json::json;

use super::super::session::{Item, Outcome, ToolStatus};
use super::super::*;
use super::{
    choose, deliver, holding, pending, queued, read_call, send, text, tools, user, values, written,
};

/// Ur's agent starting in a session with the settings `stored`.
pub(super) fn start_with(stored: Vec<Setting>) -> (Conversation, Command) {
    let (agent, launch) = Agent::start(
        Harness::Native,
        1,
        None,
        Path::new("/ur"),
        &tools(),
        Some("Use skills."),
    );
    assert_eq!(launch.program, "ur-agent");
    (holding(agent, stored), Command::Write(launch.first))
}

/// One model that takes no effort and two that do.
const READY: &str = r#"{"Ready":{"model":"fixture","effort":"","models":[
    {"id":"fixture","name":"Fixture","efforts":[],"effort":"","context":0,"images":false},
    {"id":"reflect","name":"Reflect","efforts":["low","medium","high"],"effort":"medium","context":0,"images":true},
    {"id":"shallow","name":"Shallow","efforts":["low","high"],"effort":"low","context":0,"images":true}]}}"#;

/// Has the agent end its startup on Fixture.
pub(super) fn begin(c: &mut Conversation) -> Option<Command> {
    feed(c, &READY.replace('\n', ""))
}

pub(super) fn ready() -> Conversation {
    let (mut c, _) = start_with(Vec::new());
    assert_eq!(begin(&mut c), None);
    assert_eq!(c.session.state, State::Ready);
    c
}

/// Working on the prompt "hi".
pub(super) fn working() -> Conversation {
    let mut c = ready();
    send(&mut c, "hi").unwrap();
    c
}

const ANSWER: &str = r#"{"Text":{"thinking":false,"text":"done"}}"#;
const TEXT_END: &str = r#""TextEnd""#;
const COMPLETED: &str = r#"{"Finish":"Completed"}"#;
const INTERRUPTED: &str = r#"{"Finish":"Interrupted"}"#;
const CALL: &str = r#"{"Call":{"id":"a","name":"read","arguments":{"path":"file.txt"}}}"#;

/// Ends the work of [`working`].
pub(super) fn finish(c: &mut Conversation) {
    for line in [ANSWER, TEXT_END, COMPLETED] {
        event(c, line);
    }
}

/// Has the agent apply the setting it was asked for.
pub(super) fn took(c: &mut Conversation) -> Option<Command> {
    feed(c, r#""Configured""#)
}

fn feed(c: &mut Conversation, line: &str) -> Option<Command> {
    c.feed(format!("{line}\n").as_bytes())
}

fn event(c: &mut Conversation, line: &str) {
    assert_eq!(feed(c, line), None, "{line}");
}

#[test]
fn a_turn_shows_what_the_model_says_and_does() {
    let (_, start) = start_with(Vec::new());
    let start = written(start);
    assert_eq!(start["Start"]["session"], 1);
    assert_eq!(start["Start"]["home"], "/ur");
    assert_eq!(start["Start"]["program"], "/bin/urd");
    assert_eq!(start["Start"]["skills"], "Use skills.");

    let mut c = ready();
    let prompt = written(send(&mut c, "hi").unwrap());
    assert_eq!(prompt, json!({"Prompt":{"text":"hi", "images":[]}}));
    let events = [
        r#"{"Text":{"thinking":true,"text":"café\n"}}"#,
        r#"{"Text":{"thinking":false,"text":"part "}}"#,
        r#"{"Text":{"thinking":false,"text":"two"}}"#,
        TEXT_END,
        CALL,
        r#"{"Call":{"id":"b","name":"read","arguments":{"path":"file.txt"}}}"#,
        r#"{"CallStarted":"a"}"#,
        r#"{"CallStarted":"b"}"#,
        r#"{"CallEnded":{"id":"b","text":"second","failed":true}}"#,
        r#"{"CallEnded":{"id":"a","text":"first","failed":false}}"#,
        ANSWER,
        TEXT_END,
        COMPLETED,
    ]
    .join("\n");
    // However its output is split up.
    for byte in events.as_bytes() {
        assert_eq!(c.session.state, State::Working(1));
        assert_eq!(c.feed(&[*byte]), None);
    }
    event(&mut c, "");
    let read = |id: &str, status, result: &str| Item::Tool {
        id: id.into(),
        name: "read".into(),
        arguments: json!({"path":"file.txt"}),
        status,
        result: vec![json!({"type":"text", "text":result})],
    };
    let thought = Item::Text {
        text: "café\n".into(),
        thinking: true,
        complete: true,
    };
    let items = [
        user("hi"),
        thought,
        text("part two", true),
        read("a", ToolStatus::Succeeded, "first"),
        read("b", ToolStatus::Failed, "second"),
        text("done", true),
        Item::Outcome(Outcome::Completed),
    ];
    assert_eq!(c.session.items, items);
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn an_interrupt_ends_the_work_before_the_next_begins() {
    let mut c = working();
    event(&mut c, CALL);
    assert_eq!(written(c.interrupt(1).unwrap()), "Interrupt");
    assert_eq!(c.session.state, State::Interrupting(1));
    assert_eq!(send(&mut c, "too soon"), None);
    event(&mut c, INTERRUPTED);
    let interrupted = Item::Outcome(Outcome::Interrupted);
    assert_eq!(
        c.session.items[1..],
        [read_call(ToolStatus::NotRun), interrupted]
    );
    deliver(&mut c).unwrap();
    assert_eq!(c.session.items.last(), Some(&user("too soon")));
    // A late interrupt of the first work spares the second.
    assert_eq!(c.interrupt(1), None);
    assert_eq!(c.session.state, State::Working(2));
}

#[test]
fn takes_steers_in_order_and_interrupt_drops_the_rest() {
    let mut c = working();
    let mut ids = Vec::new();
    for text in ["left", "right"] {
        let steer = written(send(&mut c, text).unwrap());
        assert_eq!(steer["Steer"][1]["text"], text);
        ids.push(steer["Steer"][0].clone());
    }
    assert_eq!(queued(&c), ["left", "right"]);
    event(&mut c, CALL);
    event(&mut c, &json!({"Taken":ids[0]}).to_string());
    let items = [user("hi"), read_call(ToolStatus::Pending), user("left")];
    assert_eq!(c.session.items, items);
    assert_eq!(queued(&c), ["right"]);
    c.interrupt(1).unwrap();
    assert_eq!(send(&mut c, "too late"), None);
    event(&mut c, INTERRUPTED);
    assert_eq!(queued(&c), ["too late"]);
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn a_steer_the_work_ended_without_begins_the_next() {
    let mut c = working();
    send(&mut c, "late").unwrap();
    finish(&mut c);
    let prompt = written(deliver(&mut c).unwrap());
    assert_eq!(prompt["Prompt"]["text"], "late");
    assert_eq!(c.session.state, State::Working(2));
}

#[test]
fn an_exit_fails_the_work_and_tells_which_calls_ran() {
    let mut c = working();
    event(&mut c, CALL);
    event(&mut c, &CALL.replace(r#""a""#, r#""b""#));
    event(&mut c, r#"{"CallStarted":"b"}"#);
    // Cut off mid-line, so it says nothing.
    assert_eq!(c.feed(ANSWER.as_bytes()), None);
    let exit = ChildExit::Code(1);
    c.exited(exit);
    let [_, not_run, unknown, Item::Outcome(Outcome::Failed(_))] = &*c.session.items else {
        panic!("{:?}", c.session.items)
    };
    for (item, expected) in [
        (not_run, ToolStatus::NotRun),
        (unknown, ToolStatus::Unknown),
    ] {
        assert!(matches!(item, Item::Tool { status, .. } if *status == expected));
    }
    assert_eq!(c.session.state, State::Stopped(Stop::Exited(exit)));
}

#[test]
fn output_that_makes_no_sense_stops_the_agent() {
    let ended = r#"{"CallEnded":{"id":"missing","text":"","failed":false}}"#;
    let again = READY.replace('\n', "");
    for line in ["not JSON", r#"{"Text":{}}"#, ended, &again] {
        let mut c = working();
        event(&mut c, CALL);
        assert_eq!(feed(&mut c, line), Some(Command::Stop), "{line}");
        c.exited(ChildExit::Code(1));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
        assert_eq!(c.session.items[1], read_call(ToolStatus::Unknown));
    }
}

#[test]
fn an_agent_that_cannot_start_says_why() {
    for (line, reason) in [
        (r#"{"Unready":"Sign in first."}"#, "Sign in first."),
        ("not JSON", "invalid agent event"),
        (ANSWER, "the agent worked without a prompt"),
    ] {
        let (mut c, _) = start_with(Vec::new());
        assert_eq!(feed(&mut c, line), Some(Command::Stop));
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.park(), None);
        c.exited(ChildExit::Code(0));
        assert_eq!(
            c.session.state,
            State::Stopped(Stop::Failed(reason.into())),
            "{line}"
        );
    }
}

#[test]
fn a_new_model_keeps_the_effort_if_it_takes_it() {
    let mut c = ready();
    let names = |setting: &Setting| -> Vec<String> {
        setting.choices.iter().map(|c| c.name.clone()).collect()
    };
    let models = ["Fixture", "Reflect", "Shallow"];
    assert_eq!(names(&c.session.settings[0]), models);
    assert_eq!(values(&c.session.settings), [("model", "fixture")]);
    for (setting, value, model, effort) in [
        ("model", "reflect", "reflect", "medium"),
        ("model", "shallow", "shallow", "low"),
        ("effort", "high", "shallow", "high"),
        ("model", "reflect", "reflect", "high"),
    ] {
        let command = written(choose(&mut c, setting, value).unwrap());
        let expected = json!({"Configure":{"model":model, "effort":effort}});
        assert_eq!(command, expected);
        assert_eq!(pending(&c).0, [(setting, value)]);
        assert_eq!(took(&mut c), None);
        assert_eq!(pending(&c), (vec![], None));
        let settings = [("model", model), ("effort", effort)];
        assert_eq!(values(&c.session.settings), settings);
    }
    assert_eq!(names(&c.session.settings[1]), ["Low", "Medium", "High"]);
}

#[test]
fn an_unknown_usage_leaves_the_work_going() {
    let mut c = working();
    event(&mut c, r#"{"Usage":{"Err":"openai: refused"}}"#);
    assert_eq!(c.session.usage, [Err("openai: refused".into())]);
    finish(&mut c);
    assert_eq!(c.session.state, State::Ready);
}
