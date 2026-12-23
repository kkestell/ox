mod pi;

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};

use serde_json::{Value, json};
use ur_harness::{Change, Choice, ToolServer};
use ur_protocol::ApprovalMode;

use super::pending::Pending;
use super::session::{Item, Outcome, ToolStatus};
use super::*;

fn goose() -> Harness {
    Harness::Acp {
        id: "goose".into(),
        name: "Goose".into(),
        command: vec!["goose".into(), "acp".into()],
        env: [("GOOSE_PATH_ROOT".into(), "/goose".into())].into(),
    }
}

pub(super) fn tools() -> ToolServer {
    ToolServer {
        program: "/bin/urd".into(),
        args: ["mcp", "/state/urd.sock", "1", "token"]
            .map(Into::into)
            .into(),
        instructions: "You are session 1.".into(),
    }
}

/// The tool server of `tools`, as ACP lists it.
fn servers() -> Value {
    json!([{"name":"ur", "command":"/bin/urd", "env":[],
        "args":["mcp", "/state/urd.sock", "1", "token"]}])
}

pub(super) fn holding(agent: Agent, settings: Vec<Setting>) -> Conversation {
    Conversation {
        session: Session::new(None, settings, Pending::default(), Vec::new(), Vec::new()),
        agent,
    }
}

fn from_user(text: &str) -> Message {
    Message {
        from: Author::User,
        text: text.into(),
    }
}

pub(super) fn user(text: &str) -> Item {
    Item::Message(from_user(text))
}

fn start_with(conversation: Option<&str>, stored: Vec<Setting>) -> (Conversation, Command) {
    let (agent, launch) = Agent::start(
        &goose(),
        1,
        conversation,
        Path::new("/project"),
        Path::new("/goose"),
        &tools(),
    );
    assert_eq!(
        (&*launch.program, &*launch.args),
        ("goose", &["acp".into()][..])
    );
    assert_eq!(
        launch.env,
        [("GOOSE_PATH_ROOT".into(), Some("/goose".into()))]
    );
    (holding(agent, stored), Command::Write(launch.first))
}

fn start() -> (Conversation, Command) {
    start_with(None, Vec::new())
}

/// Save `text` for the agent and return the command that gives it to the agent, if it can take it.
pub(super) fn send(c: &mut Conversation, text: &str) -> Option<Command> {
    static ID: AtomicI64 = AtomicI64::new(1);
    let mut waiting = c.session.waiting().to_vec();
    waiting.push(Prompt {
        id: ID.fetch_add(1, Ordering::Relaxed),
        message: from_user(text),
    });
    c.session.wait(waiting);
    c.deliver()
}

fn queued(c: &Conversation) -> Vec<&str> {
    c.session
        .waiting()
        .iter()
        .map(|p| &*p.message.text)
        .collect()
}

fn written(command: Command) -> Value {
    let Command::Write(bytes) = command else {
        panic!("unexpected Stop")
    };
    assert!(bytes.ends_with(b"\n"));
    serde_json::from_slice(&bytes).unwrap()
}

fn event(c: &mut Conversation, record: &Value) {
    assert_eq!(c.feed(format!("{record}\n").as_bytes()), None, "{record}");
}

fn reply(c: &mut Conversation, id: u64, result: &Value) -> Option<Command> {
    let record = json!({"jsonrpc":"2.0", "id":id, "result":result});
    c.feed(format!("{record}\n").as_bytes())
}

fn refuse(c: &mut Conversation, id: u64, message: &str) -> Option<Command> {
    let record = json!({"jsonrpc":"2.0", "id":id, "error":{"code":-32603, "message":message}});
    c.feed(format!("{record}\n").as_bytes())
}

fn update(c: &mut Conversation, update: &Value) {
    let params = json!({"sessionId":"s", "update":update});
    event(
        c,
        &json!({"jsonrpc":"2.0", "method":"session/update", "params":params}),
    );
}

fn chunk(c: &mut Conversation, kind: &str, text: &str) {
    update(
        c,
        &json!({"sessionUpdate":kind, "content":{"type":"text", "text":text}}),
    );
}

/// Configuration options with the model `model`, offering `efforts`, at the first effort.
fn options(model: &str, efforts: &[&str]) -> Value {
    let values = |values: &[&str]| -> Vec<Value> {
        values
            .iter()
            .map(|v| json!({"value":v, "name":v}))
            .collect()
    };
    json!([
        {"id":"model", "name":"Model", "category":"model", "type":"select",
            "currentValue":model, "options":values(&["fixture", "reflect"])},
        {"id":"effort", "name":"Effort", "category":"thought_level", "type":"select",
            "currentValue":efforts[0], "options":values(efforts)},
    ])
}

const INITIALIZED: &str = r#"{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}"#;

fn initialized() -> Value {
    serde_json::from_str(INITIALIZED).unwrap()
}

fn ready() -> Conversation {
    let (mut c, _) = start();
    reply(&mut c, 1, &initialized()).unwrap();
    let new = json!({"sessionId":"s", "configOptions":options("fixture", &["off"])});
    assert_eq!(reply(&mut c, 2, &new), None);
    assert_eq!(c.session.state, State::Ready);
    c
}

