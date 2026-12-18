use std::path::Path;

use serde_json::{Value, json};
use ur_agents::Discovery;
use ur_harness::{Change, Discovered, Model, Models};

use super::session::{Outcome, ToolStatus};
use super::*;

fn start() -> (Conversation, Command) {
    let (agent, launch) = Agent::start(Harness::Pi, 1, false, Path::new("/pi"), None);
    assert_eq!(
        launch.args[launch.args.len() - 2..],
        ["--session", "/pi/sessions/1.jsonl"]
    );
    (
        Conversation::start(agent, None, Vec::new()),
        Command::Write(launch.first),
    )
}

fn written(command: Command) -> Value {
    let Command::Write(bytes) = command else {
        panic!("unexpected Stop")
    };
    assert!(bytes.ends_with(b"\n"));
    serde_json::from_slice(&bytes).unwrap()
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

const RECORDING: &str = include_str!("../../tests/fixtures/pi/1.10.0.jsonl");

fn ready() -> Conversation {
    let (mut c, _) = start();
    let reply = RECORDING.split_inclusive('\n').nth(1).unwrap();
    assert_eq!(c.feed(reply.as_bytes()), None);
    assert_eq!(c.session.state, State::Ready);
    c
}

fn working() -> Conversation {
    let mut c = ready();
    c.send("hi").unwrap();
    c
}

fn event(c: &mut Conversation, record: &str) {
    assert_eq!(c.feed(format!("{record}\n").as_bytes()), None, "{record}");
}

fn text(text: &str, complete: bool) -> Item {
    Item::Text {
        text: text.into(),
        complete,
        thinking: false,
    }
}

fn read_call(status: ToolStatus) -> Item {
    Item::Tool {
        name: "read".into(),
        arguments: json!({"path":"file.txt"}),
        status,
        result: vec![],
    }
}

#[test]
fn recorded_reads() {
    let mut lines = RECORDING.split_inclusive('\n');
    let (mut c, start) = start();
    assert_eq!(
        written(start),
        serde_json::from_str::<Value>(lines.next().unwrap()).unwrap()
    );
    assert_eq!(c.feed(lines.next().unwrap().as_bytes()), None);
    assert_eq!(
        c.session.settings,
        Some(settings("loopback/fixture", "off"))
    );
    let prompt: Value = serde_json::from_str(lines.next().unwrap()).unwrap();
    let message = prompt["message"].as_str().unwrap();
    assert_eq!(written(c.send(message).unwrap()), prompt);
    assert_eq!(c.session.items, [Item::User(message.into())]);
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
    let read = |path: &str, result: &str| Item::Tool {
        name: "read".into(),
        arguments: json!({"path":path}),
        status: ToolStatus::Succeeded,
        result: vec![json!({"type":"text","text":result})],
    };
    assert_eq!(
        c.session.items,
        [
            Item::User(message.into()),
            read("first.txt", "part"),
            read("second.txt", "two"),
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
    assert_eq!(c.session.items[1], text("done", true));
    assert_eq!(c.session.changed[&1], None);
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
        assert_eq!(c.send("too soon"), None);
        event(&mut c, second);
        assert_eq!(c.session.items[1], read_call(ToolStatus::NotRun));
        assert_eq!(
            c.session.items.last(),
            Some(&Item::Outcome(Outcome::Interrupted))
        );
        c.send("again").unwrap();
        assert_eq!(c.interrupt(1), None);
        assert_eq!(c.session.state, State::Working(2));
    }
}

#[test]
fn preflight_interrupt_does_not_escape_a_refused_prompt() {
    for compaction in [true, false] {
        let mut c = working();
        assert_eq!(c.interrupt(1), None);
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
        c.send("next").unwrap();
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
        let mut expected = vec![Item::User("hi".into())];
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
    assert_eq!(c.interrupt(1), None);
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
fn pi_takes_steers_in_order_and_interrupt_drops_the_rest() {
    let mut c = working();
    event(&mut c, STARTED);
    event(&mut c, USER);
    for (id, steer) in [("3", "left"), ("4", "right")] {
        assert_eq!(
            written(c.send(steer).unwrap()),
            json!({"id":id, "type":"prompt", "message":steer, "streamingBehavior":"steer"})
        );
        event(
            &mut c,
            &STARTED.replace('2', id).replace("started", "queued"),
        );
    }
    assert_eq!(c.session.queued, ["left", "right"]);
    event(&mut c, REQUESTED);
    event(&mut c, USER);
    assert_eq!(
        c.session.items,
        [
            Item::User("hi".into()),
            read_call(ToolStatus::Pending),
            Item::User("left".into())
        ]
    );
    assert_eq!(c.session.queued, ["right"]);
    clears_and_aborts(c.interrupt(1).unwrap(), 5);
    assert_eq!(c.send("too late"), None);
    event(&mut c, ABORTED);
    event(&mut c, &ABORT.replace('4', "6"));
    assert_eq!(c.session.queued, [] as [String; 0]);
    assert_eq!(
        c.session.items.last(),
        Some(&Item::Outcome(Outcome::Interrupted))
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn pi_steer_after_settling_continues_the_work() {
    let mut c = working();
    event(&mut c, STARTED);
    event(&mut c, USER);
    event(&mut c, ANSWER);
    c.send("late").unwrap();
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
            Item::User("hi".into()),
            text("done", true),
            Item::User("late".into()),
            text("done", true),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn malformed_work_stops_pi() {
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
        let (mut c, _) = start();
        assert_eq!(c.feed(format!("{input}\n").as_bytes()), Some(Command::Stop));
        assert_eq!(c.send("no"), None);
        assert_eq!(c.stop(), None);
        c.exited(ChildExit::Code(0));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
    }
}

#[test]
fn stop_is_final_even_if_replies_arrive_before_exit() {
    let mut interrupted = working();
    assert_eq!(interrupted.interrupt(1), None);
    for mut c in [start().0, ready(), working(), interrupted] {
        assert_eq!(c.stop(), Some(Command::Stop));
        assert!(matches!(c.session.state, State::Stopping { .. }));
        event(&mut c, STARTED);
        assert_eq!(c.send("no"), None);
        assert_eq!(c.interrupt(1), None);
        c.exited(ChildExit::Code(0));
        assert_eq!(c.session.state, State::Stopped(Stop::User));
        assert_eq!(c.send("no"), None);
        assert_eq!(c.stop(), None);
    }
}

fn startup() -> Change {
    Change::Ready(settings("loopback/fixture", "off"))
}

#[test]
fn session_needs_no_prompt_echo_final_copy_or_control_reply() {
    let mut s = Session::new(true, None, Vec::new());
    assert!(!s.begin(None));
    s.apply(startup());
    assert!(s.begin(Some("one")));
    assert!(!s.begin(Some("two")));
    assert_eq!(s.items, [Item::User("one".into())]);
    assert!(s.interrupt(1));
    assert!(!s.interrupt(1));
    s.apply(Change::Finish(Outcome::Interrupted));
    assert!(s.begin(None));
    assert_eq!(s.state, State::Working(2));
    assert!(!s.interrupt(1));
    s.apply(Change::Add(text("ans", false)));
    s.apply(Change::Append(2, "wer".into()));
    s.apply(Change::CompleteText(2));
    s.apply(Change::Add(read_call(ToolStatus::Pending)));
    s.apply(Change::Finish(Outcome::Completed));
    assert_eq!(s.items[2], text("answer", true));
    assert_eq!(s.items[3], read_call(ToolStatus::NotRun));
    assert_eq!(s.state, State::Ready);
    s.apply(Change::Begin);
    assert_eq!(s.state, State::Working(3));
    assert_eq!(s.items.len(), 5);
    let mut fixed = Session::new(false, None, Vec::new());
    fixed.apply(startup());
    assert!(fixed.begin(None));
    assert!(!fixed.interrupt(1));
    fixed.apply(Change::Add(read_call(ToolStatus::Pending)));
    let failed = Stop::Failed("broken pipe".into());
    fixed.closed(failed.clone());
    assert_eq!(fixed.state, State::Stopped(failed));
    assert_eq!(
        fixed.items,
        [
            read_call(ToolStatus::Unknown),
            Item::Outcome(Outcome::Failed("broken pipe".into()))
        ]
    );
}

#[test]
fn reopen_keeps_a_requested_call_as_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ur.db");
    let id = {
        let (store, _) = store::Store::open(&path).unwrap();
        let id = store.start("/project", Harness::Pi).unwrap();
        let mut s = Session::new(true, None, Vec::new());
        s.apply(startup());
        assert!(s.begin(Some("first")));
        s.apply(Change::Finish(Outcome::Completed));
        assert!(s.begin(Some("second")));
        s.apply(Change::Add(read_call(ToolStatus::Pending)));
        store.save(id, &mut s).unwrap();
        id
    };
    let (store, working) = store::Store::open(&path).unwrap();
    assert_eq!(working, [id]);
    assert_eq!(
        store.summaries().unwrap()[&id].state,
        ur_protocol::SessionState::Stopped(Stop::Interrupted)
    );
    let expected = [
        Item::User("first".into()),
        Item::Outcome(Outcome::Completed),
        Item::User("second".into()),
        read_call(ToolStatus::Unknown),
        Item::Outcome(Outcome::Interrupted),
    ];
    assert_eq!(
        store.history(id).unwrap(),
        expected
            .into_iter()
            .enumerate()
            .map(|(position, item)| ur_protocol::ResponseBody::Item { position, item })
            .collect::<Vec<_>>()
    );
}

const CLAUDE: &str = include_str!("../../tests/fixtures/claude/2.1.351.jsonl");

fn start_claude() -> (Conversation, Command) {
    let (agent, launch) = Agent::start(Harness::Claude, 1, false, Path::new("/claude"), None);
    assert_eq!(
        launch.args.last().unwrap(),
        "--session-id=00000000-0000-4000-8000-000000000001"
    );
    assert_eq!(
        launch.env.last().unwrap(),
        &("CLAUDE_CONFIG_DIR".into(), Some("/claude".into()))
    );
    (
        Conversation::start(agent, None, Vec::new()),
        Command::Write(launch.first),
    )
}

fn claude_working() -> Conversation {
    let (mut c, _) = start_claude();
    let reply = CLAUDE.split_inclusive('\n').nth(1).unwrap();
    assert_eq!(c.feed(reply.as_bytes()), None);
    c.send("slow").unwrap();
    c
}

#[test]
fn claude_recorded_read() {
    let mut lines = CLAUDE.split_inclusive('\n');
    let (mut c, start) = start_claude();
    assert_eq!(
        written(start),
        serde_json::from_str::<Value>(lines.next().unwrap()).unwrap()
    );
    assert_eq!(c.feed(lines.next().unwrap().as_bytes()), None);
    assert_eq!(
        c.session.settings,
        Some(settings("claude-opus-5-5", "medium"))
    );
    let prompt: Value = serde_json::from_str(lines.next().unwrap()).unwrap();
    let message = prompt["message"]["content"].as_str().unwrap();
    assert_eq!(written(c.send(message).unwrap()), prompt);
    let mut requested = false;
    let mut fragments = Vec::new();
    for line in lines {
        assert_eq!(c.session.state, State::Working(1));
        assert_eq!(c.feed(line.as_bytes()), None);
        requested |= line.contains(r#""status":"requesting""#);
        assert_eq!(c.session.saved, requested);
        if line.contains(r#""type":"text_delta""#) {
            let Some(Item::Text { text, .. }) = c.session.items.last() else {
                panic!("no text")
            };
            fragments.push(text.clone());
        }
    }
    assert_eq!(
        fragments,
        ["Read", "Reading it.", "It s", "It says fixture contents."]
    );
    assert_eq!(
        c.session.items,
        [
            Item::User(message.into()),
            Item::Text {
                text: "Look first.".into(),
                complete: true,
                thinking: true,
            },
            text("Reading it.", true),
            Item::Tool {
                name: "Read".into(),
                arguments: json!({"file_path":"/project/file.txt"}),
                status: ToolStatus::Succeeded,
                result: vec![json!({"type":"text","text":"1\tfixture contents\n2\t"})],
            },
            text("It says fixture contents.", true),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

const CLAUDE_CALL: &str = r#"{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"t","name":"Bash","input":{"command":"sleep 30"}}]}}"#;
const CLAUDE_IDLE: &str = r#"{"type":"system","subtype":"session_state_changed","state":"idle"}"#;

#[test]
fn claude_interrupt_leaves_a_stopped_call_unknown() {
    let mut c = claude_working();
    event(&mut c, CLAUDE_CALL);
    assert_eq!(
        written(c.interrupt(1).unwrap()),
        json!({"type":"control_request","request_id":"2",
            "request":{"subtype":"interrupt", "cancel_queued":true}})
    );
    assert_eq!(c.session.state, State::Interrupting(1));
    event(
        &mut c,
        r#"{"type":"control_response","response":{"subtype":"success","request_id":"2","response":{"still_queued":[]}}}"#,
    );
    event(
        &mut c,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","is_error":true,"content":"stopped"}]}}"#,
    );
    event(
        &mut c,
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools","errors":["[ede_diagnostic]"]}"#,
    );
    event(&mut c, CLAUDE_IDLE);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(
        c.session.items[1..],
        [
            Item::Tool {
                name: "Bash".into(),
                arguments: json!({"command":"sleep 30"}),
                status: ToolStatus::Unknown,
                result: vec![json!({"type":"text","text":"stopped"})],
            },
            Item::Outcome(Outcome::Interrupted)
        ]
    );
}

const CLAUDE_RESULT: &str = r#"{"type":"result","subtype":"success"}"#;

/// Steers Claude and returns the lifecycle record of the steer in `state`.
fn claude_steer(c: &mut Conversation, steer: &str) -> impl Fn(&str) -> String + use<> {
    let sent = written(c.send(steer).unwrap());
    let uuid = sent["uuid"].as_str().unwrap().to_owned();
    assert_eq!(
        sent,
        json!({"type":"user", "session_id":"", "uuid":uuid, "priority":"next",
            "message":{"role":"user", "content":steer}})
    );
    move |state| {
        format!(r#"{{"type":"command_lifecycle","command_uuid":"{uuid}","state":"{state}"}}"#)
    }
}

#[test]
fn claude_takes_a_steer_after_the_running_tool() {
    let mut c = claude_working();
    event(&mut c, CLAUDE_CALL);
    let lifecycle = claude_steer(&mut c, "stop");
    event(&mut c, &lifecycle("queued"));
    assert_eq!(c.session.queued, ["stop"]);
    event(
        &mut c,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"done"}]}}"#,
    );
    event(&mut c, &lifecycle("started"));
    assert_eq!(c.session.queued, [] as [String; 0]);
    event(&mut c, CLAUDE_RESULT);
    event(&mut c, CLAUDE_IDLE);
    assert_eq!(
        c.session.items,
        [
            Item::User("slow".into()),
            Item::Tool {
                name: "Bash".into(),
                arguments: json!({"command":"sleep 30"}),
                status: ToolStatus::Succeeded,
                result: vec![json!({"type":"text","text":"done"})],
            },
            Item::User("stop".into()),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_runs_a_late_steer_before_ending_the_work() {
    let mut c = claude_working();
    event(&mut c, CLAUDE_RESULT);
    let lifecycle = claude_steer(&mut c, "late");
    event(&mut c, CLAUDE_IDLE);
    assert_eq!(c.session.state, State::Working(1));
    event(&mut c, &lifecycle("started"));
    event(&mut c, r#"{"type":"system","subtype":"init"}"#);
    event(&mut c, CLAUDE_RESULT);
    event(&mut c, CLAUDE_IDLE);
    assert_eq!(
        c.session.items,
        [
            Item::User("slow".into()),
            Item::User("late".into()),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_interrupt_drops_steers_not_taken() {
    let mut c = claude_working();
    let lifecycle = claude_steer(&mut c, "never");
    c.interrupt(1).unwrap();
    event(&mut c, &lifecycle("cancelled"));
    event(
        &mut c,
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming"}"#,
    );
    event(&mut c, CLAUDE_IDLE);
    assert_eq!(c.session.queued, [] as [String; 0]);
    assert_eq!(
        c.session.items,
        [
            Item::User("slow".into()),
            Item::Outcome(Outcome::Interrupted)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_refused_interrupt_resumes_work() {
    let mut c = claude_working();
    c.interrupt(1).unwrap();
    event(
        &mut c,
        r#"{"type":"control_response","response":{"subtype":"error","request_id":"2","error":"no"}}"#,
    );
    assert_eq!(c.session.state, State::Working(1));
}

#[test]
fn claude_failure_before_ready_fails_startup() {
    for input in [
        "Error: not logged in",
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: x"]}"#,
    ] {
        let (mut c, _) = start_claude();
        assert_eq!(c.feed(format!("{input}\n").as_bytes()), Some(Command::Stop));
        c.exited(ChildExit::Code(1));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
    }
}

fn settings(model: &str, effort: &str) -> Settings {
    Settings {
        model: model.into(),
        effort: effort.into(),
    }
}

fn reply(c: &mut Conversation, record: &Value) -> Option<Command> {
    c.feed(format!("{record}\n").as_bytes())
}

#[test]
fn pi_starts_with_settings_and_applies_a_model_before_its_level() {
    let chosen = settings("loopback/reflect", "low");
    let (_, launch) = Agent::start(Harness::Pi, 1, true, Path::new("/pi"), Some(&chosen));
    assert_eq!(
        launch.args[launch.args.len() - 6..],
        [
            "--provider",
            "loopback",
            "--model",
            "reflect",
            "--thinking",
            "low"
        ]
    );
    let mut c = working();
    let set_model = written(c.configure(chosen.clone()).unwrap());
    assert_eq!(
        set_model,
        json!({"id":"3", "type":"set_model", "provider":"loopback", "modelId":"reflect"})
    );
    assert_eq!(c.configure(chosen.clone()), None, "one change at a time");
    // Pi resets the level as it selects the model, so the level waits for the reply.
    let level = reply(
        &mut c,
        &json!({"type":"response", "id":"3", "command":"set_model", "success":true}),
    );
    assert_eq!(
        written(level.unwrap()),
        json!({"id":"4", "type":"set_thinking_level", "level":"low"})
    );
    assert_eq!(c.session.configured, None);
    let done = json!({"type":"response", "id":"4", "command":"set_thinking_level", "success":true});
    assert_eq!(reply(&mut c, &done), None);
    assert_eq!(c.session.configured, Some(Ok(())));
    assert_eq!(c.session.settings, Some(chosen));
    assert_eq!(c.session.state, State::Working(1));
}

#[test]
fn pi_refusing_a_model_keeps_the_settings() {
    let mut c = ready();
    c.configure(settings("loopback/absent", "off")).unwrap();
    let refused = json!({"type":"response", "id":"2", "command":"set_model", "success":false,
        "error":"Model not found: loopback/absent"});
    assert_eq!(reply(&mut c, &refused), None);
    assert_eq!(
        c.session.configured,
        Some(Err("Model not found: loopback/absent".into()))
    );
    assert_eq!(
        c.session.settings,
        Some(settings("loopback/fixture", "off"))
    );
    c.configure(settings("loopback/fixture", "off")).unwrap();
}

#[test]
fn starting_or_stopping_agents_refuse_settings() {
    let (mut starting, _) = start();
    assert_eq!(
        starting.configure(settings("loopback/fixture", "off")),
        None
    );
    let mut stopping = ready();
    stopping.stop().unwrap();
    assert_eq!(
        stopping.configure(settings("loopback/fixture", "off")),
        None
    );
}

#[test]
fn claude_starts_with_settings_and_applies_both_at_once() {
    let chosen = settings("claude-haiku-5-5", "high");
    let (_, launch) = Agent::start(
        Harness::Claude,
        1,
        false,
        Path::new("/claude"),
        Some(&chosen),
    );
    let args = &launch.args[launch.args.len() - 3..];
    assert_eq!(args[..2], ["--model=claude-haiku-5-5", "--effort=high"]);
    for (response, outcome) in [
        (json!({"subtype":"success"}), Ok(())),
        (
            json!({"subtype":"error", "error":"no such model"}),
            Err("no such model".to_owned()),
        ),
    ] {
        let mut c = claude_working();
        let request = written(c.configure(chosen.clone()).unwrap());
        let id = request["request_id"].as_str().unwrap().to_owned();
        assert_eq!(
            request["request"],
            json!({"subtype":"apply_flag_settings",
                "settings":{"model":"claude-haiku-5-5", "effortLevel":"high"}})
        );
        let mut response = response;
        response["request_id"] = id.into();
        let record = json!({"type":"control_response", "response":response});
        assert_eq!(reply(&mut c, &record), None);
        let applied = outcome.is_ok();
        assert_eq!(c.session.configured, Some(outcome));
        let expected = if applied {
            chosen.clone()
        } else {
            settings("claude-opus-5-5", "medium")
        };
        assert_eq!(c.session.settings, Some(expected));
    }
}

#[test]
fn claude_replays_a_model_change_as_command_output_outside_a_run() {
    let (mut c, _) = start_claude();
    let reply_line = CLAUDE.split_inclusive('\n').nth(1).unwrap();
    assert_eq!(c.feed(reply_line.as_bytes()), None);
    let output = "<local-command-stdout>Set model to `claude-haiku-5-5`</local-command-stdout>";
    let replay = json!({"type":"user", "isReplay":true, "local_command_run":{"command":"model"},
        "message":{"role":"user", "content":output}});
    assert_eq!(reply(&mut c, &replay), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(c.session.items, []);
}

fn discover(harness: Harness, replies: &[Value]) -> (Vec<Value>, Models) {
    let (mut discovery, launch) = Discovery::start(harness, Path::new("/home"));
    let mut written = vec![launch.first];
    for reply in replies {
        match discovery.feed(&reply.to_string()).unwrap() {
            Discovered::Read => {}
            Discovered::Write(bytes) => written.push(bytes),
            Discovered::Done(models) => {
                let lines = written.concat();
                let lines = lines.strip_suffix(b"\n").unwrap().split(|&b| b == b'\n');
                return (
                    lines.map(|l| serde_json::from_slice(l).unwrap()).collect(),
                    models,
                );
            }
        }
    }
    panic!("discovery did not finish")
}

fn model(id: &str, provider: &str, name: &str, efforts: &[&str]) -> Model {
    Model {
        id: id.into(),
        provider: provider.into(),
        name: name.into(),
        efforts: efforts.iter().map(|&e| e.into()).collect(),
    }
}

#[test]
fn pi_lists_the_models_it_selects_with_their_levels() {
    let state: Value = serde_json::from_str(RECORDING.lines().nth(1).unwrap()).unwrap();
    let ok = |id: &str, command: &str, data: Value| json!({"type":"response", "id":id, "command":command, "success":true, "data":data});
    let models = json!({"models":[
        {"provider":"loopback", "id":"fixture", "name":"fixture"},
        {"provider":"loopback", "id":"gone", "name":"Gone"},
        {"provider":"loopback", "id":"reflect", "name":"Reflect"},
    ]});
    let (written, offered) = discover(
        Harness::Pi,
        &[
            state,
            ok("2", "get_available_models", models),
            ok("3", "set_model", json!({})),
            ok(
                "4",
                "get_available_thinking_levels",
                json!({"levels":["off"]}),
            ),
            json!({"type":"response", "id":"5", "command":"set_model", "success":false,
                "error":"Model not found: loopback/gone"}),
            ok("6", "set_model", json!({})),
            ok(
                "7",
                "get_available_thinking_levels",
                json!({"levels":["off", "low", "high"]}),
            ),
        ],
    );
    let set = |id: &str, model: &str| json!({"id":id, "type":"set_model", "provider":"loopback", "modelId":model});
    let levels = |id: &str| json!({"id":id, "type":"get_available_thinking_levels"});
    assert_eq!(
        written,
        [
            json!({"id":"1", "type":"get_state"}),
            json!({"id":"2", "type":"get_available_models"}),
            set("3", "fixture"),
            levels("4"),
            set("5", "gone"),
            set("6", "reflect"),
            levels("7"),
        ]
    );
    assert_eq!(
        offered,
        Models {
            models: vec![
                model("loopback/fixture", "loopback", "fixture", &["off"]),
                model(
                    "loopback/reflect",
                    "loopback",
                    "Reflect",
                    &["off", "low", "high"]
                ),
            ],
            default: settings("loopback/fixture", "off"),
        }
    );
}

#[test]
fn claude_lists_models_once_with_aliases_named_for_the_last() {
    let settings_reply: Value = serde_json::from_str(CLAUDE.lines().nth(1).unwrap()).unwrap();
    let mut settings_reply = settings_reply;
    settings_reply["response"]["request_id"] = "2".into();
    let efforts = json!(["low", "high"]);
    let initialize = json!({"type":"control_response", "response":{"subtype":"success",
    "request_id":"1", "response":{"models":[
        {"value":"default", "resolvedModel":"claude-opus-5-5", "displayName":"Default (recommended)",
            "supportsEffort":true, "supportedEffortLevels":efforts},
        {"value":"opus", "resolvedModel":"claude-opus-5-5", "displayName":"Opus",
            "supportsEffort":true, "supportedEffortLevels":efforts},
        {"value":"haiku", "resolvedModel":"claude-haiku-5-5", "displayName":"Haiku",
            "supportsEffort":false},
    ]}}});
    let (written, offered) = discover(Harness::Claude, &[initialize, settings_reply]);
    assert_eq!(
        written
            .iter()
            .map(|w| &w["request"]["subtype"])
            .collect::<Vec<_>>(),
        ["initialize", "get_settings"]
    );
    assert_eq!(
        offered,
        Models {
            models: vec![
                model("claude-opus-5-5", "", "Opus", &["low", "high"]),
                model("claude-haiku-5-5", "", "Haiku", &[]),
            ],
            default: settings("claude-opus-5-5", "medium"),
        }
    );
}
