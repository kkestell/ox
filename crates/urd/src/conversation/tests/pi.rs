use std::path::Path;

use serde_json::{Value, json};
use ur_protocol::ResponseBody;

use super::super::session::{Item, Outcome, ToolStatus};
use super::super::*;
use super::{
    choose, deliver, holding, pending, queued, read_call, send, text, tools, user, values, written,
};

/// Pi starting in a session with the settings `stored`.
pub(super) fn start_with(stored: Vec<Setting>) -> (Conversation, Command) {
    let (agent, launch) = Agent::start(
        Harness::Pi,
        1,
        None,
        Path::new("/pi"),
        &tools(),
        Some("Use skills."),
    );
    let (_, extension) = launch.file.as_ref().unwrap();
    assert!(extension.contains(r"You are session 1.\n\nUse skills."));
    assert_eq!(
        launch.args[launch.args.len() - 2..],
        ["--session", "/pi/sessions/1.jsonl"]
    );
    assert_eq!(
        launch.env.last().unwrap(),
        &("PI_CODING_AGENT_DIR".into(), Some("/pi".into()))
    );
    (holding(agent, stored), Command::Write(launch.first))
}

/// Asserts that `command` clears Pi's queue with `id`, then aborts with the next ID.
fn clears_and_aborts(command: Command, id: u64) {
    let Command::Write(bytes) = command else {
        panic!("unexpected Stop")
    };
    let lines: Vec<Value> = bytes
        .strip_suffix(b"\n")
        .unwrap()
        .split(|&b| b == b'\n')
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(
        lines,
        [
            json!({"type":"clear_queue", "id":id.to_string()}),
            json!({"type":"abort", "id":(id + 1).to_string()})
        ]
    );
}

const RECORDING: &str = include_str!("../../../tests/fixtures/pi/1.10.0.jsonl");

/// Pi's models: one that doesn't reason, one that does, and one two providers offer,
/// which reasons only on the second.
const MODELS: &str = r#"{"type":"response","id":"models","command":"get_available_models","success":true,"data":{"models":[
    {"provider":"loopback","id":"fixture","name":"fixture","reasoning":false},
    {"provider":"loopback","id":"reflect","name":"Reflect","reasoning":true,"thinkingLevelMap":{"minimal":null,"xhigh":"max"}},
    {"provider":"a","id":"shared","name":"Shared","reasoning":false},
    {"provider":"b","id":"shared","name":"Shared","reasoning":true}]}}"#;

/// Answers Pi's startup commands: it is on Fixture.
pub(super) fn begin(c: &mut Conversation) -> Option<Command> {
    event(c, &MODELS.replace('\n', ""));
    assert_eq!(c.session.state, State::Starting);
    c.feed(RECORDING.split_inclusive('\n').nth(1).unwrap().as_bytes())
}

pub(super) fn ready() -> Conversation {
    let (mut c, _) = start_with(Vec::new());
    assert_eq!(begin(&mut c), None);
    assert_eq!(c.session.state, State::Ready);
    c
}

/// Working on the prompt "hi", which has the ID 2.
pub(super) fn working() -> Conversation {
    let mut c = ready();
    send(&mut c, "hi").unwrap();
    c
}

/// Ends the work of [`working`].
pub(super) fn finish(c: &mut Conversation) {
    for record in [STARTED, ANSWER, SETTLED] {
        event(c, record);
    }
}

/// Has Pi carry out the change `id` and report that it is on `model` and `level`. The reply names
/// `set_model` for either setting, as Ur goes by the ID.
pub(super) fn took(c: &mut Conversation, id: u64, model: &str, level: &str) -> Option<Command> {
    let done = json!({"type":"response", "id":id.to_string(), "command":"set_model",
        "success":true});
    let read = written(reply(c, &done).unwrap());
    assert_eq!(read, json!({"id":(id + 1).to_string(), "type":"get_state"}));
    let (provider, model) = model.split_once('/').unwrap();
    let state = json!({"model":{"provider":provider, "id":model}, "thinkingLevel":level});
    reply(
        c,
        &json!({"type":"response", "id":read["id"], "command":"get_state",
            "success":true, "data":state}),
    )
}

/// Has Pi refuse the model it was asked for with `id`, for the reason `error`.
pub(super) fn refuse(c: &mut Conversation, id: u64, error: &str) {
    let refused = json!({"type":"response", "id":id.to_string(), "command":"set_model",
        "success":false, "error":error});
    assert_eq!(reply(c, &refused), None);
}

fn event(c: &mut Conversation, record: &str) {
    assert_eq!(c.feed(format!("{record}\n").as_bytes()), None, "{record}");
}