/// Working on the prompt "hi", which has the ID 3.
fn working() -> Conversation {
    let mut c = ready();
    send(&mut c, "hi").unwrap();
    c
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

fn requested(c: &mut Conversation) {
    let call = json!({"sessionUpdate":"tool_call", "toolCallId":"a", "title":"read",
        "rawInput":{"path":"file.txt"}});
    update(c, &call);
}

const END: &str = r#"{"stopReason":"end_turn"}"#;
const CANCELLED: &str = r#"{"stopReason":"cancelled"}"#;

fn end(c: &mut Conversation, id: u64, result: &str) -> Option<Command> {
    reply(c, id, &serde_json::from_str(result).unwrap())
}

const RECORDING: &str = include_str!("../../tests/fixtures/goose/1.63.0.jsonl");

#[test]
fn recorded_reads() {
    let (mut c, start) = start();
    let mut sent = Some(written(start));
    for line in RECORDING.split_inclusive('\n') {
        let mut message: Value = serde_json::from_str(line).unwrap();
        if message.get("id").is_some() && message.get("method").is_some() {
            // The recording predates the tool server.
            if message["method"] == "session/new" {
                message["params"]["mcpServers"] = servers();
            }
            let prompt = &message["params"]["prompt"][0]["text"];
            let sent = sent
                .take()
                .unwrap_or_else(|| written(send(&mut c, prompt.as_str().unwrap()).unwrap()));
            assert_eq!(sent, message);
            continue;
        }
        if let Some(command) = c.feed(line.as_bytes()) {
            sent = Some(written(command));
        }
    }
    let session = c.session;
    assert_eq!(session.conversation.as_deref(), Some("20261218_3"));
    assert_eq!(
        values(&session.settings),
        [
            ("provider", "openai"),
            ("model", "fixture"),
            ("effort", "off")
        ]
    );
    let read = |file: &str, result: &str| Item::Tool {
        name: format!("shell · cat {file}"),
        arguments: json!({"command":format!("cat {file}")}),
        status: ToolStatus::Succeeded,
        result: vec![json!({"type":"text","text":result})],
    };
    assert_eq!(
        session.items,
        [
            user("Read first.txt and second.txt."),
            read("first.txt", "part"),
            read("second.txt", "two"),
            text("part two", true),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(session.state, State::Ready);
}

#[test]
fn thoughts_answers_and_calls_take_turns() {
    let mut c = working();
    chunk(&mut c, "agent_thought_chunk", "look");
    chunk(&mut c, "agent_thought_chunk", "ing");
    chunk(&mut c, "agent_message_chunk", "an");
    requested(&mut c);
    chunk(&mut c, "agent_message_chunk", "swer");
    // A user message is the prompt echoed, which the session already holds.
    chunk(&mut c, "user_message_chunk", "hi");
    assert_eq!(end(&mut c, 3, END), None);
    assert_eq!(
        c.session.items,
        [
            user("hi"),
            Item::Text {
                text: "looking".into(),
                thinking: true,
                complete: true
            },
            text("an", true),
            read_call(ToolStatus::NotRun),
            text("swer", true),
            Item::Outcome(Outcome::Completed),
        ]
    );
}

#[test]
fn tool_updates_track_each_call() {
    let mut c = working();
    let call = |id: &str, status: &str| {
        json!({"sessionUpdate":"tool_call", "toolCallId":id, "title":"read",
            "rawInput":{"path":"file.txt"}, "status":status})
    };
    let progress = |id: &str, fields: Value| {
        let mut update = json!({"sessionUpdate":"tool_call_update", "toolCallId":id});
        update
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        update
    };
    let output = |text: &str| json!([{"type":"content", "content":{"type":"text", "text":text}}]);
    update(&mut c, &call("a", "pending"));
    update(&mut c, &call("b", "in_progress"));
    update(&mut c, &progress("a", json!({"status":"in_progress"})));
    update(&mut c, &progress("b", json!({"content":output("partial")})));
    update(
        &mut c,
        &progress("a", json!({"status":"failed", "content":output("first")})),
    );
    assert!(matches!(
        c.session.items[2],
        Item::Tool {
            status: ToolStatus::Running,
            ..
        }
    ));
    let diff = json!({"type":"diff", "path":"/project/file.txt", "newText":"x"});
    update(
        &mut c,
        &progress("b", json!({"status":"completed", "content":[diff]})),
    );
    update(&mut c, &call("c", "pending"));
    update(&mut c, &call("d", "pending"));
    update(
        &mut c,
        &progress(
            "d",
            json!({"status":"in_progress", "content":output("partial")}),
        ),
    );
    c.interrupt(1).unwrap();
    assert_eq!(end(&mut c, 3, CANCELLED), None);
    for (item, expected, result) in [
        (
            1,
            ToolStatus::Failed,
            json!([{"type":"text", "text":"first"}]),
        ),
        (2, ToolStatus::Succeeded, json!([diff])),
        (3, ToolStatus::NotRun, json!([])),
        (
            4,
            ToolStatus::Unknown,
            json!([{"type":"text", "text":"partial"}]),
        ),
    ] {
        let Item::Tool {
            status,
            result: actual,
            ..
        } = &c.session.items[item]
        else {
            panic!()
        };
        assert_eq!((*status, json!(actual)), (expected, result));
    }
    assert_eq!(
        c.session.items.last(),
        Some(&Item::Outcome(Outcome::Interrupted))
    );
}

#[test]
fn interrupt_cancels_and_leaves_the_answer_incomplete() {
    let mut c = working();
    chunk(&mut c, "agent_message_chunk", "Partial");
    assert_eq!(
        written(c.interrupt(1).unwrap()),
        json!({"jsonrpc":"2.0", "method":"session/cancel", "params":{"sessionId":"s"}})
    );
    assert_eq!(c.session.state, State::Interrupting(1));
    assert_eq!(send(&mut c, "too soon"), None);
    assert_eq!(end(&mut c, 3, CANCELLED), None);
    assert_eq!(
        c.session.items[1..],
        [text("Partial", false), Item::Outcome(Outcome::Interrupted)]
    );
    c.deliver().unwrap();
    assert_eq!(c.session.items[3], user("too soon"));
    assert_eq!(c.interrupt(1), None);
    assert_eq!(c.session.state, State::Working(2));
}

#[test]
fn steers_follow_the_turn_in_order_and_interrupt_drops_the_rest() {
    let mut c = working();
    for steer in ["left", "right"] {
        assert_eq!(send(&mut c, steer), Some(Command::Write(Vec::new())));
    }
    assert_eq!(queued(&c), ["left", "right"]);
    chunk(&mut c, "agent_message_chunk", "done");
    let next = written(end(&mut c, 3, END).unwrap());
    assert_eq!(
        next,
        json!({"jsonrpc":"2.0", "id":4, "method":"session/prompt",
            "params":{"sessionId":"s", "prompt":[{"type":"text", "text":"left"}]}})
    );
    assert_eq!(queued(&c), ["right"]);
    assert_eq!(c.session.state, State::Working(1));
    c.interrupt(1).unwrap();
    // The turn ended before the agent saw the cancellation.
    assert_eq!(end(&mut c, 4, END), None);
    assert_eq!(queued(&c), [] as [&str; 0]);
    assert_eq!(
        c.session.items,
        [
            user("hi"),
            text("done", true),
            user("left"),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn turns_end_with_the_stop_reason_or_error() {
    for (result, outcome) in [
        (json!({"stopReason":"max_tokens"}), Outcome::Truncated),
        (
            json!({"stopReason":"refusal"}),
            Outcome::Failed("The agent refused".into()),
        ),
    ] {
        let mut c = working();
        assert_eq!(reply(&mut c, 3, &result), None);
        assert_eq!(c.session.items[1], Item::Outcome(outcome));
    }
    let mut c = working();
    let error = json!({"jsonrpc":"2.0", "id":3,
        "error":{"code":-32603, "message":"Internal error", "data":"HTTP 429"}});
    event(&mut c, &error);
    assert_eq!(
        c.session.items[1],
        Item::Outcome(Outcome::Failed("Internal error: HTTP 429".into()))
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn permission_requests_are_allowed_and_other_requests_refused() {
    let mut c = working();
    let options = json!([{"optionId":"no", "kind":"reject_once"},
        {"optionId":"always", "kind":"allow_always"}, {"optionId":"yes", "kind":"allow_once"}]);
    let ask = json!({"jsonrpc":"2.0", "id":"p", "method":"session/request_permission",
        "params":{"sessionId":"s", "options":options, "toolCall":{"toolCallId":"a"}}});
    let read = json!({"jsonrpc":"2.0", "id":7, "method":"fs/read_text_file", "params":{}});
    let bytes = format!("{ask}\n{read}\n");
    let Some(Command::Write(answers)) = c.feed(bytes.as_bytes()) else {
        panic!("no answers")
    };
    let answers: Vec<Value> = answers
        .trim_ascii_end()
        .split(|&b| b == b'\n')
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect();
    assert_eq!(
        answers,
        [
            json!({"jsonrpc":"2.0", "id":"p",
                "result":{"outcome":{"outcome":"selected", "optionId":"yes"}}}),
            json!({"jsonrpc":"2.0", "id":7,
                "error":{"code":-32601, "message":"Method not found"}}),
        ]
    );
}

#[test]
fn fragmented_records() {
    let records = concat!(
        r#"{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"a\uD83D\uDE03"}}}}"#,
        "\r\n",
        r#"{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"café\n"}}}}"#,
        "\n",
    );
    let mut c = working();
    for byte in records.as_bytes() {
        assert_eq!(c.feed(&[*byte]), None);
    }
    assert_eq!(c.session.items[1], text("a😃café\n", false));
    let mut together = working();
    assert_eq!(together.feed(records.as_bytes()), None);
    assert_eq!(together.session.items, c.session.items);
}

#[test]
fn malformed_work_stops_the_agent() {
    for input in [
        "not JSON",
        "[]",
        r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"bored"}}"#,
        r#"{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call_update","toolCallId":"missing"}}}"#,
    ] {
        let mut c = working();
        requested(&mut c);
        assert_eq!(c.feed(format!("{input}\n").as_bytes()), Some(Command::Stop));
        c.exited(ChildExit::Code(1));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
        assert_eq!(c.session.items[1], read_call(ToolStatus::Unknown));
    }
}

#[test]
fn failed_or_unresumable_startup_stops_the_agent() {
    let refused = |c: &mut Conversation| refuse(c, 1, "Authentication required");
    let version = |c: &mut Conversation| reply(c, 1, &json!({"protocolVersion":2}));
    let unresumable = |c: &mut Conversation| reply(c, 1, &json!({"protocolVersion":1}));
    let unknown = |c: &mut Conversation| {
        reply(c, 1, &initialized()).unwrap();
        refuse(c, 2, "Resource not found")
    };
    for (conversation, input) in [
        (None, refused as fn(&mut Conversation) -> Option<Command>),
        (None, version),
        (Some("s"), unresumable),
        (Some("s"), unknown),
    ] {
        let (mut c, _) = start_with(conversation, Vec::new());
        assert_eq!(input(&mut c), Some(Command::Stop));
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.stop(), None);
        c.exited(ChildExit::Code(0));
        assert!(matches!(c.session.state, State::Stopped(Stop::Failed(_))));
    }
}

#[test]
fn resuming_loads_the_conversation_without_replaying_it() {
    let (mut c, _) = start_with(Some("s"), Vec::new());
    let load = written(reply(&mut c, 1, &initialized()).unwrap());
    assert_eq!(
        load,
        json!({"jsonrpc":"2.0", "id":2, "method":"session/load",
            "params":{"sessionId":"s", "cwd":"/project", "mcpServers":servers()}})
    );
    chunk(&mut c, "user_message_chunk", "earlier");
    chunk(&mut c, "agent_message_chunk", "reply");
    let loaded = json!({"configOptions":options("reflect", &["low", "high"])});
    assert_eq!(reply(&mut c, 2, &loaded), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(c.session.items, []);
    assert_eq!(c.session.conversation, None);
    assert_eq!(
        values(&c.session.settings),
        [("model", "reflect"), ("effort", "low")]
    );
}

#[test]
fn stop_is_final_even_if_replies_arrive_before_exit() {
    let mut interrupted = working();
    interrupted.interrupt(1).unwrap();
    for mut c in [start().0, ready(), working(), interrupted] {
        assert_eq!(c.stop(), Some(Command::Stop));
        assert!(matches!(c.session.state, State::Stopping { .. }));
        assert_eq!(end(&mut c, 3, END), None);
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.interrupt(1), None);
        c.exited(ChildExit::Code(0));
        assert_eq!(c.session.state, State::Stopped(Stop::User));
        assert_eq!(send(&mut c, "no"), None);
        assert_eq!(c.stop(), None);
    }
}

#[test]
fn only_the_users_stop_pauses_a_session() {
    let mut stopped = ready().session;
    assert!(stopped.stop());
    assert!(stopped.unsaved().paused);
    let mut parked = ready().session;
    assert!(parked.park());
    assert!(!parked.unsaved().paused);
}

fn startup() -> Change {
    Change::Ready(Vec::new())
}

#[test]
fn session_needs_no_prompt_echo_final_copy_or_control_reply() {
    let [one, two] = [(1, "one"), (2, "two")].map(|(id, text)| Prompt {
        id,
        message: from_user(text),
    });
    let mut s = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        Vec::new(),
        vec![one.clone(), two],
    );
    assert_eq!(s.prompt(), None);
    s.apply(startup()).unwrap();
    assert_eq!(s.prompt(), Some(one));
    assert_eq!(s.prompt(), None);
    assert_eq!(s.items, [user("one")]);
    assert!(s.interrupt(1));
    assert!(!s.interrupt(1));
    s.apply(Change::Finish(Outcome::Interrupted)).unwrap();
    assert_eq!(s.prompt(), None);
    s.apply(Change::Begin).unwrap();
    assert_eq!(s.state, State::Working(2));
    assert!(!s.interrupt(1));
    s.apply(Change::Add(text("ans", false))).unwrap();
    s.apply(Change::Append(2, "wer".into())).unwrap();
    s.apply(Change::CompleteText(2)).unwrap();
    s.apply(Change::Add(read_call(ToolStatus::Pending)))
        .unwrap();
    s.apply(Change::Finish(Outcome::Completed)).unwrap();
    assert_eq!(s.items[2], text("answer", true));
    assert_eq!(s.items[3], read_call(ToolStatus::NotRun));
    assert_eq!(s.state, State::Ready);
    s.apply(Change::Begin).unwrap();
    assert_eq!(s.state, State::Working(3));
    assert_eq!(s.items.len(), 5);
    s.apply(Change::Add(read_call(ToolStatus::Pending)))
        .unwrap();
    let failed = Stop::Failed("broken pipe".into());
    s.closed(failed.clone());
    assert_eq!(s.state, State::Stopped(failed));
    assert_eq!(
        s.items[5..],
        [
            read_call(ToolStatus::Unknown),
            Item::Outcome(Outcome::Failed("broken pipe".into()))
        ]
    );
}

/// Adds a session without an agent for `message`, a child called `tests` if it has a `parent`.
fn create(store: &store::Store, parent: Option<i64>, message: &Message) -> i64 {
    let name = "tests".to_owned().try_into().unwrap();
    let id = store.reserve().unwrap();
    let new = store::NewSession {
        id,
        child: parent.map(|parent| (parent, &name)),
        directory: "/project",
        harness: "goose",
        mode: ApprovalMode::Yolo,
        state: State::Stopped(Stop::Parked),
        settings: &[],
        pending: &BTreeMap::new(),
        conversation: None,
        message,
    };
    store.create(&new).unwrap();
    id
}

fn save(store: &store::Store, id: i64, session: &mut Session) -> Option<i64> {
    session.save(|session| store.save(id, session)).unwrap()
}

#[test]
fn a_failed_save_leaves_a_report_for_the_next_which_gives_it_once() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = store::Store::open(&dir.path().join("ur.db")).unwrap();
    let parent = create(&store, None, &from_user("delegate"));
    let child = create(&store, Some(parent), &from_session("project-1", "go"));
    let waiting = store.waiting(child).unwrap();
    let mut s = Session::new(
        Some(parent),
        Vec::new(),
        Pending::default(),
        Vec::new(),
        waiting,
    );
    s.apply(startup()).unwrap();
    s.prompt().unwrap();
    s.apply(Change::Finish(Outcome::Completed)).unwrap();
    s.save(|_| anyhow::bail!("disk full")).unwrap_err();
    assert_eq!(save(&store, child, &mut s), Some(parent));
    assert_eq!(save(&store, child, &mut s), None);
    assert_eq!(store.waiting(child).unwrap(), []);
    let reports: Vec<_> = (store.waiting(parent).unwrap().into_iter())
        .map(|prompt| prompt.message)
        .collect();
    assert_eq!(
        reports,
        [
            from_user("delegate"),
            from_session("tests", "Turn completed.")
        ]
    );
}

#[test]
fn reopen_keeps_a_requested_call_as_unknown_and_an_untaken_steer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ur.db");
    let id = {
        let (store, _) = store::Store::open(&path).unwrap();
        let id = create(&store, None, &from_user("first"));
        for text in ["second", "third"] {
            store.enqueue(id, &from_user(text)).unwrap();
        }
        let mut s = Session::new(
            None,
            Vec::new(),
            Pending::default(),
            Vec::new(),
            store.waiting(id).unwrap(),
        );
        s.apply(startup()).unwrap();
        s.prompt().unwrap();
        s.apply(Change::Finish(Outcome::Completed)).unwrap();
        s.prompt().unwrap();
        s.steer().unwrap();
        s.apply(Change::Add(read_call(ToolStatus::Pending)))
            .unwrap();
        save(&store, id, &mut s);
        id
    };
    let (store, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [id]);
    let summary = &store.summaries().unwrap()[&id];
    assert_eq!(summary.harness, "goose");
    assert_eq!(
        summary.state,
        ur_protocol::SessionState::Stopped(Stop::Interrupted)
    );
    let expected = [
        user("first"),
        Item::Outcome(Outcome::Completed),
        user("second"),
        read_call(ToolStatus::Unknown),
        Item::Outcome(Outcome::Interrupted),
    ];
    assert_eq!(
        store.history(id).unwrap(),
        expected
            .into_iter()
            .enumerate()
            .map(|(position, item)| ur_protocol::ResponseBody::Item { position, item })
            .chain([ur_protocol::ResponseBody::Queued {
                messages: vec![
                    Message {
                        from: Author::Ur,
                        text: "Ur restarted during your work. Continue where you left off.".into(),
                    },
                    from_user("third"),
                ],
            }])
            .collect::<Vec<_>>()
    );
}

#[test]
fn reopen_leaves_a_failed_session_until_a_child_reports_or_a_command_ends() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ur.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let id = create(&store, None, &from_user("old"));
    for stop in [
        Stop::Failed("no login".into()),
        Stop::Exited(ChildExit::Code(1)),
    ] {
        let waiting = store.waiting(id).unwrap();
        let mut s = Session::new(None, Vec::new(), Pending::default(), Vec::new(), waiting);
        s.closed(stop);
        save(&store, id, &mut s);
        let (_, resume) = store::Store::open(&path).unwrap();
        assert_eq!(resume, [] as [i64; 0]);
    }
    assert_eq!(store.waiting(id).unwrap().len(), 1);
    let child = create(&store, Some(id), &from_session("project-1", "go"));
    let mut s = Session::new(
        Some(id),
        Vec::new(),
        Pending::default(),
        Vec::new(),
        store.waiting(child).unwrap(),
    );
    s.closed(Stop::Failed("no login".into()));
    save(&store, child, &mut s);
    store.report(child, "Stopped").unwrap();
    let (_, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [id]);
    let ended = Message {
        from: Author::Command {
            work: 1,
            description: "Build".into(),
            succeeded: true,
        },
        text: "built".into(),
    };
    store.notify(child, &ended).unwrap();
    let (_, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [id, child]);
}

fn from_session(name: &str, text: &str) -> Message {
    Message {
        from: Author::Session(name.into()),
        text: text.into(),
    }
}

#[test]
fn a_report_carries_the_answers_of_a_turn_without_the_user() {
    let asked = Item::Message(from_session("parent", "go"));
    let continued = Item::Message(Message {
        from: Author::Ur,
        text: "continue".into(),
    });
    let thought = Item::Text {
        text: "hm".into(),
        thinking: true,
        complete: true,
    };
    let ended = |outcome| Item::Outcome(outcome);
    let failed = || ended(Outcome::Failed("raw error".into()));
    let report = |items: &[Item]| super::session::report(items);
    let earlier = [asked.clone(), text("old", true), ended(Outcome::Completed)];
    let turn = [asked.clone(), text("a", true), thought, text("b", true)];
    let with = |last| [&earlier[..], &turn, &[text("cut", false), last]].concat();
    assert_eq!(
        report(&with(ended(Outcome::Completed))).unwrap(),
        "Turn completed.\n\na\n\nb"
    );
    assert_eq!(
        report(&with(failed())).unwrap(),
        "Turn failed: raw error\n\na\n\nb"
    );
    // The user's part of a turn is not the parent's, nor is any other turn of the user's.
    let shared = [asked.clone(), text("a", true), user("me"), failed()];
    assert_eq!(
        report(&shared).unwrap(),
        "Turn ended. The user took part, so the answer went to them."
    );
    assert_eq!(report(&[user("me"), text("a", true), failed()]), None);
    // A restart splits a turn, which stays one turn to the parent.
    let split = |by: Item| {
        report(&[
            by,
            text("a", true),
            ended(Outcome::Interrupted),
            continued.clone(),
            text("b", true),
            ended(Outcome::Completed),
        ])
    };
    assert_eq!(split(asked.clone()).unwrap(), "Turn completed.\n\na\n\nb");
    assert_eq!(split(user("me")), None);
    // The end of a command begins a turn of its own, for whoever had the command run, no matter
    // whose turns came between.
    let woken = |by: Item, between: Item| {
        let ended = Item::Message(Message {
            from: Author::Command {
                work: 1,
                description: "Build".into(),
                succeeded: true,
            },
            text: "built".into(),
        });
        report(&[
            by,
            text("a", true),
            Item::Outcome(Outcome::Completed),
            between,
            text("c", true),
            Item::Outcome(Outcome::Completed),
            ended,
            text("b", true),
            Item::Outcome(Outcome::Completed),
        ])
    };
    let ours = woken(asked.clone(), user("me"));
    assert_eq!(ours.unwrap(), "Turn completed.\n\nb");
    assert_eq!(woken(user("me"), asked), None);
}

#[test]
fn a_pause_drops_the_users_prompts_and_holds_the_rest_across_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ur.db");
    let (store, _) = store::Store::open(&path).unwrap();
    let [paused, parked] = [(); 2].map(|()| create(&store, None, &from_user("one")));
    let go = from_session("project-1", "go");
    let children = [paused, parked].map(|parent| create(&store, Some(parent), &go));
    let texts = |store: &store::Store, id| -> Vec<String> {
        let waiting = store.waiting(id).unwrap().into_iter();
        waiting.map(|prompt| prompt.message.text).collect()
    };
    let start = |id, parent| {
        let mut s = Session::new(
            parent,
            Vec::new(),
            Pending::default(),
            Vec::new(),
            store.waiting(id).unwrap(),
        );
        s.apply(startup()).unwrap();
        s
    };
    store.enqueue(paused, &from_user("two")).unwrap();
    store
        .enqueue(paused, &from_session("tests", "held"))
        .unwrap();
    let mut s = start(paused, None);
    s.prompt().unwrap();
    save(&store, paused, &mut s);
    assert!(s.interrupt(1));
    save(&store, paused, &mut s);
    s.closed(Stop::Parked);
    save(&store, paused, &mut s);
    assert_eq!(texts(&store, paused), [] as [&str; 0]);
    store
        .enqueue(paused, &from_session("tests", "refused"))
        .unwrap_err();
    // Each child of theirs ends its turn, and this urd stops before waking either parent.
    let ends = [
        (parked, None),
        (children[0], Some(paused)),
        (children[1], Some(parked)),
    ];
    for (id, parent) in ends {
        let mut s = start(id, parent);
        s.prompt().unwrap();
        s.apply(Change::Finish(Outcome::Completed)).unwrap();
        s.closed(Stop::Parked);
        save(&store, id, &mut s);
    }
    drop(store);

    let (store, resume) = store::Store::open(&path).unwrap();
    assert_eq!(resume, [parked]);
    assert_eq!(texts(&store, parked), ["Turn completed."]);
    assert!(store.summaries().unwrap()[&paused].paused);
    store.enqueue(paused, &from_user("three")).unwrap();
    assert_eq!(texts(&store, paused), ["held", "Turn completed.", "three"]);
}

/// The ID and value of each setting.
fn values(settings: &[Setting]) -> Vec<(&str, &str)> {
    (settings.iter())
        .map(|s| (s.id.as_str(), s.value.as_str()))
        .collect()
}

/// The settings `options` reports.
fn reported(options: &Value) -> Vec<Setting> {
    let mut c = ready();
    let changed = json!({"sessionUpdate":"config_option_update", "configOptions":options});
    update(&mut c, &changed);
    c.session.settings
}

#[test]
fn settings_are_the_select_options_but_the_mode() {
    let options = json!([
        {"id":"provider", "name":"Provider", "type":"select", "currentValue":"local",
            "options":[{"value":"local", "name":"Local"}]},
        {"id":"mode", "name":"Mode", "category":"mode", "type":"select", "currentValue":"auto",
            "options":[{"value":"auto", "name":"Auto"}]},
        {"id":"fast", "name":"Fast", "type":"boolean", "currentValue":false},
        {"id":"model", "name":"Model", "category":"model", "type":"select", "currentValue":"terra",
            "options":[{"group":"a", "name":"A", "options":[{"value":"opus", "name":"Opus"}]},
                {"group":"o", "name":"O", "options":[{"value":"terra", "name":"Terra"}]}]},
    ]);
    let choice = |value: &str, name: &str| Choice {
        value: value.into(),
        name: name.into(),
    };
    assert_eq!(
        reported(&options),
        [
            Setting {
                id: "provider".into(),
                name: "Provider".into(),
                value: "local".into(),
                choices: vec![choice("local", "Local")],
            },
            Setting {
                id: "model".into(),
                name: "Model".into(),
                value: "terra".into(),
                choices: vec![choice("opus", "Opus"), choice("terra", "Terra")],
            },
        ]
    );
}