#[test]
fn recorded_reads() {
    let mut lines = RECORDING.split_inclusive('\n');
    let (_, start) = start_with(Vec::new());
    let Command::Write(start) = start else {
        panic!("unexpected Stop")
    };
    let start: Vec<Value> = (start.trim_ascii_end().split(|&b| b == b'\n'))
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(
        start,
        [
            serde_json::from_str::<Value>(lines.next().unwrap()).unwrap(),
            json!({"id":"models", "type":"get_available_models"})
        ]
    );
    let mut c = ready();
    lines.next();
    assert_eq!(values(&c.session.settings), [("model", "loopback/fixture")]);
    let prompt: Value = serde_json::from_str(lines.next().unwrap()).unwrap();
    let message = prompt["message"].as_str().unwrap();
    assert_eq!(written(send(&mut c, message).unwrap()), prompt);
    assert_eq!(c.session.items, [user(message)]);
    let mut fragments = 0;
    for line in lines {
        assert_eq!(c.session.state, State::Working(1));
        assert_eq!(c.feed(line.as_bytes()), None);
        if line.contains("\"type\":\"text_delta\"") {
            let expected = ["part ", "part two"][fragments];
            assert_eq!(c.session.items[3], text(expected, false));
            fragments += 1;
        }
    }
    assert_eq!(fragments, 2);
    let read = |id: &str, path: &str, result: &str| Item::Tool {
        id: id.into(),
        name: "read".into(),
        arguments: json!({"path":path}),
        status: ToolStatus::Succeeded,
        result: vec![json!({"type":"text","text":result})],
    };
    assert_eq!(
        c.session.items,
        [
            user(message),
            read("call_1", "first.txt", "part"),
            read("call_2", "second.txt", "two"),
            text("part two", true),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

const STARTED: &str = r#"{"type":"response","command":"prompt","id":"2","success":true,"data":{"disposition":"started"}}"#;
const ABORT: &str = r#"{"type":"response","command":"abort","id":"4","success":true}"#;
const ABORTED: &str = r#"{"type":"agent_settled","aborted":true}"#;
const SETTLED: &str = r#"{"type":"agent_settled","aborted":false}"#;
const REQUESTED: &str = r#"{"type":"message_end","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":"a","name":"read","arguments":{"path":"file.txt"}}]}}"#;
const ANSWER: &str = r#"{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"done"}]}}"#;

#[test]
fn corrected_final_text_supersedes_appends_in_the_same_read() {
    let mut c = working();
    event(&mut c, STARTED);
    let delta = r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"wrong prefix"}}"#;
    event(&mut c, delta);
    c.session.publish();
    assert_eq!(c.feed(format!("{delta}\n{ANSWER}\n").as_bytes()), None);
    let replaced = ResponseBody::Item {
        position: 1,
        item: text("done", true),
    };
    assert_eq!(c.session.updates().collect::<Vec<_>>(), [replaced]);
}

#[test]
fn interrupt_waits_for_the_right_reply_and_settlement() {
    for (first, status, second) in [
        (ABORT, ToolStatus::Pending, ABORTED),
        (ABORTED, ToolStatus::NotRun, ABORT),
    ] {
        let mut c = working();
        event(&mut c, STARTED);
        event(&mut c, REQUESTED);
        clears_and_aborts(c.interrupt(1).unwrap(), 3);
        event(&mut c, first);
        assert_eq!(c.session.items[1], read_call(status));
        event(&mut c, &ABORT.replace('4', "2"));
        event(&mut c, &ABORT.replace("abort", "prompt"));
        assert_eq!(c.session.state, State::Interrupting(1));
        assert_eq!(send(&mut c, "too soon"), None);
        event(&mut c, second);
        assert_eq!(c.session.items[1], read_call(ToolStatus::NotRun));
        assert_eq!(
            c.session.items.last(),
            Some(&Item::Outcome(Outcome::Interrupted))
        );
        deliver(&mut c).unwrap();
        assert_eq!(c.session.items.last(), Some(&user("too soon")));
        assert_eq!(c.interrupt(1), None);
        assert_eq!(c.session.state, State::Working(2));
    }
}

#[test]
fn preflight_interrupt_does_not_escape_a_refused_prompt() {
    for compaction in [true, false] {
        let mut c = working();
        assert_eq!(c.interrupt(1), Some(Command::Write(Vec::new())));
        if compaction {
            let command = c.feed(b"{\"type\":\"compaction_start\"}\n").unwrap();
            clears_and_aborts(command, 3);
            event(&mut c, r#"{"type":"compaction_end","aborted":true}"#);
        }
        event(
            &mut c,
            r#"{"type":"response","command":"prompt","id":"2","success":false,"error":"denied"}"#,
        );
        if compaction {
            assert_eq!(c.session.state, State::Interrupting(1));
            event(&mut c, ABORT);
        }
        assert_eq!(
            c.session.items[1],
            Item::Outcome(Outcome::Failed("denied".into()))
        );
        send(&mut c, "next").unwrap();
        event(&mut c, r#"{"type":"agent_start"}"#);
        assert_eq!(c.session.state, State::Working(2));
    }
}

#[test]
fn interrupting_compaction_preserves_the_answer() {
    let mut c = working();
    event(&mut c, STARTED);
    event(&mut c, ANSWER);
    event(&mut c, r#"{"type":"agent_end"}"#);
    event(&mut c, r#"{"type":"compaction_start"}"#);
    c.interrupt(1).unwrap();
    event(&mut c, ABORTED);
    event(&mut c, ABORT);
    assert_eq!(
        c.session.items[1..],
        [text("done", true), Item::Outcome(Outcome::Interrupted)]
    );
}

#[test]
fn retry_is_one_submission() {
    for retry in [true, false] {
        let mut c = working();
        event(&mut c, STARTED);
        event(
            &mut c,
            r#"{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"busy"}}"#,
        );
        event(&mut c, r#"{"type":"agent_end"}"#);
        assert_eq!(c.session.state, State::Working(1));
        let mut expected = vec![user("hi")];
        if retry {
            event(&mut c, r#"{"type":"auto_retry_start"}"#);
            event(&mut c, r#"{"type":"agent_start"}"#);
            event(&mut c, ANSWER);
            expected.extend([text("done", true), Item::Outcome(Outcome::Completed)]);
        } else {
            expected.push(Item::Outcome(Outcome::Failed("busy".into())));
        }
        event(&mut c, SETTLED);
        assert_eq!(c.session.items, expected);
        assert_eq!(c.session.state, State::Ready);
    }
}

#[test]
fn tool_results_match_within_a_turn() {
    let mut c = working();
    event(&mut c, STARTED);
    let turn = r#"{"type":"turn_start"}"#;
    event(&mut c, turn);
    event(
        &mut c,
        r#"{"type":"message_end","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":"a","name":"read","arguments":{}},{"type":"toolCall","id":"b","name":"read","arguments":{}}]}}"#,
    );
    let start = r#"{"type":"tool_execution_start","toolCallId":"a"}"#;
    event(&mut c, start);
    event(&mut c, &start.replace("\"a\"", "\"b\""));
    event(
        &mut c,
        r#"{"type":"tool_execution_end","toolCallId":"b","result":{"content":[{"text":"second"}]},"isError":false,"durationMs":1}"#,
    );
    assert!(matches!(
        c.session.items[1],
        Item::Tool {
            status: ToolStatus::Running,
            ..
        }
    ));
    event(
        &mut c,
        r#"{"type":"tool_execution_end","toolCallId":"a","result":{"content":[{"text":"first"}]},"isError":true,"durationMs":0}"#,
    );
    event(&mut c, turn);
    event(
        &mut c,
        r#"{"type":"message_end","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":"a","name":"write","arguments":{}},{"type":"toolCall","id":"b","name":"write","arguments":{}}]}}"#,
    );
    event(&mut c, start);
    event(
        &mut c,
        r#"{"type":"tool_execution_end","toolCallId":"a","result":{"content":[]},"isError":true}"#,
    );
    event(&mut c, &start.replace("\"a\"", "\"b\""));
    event(
        &mut c,
        r#"{"type":"tool_execution_update","toolCallId":"b","partialResult":{"content":[{"text":"partial"}]}}"#,
    );
    c.exited(ChildExit::Code(1));
    for (item, expected, body) in [
        (1, ToolStatus::Failed, "first"),
        (2, ToolStatus::Succeeded, "second"),
        (3, ToolStatus::NotRun, ""),
        (4, ToolStatus::Unknown, "partial"),
    ] {
        let Item::Tool { status, result, .. } = &c.session.items[item] else {
            panic!()
        };
        assert_eq!(*status, expected);
        if !body.is_empty() {
            assert_eq!(result[0]["text"], body);
        }
    }
    assert_eq!(
        c.session.state,
        State::Stopped(Stop::Exited(ChildExit::Code(1)))
    );
    assert!(matches!(
        c.session.items.last(),
        Some(Item::Outcome(Outcome::Failed(_)))
    ));
}

#[test]
fn fragmented_records_and_split_surrogates() {
    let records = concat!(
        "{\"type\":\"message_update\",\"assistantMessageEvent\":{\"type\":\"thinking_delta\",\"contentIndex\":0,\"delta\":\"café\\n\"}}\r\n",
        r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":1,"delta":"a\uD83D"}}"#,
        "\n",
        r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":1,"delta":"\uDE03b"}}"#,
        "\n",
    );
    let mut c = working();
    for byte in records.as_bytes() {
        assert_eq!(c.feed(&[*byte]), None);
    }
    assert_eq!(
        c.session.items[1],
        Item::Text {
            text: "café\n".into(),
            thinking: true,
            complete: false
        }
    );
    assert_eq!(c.session.items[2], text("a😃b", false));
    let mut together = working();
    assert_eq!(together.feed(records.as_bytes()), None);
    assert_eq!(together.session.items, c.session.items);
    assert_eq!(c.feed(ANSWER.as_bytes()), None);
    c.exited(ChildExit::Code(143));
    assert_eq!(c.session.items[2], text("a😃b", false));
    assert!(matches!(
        c.session.items[3],
        Item::Outcome(Outcome::Failed(_))
    ));
}

#[test]
fn only_a_complete_reply_releases_a_deferred_abort() {
    let mut c = working();
    let summary = format!(
        r#"{{"messages":[{{"type":"agent_settled","text":"{}"}}],"type":"agent_end"}}"#,
        "x".repeat(1 << 20)
    );
    event(&mut c, &summary);
    assert_eq!(c.feed(STARTED.as_bytes()), None);
    assert_eq!(c.interrupt(1), Some(Command::Write(Vec::new())));
    assert!(matches!(c.feed(b"\n"), Some(Command::Write(_))));
}

#[test]
fn prompt_reply_can_follow_settlement_or_report_no_work() {
    let mut c = working();
    event(&mut c, REQUESTED);
    event(&mut c, SETTLED);
    assert_eq!(c.session.items[1], read_call(ToolStatus::NotRun));
    c.session.closed(Stop::Interrupted);
    assert_eq!(c.session.items[1], read_call(ToolStatus::NotRun));
    let mut c = working();
    event(&mut c, ANSWER);
    event(&mut c, SETTLED);
    assert_eq!(c.session.state, State::Working(1));
    event(&mut c, STARTED);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(c.session.items[2], Item::Outcome(Outcome::Completed));
    let mut c = working();
    event(&mut c, &STARTED.replace("started", "handled"));
    assert_eq!(c.session.state, State::Ready);
    assert!(matches!(
        c.session.items[1],
        Item::Outcome(Outcome::Failed(_))
    ));
}

const USER: &str = r#"{"type":"message_start","message":{"role":"user"}}"#;

#[test]
fn takes_steers_in_order_and_interrupt_drops_the_rest() {
    let mut c = working();
    event(&mut c, STARTED);
    event(&mut c, USER);
    for (id, steer) in [("3", "left"), ("4", "right")] {
        assert_eq!(
            written(send(&mut c, steer).unwrap()),
            json!({"id":id, "type":"prompt", "message":steer, "streamingBehavior":"steer"})
        );
        event(
            &mut c,
            &STARTED.replace('2', id).replace("started", "queued"),
        );
    }
    assert_eq!(queued(&c), ["left", "right"]);
    event(&mut c, REQUESTED);
    event(&mut c, USER);
    assert_eq!(
        c.session.items,
        [user("hi"), read_call(ToolStatus::Pending), user("left")]
    );
    assert_eq!(queued(&c), ["right"]);
    clears_and_aborts(c.interrupt(1).unwrap(), 5);
    assert_eq!(send(&mut c, "too late"), None);
    event(&mut c, ABORTED);
    event(&mut c, &ABORT.replace('4', "6"));
    assert_eq!(queued(&c), ["too late"]);
    assert_eq!(
        c.session.items.last(),
        Some(&Item::Outcome(Outcome::Interrupted))
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn steer_after_settling_continues_the_work() {
    let mut c = working();
    event(&mut c, STARTED);
    event(&mut c, USER);
    event(&mut c, ANSWER);
    send(&mut c, "late").unwrap();
    event(&mut c, SETTLED);
    assert_eq!(c.session.state, State::Working(1));
    event(&mut c, &STARTED.replace('2', "3"));
    event(&mut c, r#"{"type":"agent_start"}"#);
    event(&mut c, USER);
    event(&mut c, ANSWER);
    event(&mut c, SETTLED);
    assert_eq!(
        c.session.items,
        [
            user("hi"),
            text("done", true),
            user("late"),
            text("done", true),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn malformed_work_stops_the_agent() {
    for input in [
        r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"\uDE03"}}"#,
        r#"{"type":"message_end","message":{"role":"assistant"}}"#,
        r#"{"type":"tool_execution_end","toolCallId":"missing"}"#,
        r#"{"type":"agent_settled"}"#,
    ] {
        let mut c = working();
        event(&mut c, REQUESTED);
        assert_eq!(c.feed(format!("{input}\n").as_bytes()), Some(Command::Stop));
        c.exited(ChildExit::Code(1));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
        assert_eq!(c.session.items[1], read_call(ToolStatus::Unknown));
    }
}

#[test]
fn unavailable_model_or_invalid_output_fails_startup() {
    for input in [
        "not JSON",
        r#"{"type":"response","id":"1","command":"get_state","success":true,"data":{}}"#,
        r#"{"type":"response","id":"1","command":"get_state","success":true,"data":{"model":{"provider":"unknown","id":"unknown"}}}"#,
    ] {
        let (mut c, _) = start_with(Vec::new());
        assert_eq!(c.feed(format!("{input}\n").as_bytes()), Some(Command::Stop));
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.park(), None);
        c.exited(ChildExit::Code(0));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
    }
}

fn reply(c: &mut Conversation, record: &Value) -> Option<Command> {
    c.feed(format!("{record}\n").as_bytes())
}

#[test]
fn settings_name_shared_models_by_provider_and_list_levels_of_reasoning_ones() {
    let mut c = ready();
    let names = |setting: &Setting| -> Vec<String> {
        setting.choices.iter().map(|c| c.name.clone()).collect()
    };
    assert_eq!(
        names(&c.session.settings[0]),
        ["fixture", "Reflect", "Shared · a", "Shared · b"]
    );
    // Pi chooses a level with the model, so the settings follow from what it reports.
    let set_model = written(choose(&mut c, "model", "loopback/reflect").unwrap());
    assert_eq!(
        set_model,
        json!({"id":"2", "type":"set_model", "provider":"loopback", "modelId":"reflect"})
    );
    let done = json!({"type":"response", "id":"2", "command":"set_model", "success":true});
    assert_eq!(
        written(reply(&mut c, &done).unwrap()),
        json!({"id":"3", "type":"get_state"})
    );
    assert_eq!(pending(&c).0, [("model", "loopback/reflect")]);
    let state = |id: &str, level: &str| {
        json!({"type":"response", "id":id, "command":"get_state", "success":true,
            "data":{"model":{"provider":"loopback", "id":"reflect"}, "thinkingLevel":level}})
    };
    assert_eq!(reply(&mut c, &state("3", "medium")), None);
    assert_eq!(pending(&c), (vec![], None));
    assert_eq!(
        values(&c.session.settings),
        [("model", "loopback/reflect"), ("effort", "medium")]
    );
    assert_eq!(
        names(&c.session.settings[1]),
        ["Off", "Low", "Medium", "High", "Xhigh"]
    );

    let level = written(choose(&mut c, "effort", "high").unwrap());
    assert_eq!(
        level,
        json!({"id":"4", "type":"set_thinking_level", "level":"high"})
    );
    let done = json!({"type":"response", "id":"4", "command":"set_thinking_level", "success":true});
    reply(&mut c, &done).unwrap();
    assert_eq!(reply(&mut c, &state("5", "high")), None);
    assert_eq!(pending(&c), (vec![], None));
    assert_eq!(
        values(&c.session.settings),
        [("model", "loopback/reflect"), ("effort", "high")]
    );
}

#[test]
fn refusing_a_model_keeps_the_settings() {
    let mut c = ready();
    choose(&mut c, "model", "a/shared").unwrap();
    refuse(&mut c, 2, "Model not found: a/shared");
    assert_eq!(pending(&c), (vec![], Some("Model not found: a/shared")));
    assert_eq!(values(&c.session.settings), [("model", "loopback/fixture")]);
}

#[test]
fn an_unreadable_usage_leaves_the_work_going() {
    let mut c = working();
    let status = |text: &str| {
        json!({"type":"extension_ui_request", "id":"1", "method":"setStatus",
            "statusKey":"ur:usage", "statusText":text})
        .to_string()
    };
    event(&mut c, &status(r#"{"error":"openai: refused"}"#));
    event(
        &mut c,
        &status(r#"{"models":"openai/","limits":[{"used":null}]}"#),
    );
    let [Err(told), Err(_)] = &*c.session.usage else {
        panic!("{:?}", c.session.usage)
    };
    assert_eq!(told, "openai: refused");
    finish(&mut c);
    assert_eq!(c.session.state, State::Ready);
}