#[test]
fn startup_applies_the_stored_values_the_agent_offers_in_order() {
    let mut stored = reported(&options("reflect", &["off", "high"]));
    stored[1].value = "high".into();
    let (mut c, _) = start_with(None, stored);
    reply(&mut c, 1, &initialized()).unwrap();
    let new = json!({"sessionId":"s", "configOptions":options("fixture", &["off"])});
    let model = written(reply(&mut c, 2, &new).unwrap());
    assert_eq!(
        model,
        json!({"jsonrpc":"2.0", "id":3, "method":"session/set_config_option",
            "params":{"sessionId":"s", "configId":"model", "value":"reflect"}})
    );
    assert_eq!(c.session.state, State::Starting);
    // An agent that ends startup now leaves the stored values to apply next time.
    assert_eq!(
        values(&c.session.settings),
        [("model", "reflect"), ("effort", "high")]
    );
    let selected = json!({"configOptions":options("reflect", &["low", "high"])});
    let effort = written(reply(&mut c, 3, &selected).unwrap());
    assert_eq!(
        effort,
        json!({"jsonrpc":"2.0", "id":4, "method":"session/set_config_option",
            "params":{"sessionId":"s", "configId":"effort", "value":"high"}})
    );
    assert_eq!(c.session.state, State::Starting);
    let selected = json!({"configOptions":options("reflect", &["high", "low"])});
    assert_eq!(reply(&mut c, 4, &selected), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(
        values(&c.session.settings),
        [("model", "reflect"), ("effort", "high")]
    );

    // The agent refuses the stored model, and its own doesn't offer the stored effort.
    let stored = reported(&options("reflect", &["max"]));
    let (mut c, _) = start_with(None, stored);
    reply(&mut c, 1, &initialized()).unwrap();
    let new = json!({"sessionId":"s", "configOptions":options("fixture", &["off"])});
    reply(&mut c, 2, &new).unwrap();
    assert_eq!(refuse(&mut c, 3, "Invalid params"), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(
        values(&c.session.settings),
        [("model", "fixture"), ("effort", "off")]
    );
}

#[test]
fn startup_applies_the_model_before_the_effort_whatever_the_agents_order() {
    let effort_first = |model, efforts: &[&str]| {
        let mut options = options(model, efforts);
        options.as_array_mut().unwrap().reverse();
        options
    };
    let mut c = choosing("reflect", "high");
    let new = json!({"sessionId":"s", "configOptions":effort_first("fixture", &["off"])});
    let model = written(reply(&mut c, 2, &new).unwrap());
    assert_eq!(model["params"]["value"], "reflect");
    let selected = json!({"configOptions":effort_first("reflect", &["low", "high"])});
    let effort = written(reply(&mut c, 3, &selected).unwrap());
    assert_eq!(effort["params"]["value"], "high");
}

#[test]
fn an_agent_that_drops_a_chosen_setting_fails_to_start() {
    let mut c = choosing("reflect", "off");
    let offered = options("fixture", &["off"]);
    let effort = [&offered[1]];
    // In one read, it offers the model and takes it back.
    let new = json!({"jsonrpc":"2.0", "id":2,
        "result":{"sessionId":"s", "configOptions":offered}});
    let dropped = json!({"jsonrpc":"2.0", "method":"session/update", "params":{"sessionId":"s",
        "update":{"sessionUpdate":"config_option_update", "configOptions":effort}}});
    c.feed(format!("{new}\n{dropped}\n").as_bytes());
    let State::Stopping { reason, .. } = &c.session.state else {
        panic!("{:?}", c.session.state)
    };
    let missing = "the agent has no setting model";
    assert_eq!(*reason, Stop::Failed(missing.into()));
}

/// An initialized agent that must start on `model` and `effort`.
fn choosing(model: &str, effort: &str) -> Conversation {
    let chosen = |(id, value): (&str, &str)| Setting {
        id: id.into(),
        name: id.into(),
        value: value.into(),
        choices: Vec::new(),
    };
    let stored = [("effort", effort), ("model", model)].map(chosen);
    let (mut c, _) = start_with(None, stored.into());
    reply(&mut c, 1, &initialized()).unwrap();
    c
}

/// Choose `value` for `setting` and return what the agent is then sent.
pub(super) fn choose(c: &mut Conversation, setting: &str, value: &str) -> Option<Command> {
    c.session.choose(setting.into(), value.into()).unwrap();
    c.deliver()
}

/// The settings pending, and why one was refused.
pub(super) fn pending(c: &Conversation) -> (Vec<(&str, &str)>, Option<&str>) {
    let values = c.session.pending.values().iter();
    let values = values.map(|(id, value)| (&**id, &**value)).collect();
    (values, c.session.pending.refused.as_deref())
}

fn next() -> Prompt {
    Prompt {
        id: 7,
        message: from_user("next"),
    }
}

/// The setting and value `command` asks the agent for.
fn asked(command: Option<Command>) -> (Value, Value) {
    let mut request = written(command.unwrap());
    assert_eq!(request["method"], "session/set_config_option");
    let params = &mut request["params"];
    (params["configId"].take(), params["value"].take())
}

#[test]
fn settings_chosen_during_work_apply_after_it_and_before_the_next_message() {
    let mut c = working();
    // The effort is one only Reflect takes.
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    assert_eq!(choose(&mut c, "effort", "low"), None);
    assert_eq!(choose(&mut c, "effort", "high"), None);
    c.session.wait(vec![next()]);
    assert_eq!(c.deliver(), None, "a message for the new settings steers");
    assert_eq!(
        values(&c.session.settings),
        [("model", "fixture"), ("effort", "off")]
    );

    reply(&mut c, 3, &json!({"stopReason":"end_turn"}));
    assert_eq!(asked(c.deliver()), (json!("model"), json!("reflect")));
    assert_eq!(c.deliver(), None, "one change at a time");
    let on = |effort: &str| {
        let mut on = options("reflect", &["low", "high"]);
        on[1]["currentValue"] = effort.into();
        json!({"configOptions":on})
    };
    reply(&mut c, 4, &on("low"));
    assert_eq!(asked(c.deliver()), (json!("effort"), json!("high")));
    assert_eq!(c.deliver(), None);
    reply(&mut c, 5, &on("high"));
    assert_eq!(pending(&c), (vec![], None));
    assert_eq!(
        values(&c.session.settings),
        [("model", "reflect"), ("effort", "high")]
    );
    let next = written(c.deliver().unwrap());
    assert_eq!(next["method"], "session/prompt");
}

#[test]
fn the_latest_choice_wins_even_over_one_the_agent_is_applying() {
    let mut c = working();
    choose(&mut c, "model", "reflect");
    choose(&mut c, "model", "fixture");
    assert_eq!(pending(&c), (vec![], None), "the agent is on it");

    let mut c = ready();
    let first = choose(&mut c, "model", "reflect");
    assert_eq!(asked(first), (json!("model"), json!("reflect")));
    assert_eq!(choose(&mut c, "model", "fixture"), None);
    assert_eq!(pending(&c), (vec![("model", "fixture")], None));
    let reflect = json!({"configOptions":options("reflect", &["low", "high"])});
    reply(&mut c, 3, &reflect);
    assert_eq!(asked(c.deliver()), (json!("model"), json!("fixture")));
}

#[test]
fn an_answer_for_the_last_model_leaves_the_effort_chosen_for_the_next() {
    let on = |model: &str, effort: &str| {
        let mut on = options(model, &["low", "high"]);
        on[1]["currentValue"] = effort.into();
        json!({"configOptions":on})
    };
    let mut c = ready();
    choose(&mut c, "model", "reflect").unwrap();
    reply(&mut c, 3, &on("reflect", "low"));
    let high = (json!("effort"), json!("high"));
    assert_eq!(asked(choose(&mut c, "effort", "high")), high);
    assert_eq!(choose(&mut c, "model", "fixture"), None);
    assert_eq!(choose(&mut c, "effort", "high"), None);
    c.session.wait(vec![next()]);

    reply(&mut c, 4, &on("reflect", "high"));
    assert_eq!(asked(c.deliver()), (json!("model"), json!("fixture")));
    reply(&mut c, 5, &on("fixture", "low"));
    assert_eq!(asked(c.deliver()), high);
}

#[test]
fn a_choice_the_agent_accepts_without_applying_is_refused() {
    let mut c = ready();
    choose(&mut c, "model", "reflect").unwrap();
    let kept = json!({"configOptions":options("fixture", &["off"])});
    reply(&mut c, 3, &kept);
    let refused = "the agent accepted reflect for model but didn’t apply it";
    assert_eq!(pending(&c), (vec![], Some(refused)));
}

#[test]
fn a_refused_choice_leaves_the_settings_and_says_why_until_the_next() {
    let mut c = working();
    choose(&mut c, "model", "reflect");
    choose(&mut c, "effort", "high");
    reply(&mut c, 3, &json!({"stopReason":"end_turn"}));
    c.deliver().unwrap();
    refuse(&mut c, 4, "Invalid params");
    // The effort was for the model refused.
    assert_eq!(pending(&c), (vec![], Some("Invalid params")));
    assert_eq!(
        values(&c.session.settings),
        [("model", "fixture"), ("effort", "off")]
    );
    c.session.wait(vec![next()]);
    let next = written(c.deliver().unwrap());
    assert_eq!(next["method"], "session/prompt");

    choose(&mut c, "model", "reflect");
    assert_eq!(pending(&c), (vec![("model", "reflect")], None));
    let unknown = c.session.choose("model".into(), "other".into());
    let unknown = unknown.unwrap_err().to_string();
    assert_eq!(unknown, "the agent doesn’t offer other for model");
    assert_eq!(pending(&c), (vec![("model", "reflect")], None));
}

#[test]
fn a_choice_the_agent_withdraws_is_dropped() {
    let mut c = working();
    choose(&mut c, "model", "reflect");
    let withdrawn = json!({"sessionUpdate":"config_option_update", "configOptions":[]});
    update(&mut c, &withdrawn);
    let refused = "the agent doesn’t offer reflect for model";
    assert_eq!(pending(&c), (vec![], Some(refused)));
}

#[test]
fn settings_chosen_while_an_agent_starts_or_stops_are_kept() {
    let stored = reported(&options("fixture", &["off"]));
    let (mut c, _) = start_with(None, stored);
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    reply(&mut c, 1, &initialized()).unwrap();
    let new = json!({"sessionId":"s", "configOptions":options("fixture", &["off"])});
    assert_eq!(reply(&mut c, 2, &new), None);
    assert_eq!(asked(c.deliver()), (json!("model"), json!("reflect")));

    c.stop().unwrap();
    assert_eq!(choose(&mut c, "model", "reflect"), None);
    c.exited(ChildExit::Code(0));
    assert_eq!(pending(&c).0, [("model", "reflect")]);
}

const CLAUDE: &str = include_str!("../../tests/fixtures/claude/2.1.351.jsonl");

fn start_claude() -> (Conversation, Command) {
    let (agent, launch) = Agent::start(
        &Harness::Claude,
        1,
        None,
        Path::new("/project"),
        Path::new("/claude"),
        &tools(),
    );
    assert_eq!(
        launch.args.last().unwrap(),
        "--session-id=00000000-0000-4000-8000-000000000001"
    );
    assert_eq!(
        launch.env.last().unwrap(),
        &("CLAUDE_CONFIG_DIR".into(), Some("/claude".into()))
    );
    (holding(agent, Vec::new()), Command::Write(launch.first))
}

/// Claude's models: Opus, under two aliases, and Haiku, which takes no effort.
const CLAUDE_MODELS: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"2","response":{"models":[
    {"value":"default","resolvedModel":"claude-opus-5-5","displayName":"Default (recommended)","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]},
    {"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus","supportsEffort":true,"supportedEffortLevels":["low","medium","high"]},
    {"value":"haiku","resolvedModel":"claude-haiku-5-5","displayName":"Haiku","supportsEffort":false}]}}}"#;

/// Claude after the replies to its startup requests.
fn claude_ready() -> Conversation {
    let (mut c, _) = start_claude();
    let reply = CLAUDE.split_inclusive('\n').nth(1).unwrap();
    assert_eq!(c.feed(reply.as_bytes()), None);
    assert_eq!(c.session.state, State::Starting);
    let models = CLAUDE_MODELS.replace('\n', "");
    claude_event(&mut c, &models);
    assert_eq!(c.session.state, State::Ready);
    c
}

fn claude_working() -> Conversation {
    let mut c = claude_ready();
    send(&mut c, "slow").unwrap();
    c
}

#[test]
fn claude_recorded_read() {
    let mut lines = CLAUDE.split_inclusive('\n');
    let (_, start) = start_claude();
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
            json!({"type":"control_request", "request_id":"2", "request":{"subtype":"initialize"}})
        ]
    );
    lines.next();
    let mut c = claude_ready();
    assert_eq!(
        values(&c.session.settings),
        [("model", "claude-opus-5-5"), ("effort", "medium")]
    );
    let prompt: Value = serde_json::from_str(lines.next().unwrap()).unwrap();
    let message = prompt["message"]["content"].as_str().unwrap();
    assert_eq!(written(send(&mut c, message).unwrap()), prompt);
    let mut requested = false;
    let mut fragments = Vec::new();
    for line in lines {
        assert_eq!(c.session.state, State::Working(1));
        assert_eq!(c.feed(line.as_bytes()), None);
        requested |= line.contains(r#""status":"requesting""#);
        assert_eq!(c.session.conversation.is_some(), requested);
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
            user(message),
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
    claude_event(&mut c, CLAUDE_CALL);
    assert_eq!(
        written(c.interrupt(1).unwrap()),
        json!({"type":"control_request","request_id":"3",
            "request":{"subtype":"interrupt", "cancel_queued":true}})
    );
    assert_eq!(c.session.state, State::Interrupting(1));
    claude_event(
        &mut c,
        r#"{"type":"control_response","response":{"subtype":"success","request_id":"3","response":{"still_queued":[]}}}"#,
    );
    claude_event(
        &mut c,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","is_error":true,"content":"stopped"}]}}"#,
    );
    claude_event(
        &mut c,
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_tools","errors":["[ede_diagnostic]"]}"#,
    );
    claude_event(&mut c, CLAUDE_IDLE);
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
    let sent = written(send(c, steer).unwrap());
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
    claude_event(&mut c, CLAUDE_CALL);
    let lifecycle = claude_steer(&mut c, "stop");
    claude_event(&mut c, &lifecycle("queued"));
    assert_eq!(queued(&c), ["stop"]);
    claude_event(
        &mut c,
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"done"}]}}"#,
    );
    claude_event(&mut c, &lifecycle("started"));
    assert_eq!(queued(&c), [] as [&str; 0]);
    claude_event(&mut c, CLAUDE_RESULT);
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(
        c.session.items,
        [
            user("slow"),
            Item::Tool {
                name: "Bash".into(),
                arguments: json!({"command":"sleep 30"}),
                status: ToolStatus::Succeeded,
                result: vec![json!({"type":"text","text":"done"})],
            },
            user("stop"),
            Item::Outcome(Outcome::Completed)
        ]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_runs_a_late_steer_before_ending_the_work() {
    let mut c = claude_working();
    claude_event(&mut c, CLAUDE_RESULT);
    let lifecycle = claude_steer(&mut c, "late");
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(c.session.state, State::Working(1));
    claude_event(&mut c, &lifecycle("started"));
    claude_event(&mut c, r#"{"type":"system","subtype":"init"}"#);
    claude_event(&mut c, CLAUDE_RESULT);
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(
        c.session.items,
        [
            user("slow"),
            user("late"),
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
    claude_event(&mut c, &lifecycle("cancelled"));
    claude_event(
        &mut c,
        r#"{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming"}"#,
    );
    claude_event(&mut c, CLAUDE_IDLE);
    assert_eq!(queued(&c), [] as [&str; 0]);
    assert_eq!(
        c.session.items,
        [user("slow"), Item::Outcome(Outcome::Interrupted)]
    );
    assert_eq!(c.session.state, State::Ready);
}

#[test]
fn claude_refused_interrupt_resumes_work() {
    let mut c = claude_working();
    c.interrupt(1).unwrap();
    claude_event(
        &mut c,
        r#"{"type":"control_response","response":{"subtype":"error","request_id":"3","error":"no"}}"#,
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

fn claude_event(c: &mut Conversation, record: &str) {
    assert_eq!(c.feed(format!("{record}\n").as_bytes()), None, "{record}");
}

fn claude_reply(c: &mut Conversation, record: &Value) -> Option<Command> {
    c.feed(format!("{record}\n").as_bytes())
}

#[test]
fn claude_lists_models_once_with_aliases_named_for_the_last() {
    let c = claude_ready();
    let names = |setting: &Setting| -> Vec<(String, String)> {
        (setting.choices.iter())
            .map(|c| (c.value.clone(), c.name.clone()))
            .collect()
    };
    let pair = |value: &str, name: &str| (value.to_owned(), name.to_owned());
    assert_eq!(
        names(&c.session.settings[0]),
        [
            pair("claude-opus-5-5", "Opus"),
            pair("claude-haiku-5-5", "Haiku")
        ]
    );
    assert_eq!(
        names(&c.session.settings[1]),
        [
            pair("low", "Low"),
            pair("medium", "Medium"),
            pair("high", "High")
        ]
    );
}

#[test]
fn claude_applies_a_setting_and_reports_what_it_left() {
    for (response, refused) in [
        (json!({"subtype":"success"}), None),
        (
            json!({"subtype":"error", "error":"no such model"}),
            Some("no such model"),
        ),
    ] {
        let mut c = claude_ready();
        let request = written(choose(&mut c, "model", "claude-haiku-5-5").unwrap());
        assert_eq!(request["request_id"], "3");
        // Haiku takes no effort, so Claude chooses.
        assert_eq!(
            request["request"],
            json!({"subtype":"apply_flag_settings",
                "settings":{"model":"claude-haiku-5-5", "effortLevel":null}})
        );
        let mut response = response;
        response["request_id"] = "3".into();
        let record = json!({"type":"control_response", "response":response});
        if refused.is_none() {
            let reread = written(claude_reply(&mut c, &record).unwrap());
            assert_eq!(
                reread,
                json!({"type":"control_request", "request_id":"4",
                    "request":{"subtype":"get_settings"}})
            );
            assert_eq!(pending(&c).0, [("model", "claude-haiku-5-5")]);
            let settings = json!({"type":"control_response", "response":{"subtype":"success",
                "request_id":"4", "response":{"applied":{"model":"claude-haiku-5-5"}}}});
            assert_eq!(claude_reply(&mut c, &settings), None);
            assert_eq!(values(&c.session.settings), [("model", "claude-haiku-5-5")]);
        } else {
            assert_eq!(claude_reply(&mut c, &record), None);
            assert_eq!(
                values(&c.session.settings),
                [("model", "claude-opus-5-5"), ("effort", "medium")]
            );
        }
        assert_eq!(pending(&c), (vec![], refused));
    }
    let mut c = claude_ready();
    let request = written(choose(&mut c, "effort", "high").unwrap());
    assert_eq!(
        request["request"]["settings"],
        json!({"model":"claude-opus-5-5", "effortLevel":"high"})
    );
}

#[test]
fn claude_replays_a_model_change_as_command_output_outside_a_run() {
    let mut c = claude_ready();
    let output = "<local-command-stdout>Set model to `claude-haiku-5-5`</local-command-stdout>";
    let replay = json!({"type":"user", "isReplay":true, "local_command_run":{"command":"model"},
        "message":{"role":"user", "content":output}});
    assert_eq!(claude_reply(&mut c, &replay), None);
    assert_eq!(c.session.state, State::Ready);
    assert_eq!(c.session.items, []);
}
