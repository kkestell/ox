//! Exercise session commands through a real daemon, holders and scripted Pi.

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Barrier;
use std::thread;

use rusqlite::Connection;
use serde_json::{Value, json};
use ur_hold::{Holder, Status};
use ur_protocol::{HANDOFF, PROTOCOL, Paths, RequestBody, ResponseBody};

use common::{Client, Daemon, KillHolders, request, roots, until, urd};

struct Server<'a> {
    paths: &'a Paths,
    db: Connection,
    daemon: Daemon,
}

fn serve(paths: &Paths) -> Server<'_> {
    serve_with(paths, &[])
}

fn serve_with<'a>(paths: &'a Paths, args: &[&str]) -> Server<'a> {
    let daemon = common::scripted(urd(), paths, args);
    Server {
        paths,
        db: Connection::open(paths.database()).unwrap(),
        daemon,
    }
}

impl Server<'_> {
    fn start(&self, checkout: &str) -> i64 {
        let dir = self.paths.state().join(checkout);
        fs::create_dir_all(&dir).unwrap();
        let reply = request(
            self.paths,
            RequestBody::StartSession {
                directory: dir.display().to_string(),
            },
        );
        let ResponseBody::SessionStarted { session } = reply else {
            panic!("start failed: {reply:?}")
        };
        assert_eq!(
            PathBuf::from(self.field(session, "directory")),
            dir.canonicalize().unwrap()
        );
        session
    }

    fn field(&self, session: i64, column: &str) -> String {
        let sql = format!("SELECT {column} FROM sessions WHERE id=?");
        self.db.query_row(&sql, [session], |r| r.get(0)).unwrap()
    }

    fn state(&self, session: i64) -> Value {
        serde_json::from_str(&self.field(session, "state")).unwrap()
    }

    fn ready(&self, session: i64) {
        until("waiting for Ready", || {
            let state = self.state(session);
            assert!(state["Ended"].is_null(), "{state}");
            (state == "Ready").then_some(())
        });
    }

    fn ended(&self, session: i64) -> Value {
        until("waiting for Ended", || {
            self.state(session).get("Ended").cloned()
        })
    }

    fn holder(&self, session: i64) -> PathBuf {
        self.paths.holders().join(self.field(session, "holder"))
    }

    fn open_holder(&self, session: i64) -> Holder {
        let id = self.field(session, "holder").parse().unwrap();
        Holder::open(&self.paths.holders(), &id).unwrap()
    }

    fn items(&self, session: i64) -> Vec<Value> {
        self.db
            .prepare("SELECT body FROM items WHERE session=? ORDER BY position")
            .unwrap()
            .query_map([session], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|row| serde_json::from_str(&row.unwrap()).unwrap())
            .collect()
    }

    fn send(&self, session: i64, text: &str) {
        self.ready(session);
        let send = RequestBody::Send {
            session,
            text: text.into(),
        };
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
    }

    fn end(&self, session: i64) {
        assert_eq!(
            request(self.paths, RequestBody::EndSession { session }),
            ResponseBody::Accepted
        );
        assert_eq!(self.ended(session), "User");
    }
}

#[test]
fn summary_and_conversation_watch_cross_the_snapshot_boundary() {
    use ur_protocol::{Item, Outcome, SessionState};
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve(&paths);
    let mut list = Client::new(&paths);
    list.send(9, RequestBody::WatchSessions);
    assert_eq!(list.reply(9), ResponseBody::SnapshotEnd);
    let id = server.start("delayed");
    let mut summary = || {
        let ResponseBody::Session { session } = list.reply(9) else {
            panic!("expected summary")
        };
        assert_eq!(session.id, id);
        session
    };
    assert_eq!(summary().state, SessionState::Starting);
    fs::write(paths.state().join("delayed/start"), []).unwrap();
    let ready = summary();
    assert_eq!(ready.state, SessionState::Ready);
    assert_eq!(
        ready.model,
        Some(("loopback".into(), "fixture".into(), "off".into()))
    );
    let mut view = Client::new(&paths);
    view.send(10, RequestBody::OpenConversation { session: id });
    assert_eq!(view.reply(10), ResponseBody::SnapshotEnd);
    server.send(id, "stream");
    let working = summary();
    assert_eq!(working.title, "stream");
    assert_eq!(
        working.state,
        SessionState::Working {
            work: 1,
            interruptible: true
        }
    );
    let user = ResponseBody::Item {
        position: 0,
        item: Item::User("stream".into()),
    };
    let text = |s: &str, complete| ResponseBody::Item {
        position: 1,
        item: Item::Text {
            text: s.into(),
            thinking: false,
            complete,
        },
    };
    assert_eq!(view.reply(10), user);
    assert_eq!(view.reply(10), text("prefix ", false));
    let mut switched = Client::new(&paths);
    switched.send(11, RequestBody::OpenConversation { session: id });
    assert_eq!(switched.reply(11), user);
    fs::write(paths.state().join("delayed/finish"), []).unwrap();
    assert_eq!(switched.reply(11), text("prefix ", false));
    assert_eq!(switched.reply(11), ResponseBody::SnapshotEnd);
    let outcome = ResponseBody::Item {
        position: 2,
        item: Item::Outcome(Outcome::Completed),
    };
    for (mut reader, request) in [(view, 10), (switched, 11)] {
        let mut tail = String::new();
        loop {
            let ResponseBody::Append {
                position: 1,
                text,
                complete,
            } = reader.reply(request)
            else {
                panic!("expected a text suffix")
            };
            tail.push_str(&text);
            if complete {
                break;
            }
        }
        assert_eq!(tail, "middle end");
        assert_eq!(reader.reply(request), outcome);
    }
    assert_eq!(summary().state, SessionState::Ready);
    server.end(id);
    assert_eq!(summary().state, SessionState::Ending);
    let ended = summary();
    assert_eq!(ended.state, SessionState::Ended(ur_protocol::End::User));
    drop(server);
    let _reopened = serve(&paths);
    let mut history = Client::new(&paths);
    history.send(5, RequestBody::WatchSessions);
    assert_eq!(history.reply(5), ResponseBody::Session { session: ended });
    assert_eq!(history.reply(5), ResponseBody::SnapshotEnd);
    history.send(6, RequestBody::OpenConversation { session: id });
    for expected in [
        user,
        text("prefix middle end", true),
        outcome,
        ResponseBody::SnapshotEnd,
    ] {
        assert_eq!(history.reply(6), expected);
    }
}

#[test]
fn stalled_conversation_does_not_block_output_commands_or_preparation() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve(&paths);
    let id = server.start("big");
    let dir = paths.state().join("big");
    let huge = "\u{1}\n\\\"🌲".repeat(160_000);
    let message = json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":huge}});
    fs::write(dir.join("events"), format!("{message}\n")).unwrap();
    let done = json!({"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[]}});
    fs::write(dir.join("answer"), format!("{message}\n{done}\n")).unwrap();
    let mut stalled = Client::new(&paths);
    stalled.send(1, RequestBody::OpenConversation { session: id });
    assert_eq!(stalled.reply(1), ResponseBody::SnapshotEnd);
    server.send(id, "inspect");
    assert!(matches!(
        stalled.reply(1),
        ResponseBody::Item { position: 0, .. }
    ));
    assert!(matches!(
        stalled.reply(1),
        ResponseBody::ItemPart {
            position: 1,
            last: false,
            ..
        }
    ));
    let mut fast = Client::new(&paths);
    fast.send(2, RequestBody::OpenConversation { session: id });
    assert!(matches!(
        fast.reply(2),
        ResponseBody::Item { position: 0, .. }
    ));
    let mut json = String::new();
    loop {
        let ResponseBody::ItemPart {
            position: 1,
            json: part,
            last,
        } = fast.reply(2)
        else {
            panic!("missing fragment")
        };
        json.push_str(&part);
        if last {
            break;
        }
    }
    assert_eq!(
        serde_json::from_str::<Value>(&json).unwrap()["Text"]["text"],
        huge
    );
    assert_eq!(fast.reply(2), ResponseBody::SnapshotEnd);
    let other = server.start("other");
    server.send(other, "text");
    server.ready(other);
    fs::write(dir.join("finish"), []).unwrap();
    let mut suffix = String::new();
    loop {
        let ResponseBody::Append {
            position: 1,
            text,
            complete,
        } = fast.reply(2)
        else {
            panic!("expected a fragmented suffix")
        };
        suffix.push_str(&text);
        if complete {
            break;
        }
    }
    assert_eq!(suffix, huge);
    server.ready(id);
    drop(prepared(&paths));
    wait_for_commands(&paths);
    server.end(id);
    server.end(other);
}

fn work(prompt: &str, outcome: &str) -> [Value; 3] {
    [
        json!({"User":prompt}),
        json!({"Text":{"text":prompt,"thinking":false,"complete":outcome == "Completed"}}),
        json!({"Outcome":outcome}),
    ]
}

#[test]
fn independent_sessions_and_end_during_work_survive_reopen() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve(&paths);
    let a = server.start("one checkout");
    let b = server.start("one checkout");
    let c = server.start("other");
    server.send(a, "wait a");
    server.send(b, "wait b");
    let shared = paths.state().join("one checkout/received");
    until("both agents working in the shared checkout", || {
        let log = fs::read_to_string(&shared).ok()?;
        (log.contains("wait a\n") && log.contains("wait b\n")).then_some(())
    });
    server.send(c, "third");
    server.ready(c);
    assert_eq!(server.state(a), json!({"Working":1}));
    assert_eq!(server.state(b), json!({"Working":1}));
    for session in [a, b, c] {
        server.end(session);
    }
    assert!(
        fs::read_to_string(paths.state().join("other/received"))
            .unwrap()
            .ends_with(" third\n")
    );
    drop(server);
    let reopened = serve(&paths);
    for (session, prompt) in [(a, "wait a"), (b, "wait b")] {
        assert_eq!(reopened.state(session), json!({"Ended":"User"}));
        assert_eq!(reopened.items(session), work(prompt, "Interrupted"));
    }
    assert_eq!(
        reopened.field(c, "model"),
        r#"["loopback","fixture","off"]"#
    );
    assert_eq!(reopened.items(c), work("third", "Completed"));
}

#[test]
fn competing_sends_interrupt_and_follow_up_reach_one_child() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve(&paths);
    let session = server.start("race");
    server.ready(session);
    let pid = fs::read_to_string(server.holder(session).join("child")).unwrap();
    let barrier = Barrier::new(2);
    let send = |mut client: Client, prompt: &str| {
        barrier.wait();
        client.send(
            1,
            RequestBody::Send {
                session,
                text: prompt.into(),
            },
        );
        client.reply(1)
    };
    let winner = thread::scope(|scope| {
        let a = Client::new(&paths);
        let b = Client::new(&paths);
        let a = scope.spawn(|| send(a, "wait a"));
        let b = send(b, "wait b");
        match (a.join().unwrap(), b) {
            (ResponseBody::Accepted, ResponseBody::Error { .. }) => "wait a",
            (ResponseBody::Error { .. }, ResponseBody::Accepted) => "wait b",
            replies => panic!("expected one accepted Send: {replies:?}"),
        }
    });
    assert_eq!(
        request(&paths, RequestBody::Interrupt { session, work: 1 }),
        ResponseBody::Accepted
    );
    server.send(session, "follow up");
    server.ready(session);
    server.end(session);
    let pid = pid.trim();
    assert_eq!(
        fs::read_to_string(paths.state().join("race/received")).unwrap(),
        format!("{pid} {winner}\n{pid} follow up\n")
    );
    let items = server.items(session);
    assert_eq!(items[..3], work(winner, "Interrupted"));
    assert_eq!(items[3..], work("follow up", "Completed"));
}

#[test]
fn failed_and_blocked_agents_leave_another_session_usable() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve(&paths);
    let healthy = server.start("healthy");
    let blocked = server.start("blocked");
    let large = "x".repeat(900_000);
    server.send(blocked, &large);
    until("blocked agent receiving the start of a prompt", || {
        (fs::read(paths.state().join("blocked/received")).ok()? == b"{").then_some(())
    });
    let broken = server.start("broken");
    let holder = server.holder(broken);
    assert!(holder.exists());
    server.send(broken, &large);
    let failure = server.ended(broken);
    assert!(
        failure["Failed"].as_str().unwrap().contains("input"),
        "{failure}"
    );
    until("removing the stopped holder", || {
        (!holder.exists()).then_some(())
    });
    let items = server.items(broken);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["User"], large);
    assert_eq!(items[1]["Outcome"], failure);

    let startup = server.ended(server.start("startup"));
    assert!(
        startup["Failed"]
            .as_str()
            .unwrap()
            .contains("fixture startup failed"),
        "{startup}"
    );
    let bad = server.start("malformed");
    server.send(bad, "bad");
    assert!(server.ended(bad)["Failed"].as_str().unwrap().contains("Pi"));
    let quit = server.start("unexpected");
    server.send(quit, "quit");
    assert_eq!(server.ended(quit), json!({"Exited":{"code":7}}));

    let broken_exe = paths.state().join("broken-exe");
    fs::write(&broken_exe, "#!/no/such/interpreter\n").unwrap();
    fs::set_permissions(&broken_exe, fs::Permissions::from_mode(0o700)).unwrap();
    fs::rename(broken_exe, paths.state().join("pi")).unwrap();
    let start = RequestBody::StartSession {
        directory: paths.state().display().to_string(),
    };
    assert!(matches!(request(&paths, start), ResponseBody::Error { .. }));
    server.send(healthy, "still here");
    server.ready(healthy);
    assert_eq!(server.items(healthy), work("still here", "Completed"));
    assert_eq!(server.state(blocked), json!({"Working":1}));
    server.end(blocked);
    server.end(healthy);
}

const PREPARE: RequestBody = RequestBody::Prepare { format: HANDOFF };

// Every handoff test prepares through an installer speaking another protocol.
fn installer(paths: &Paths) -> Client {
    Client::hello(paths, "ur-install", PROTOCOL + 1)
}

fn prepared(paths: &Paths) -> Client {
    let mut installer = installer(paths);
    until("preparing handoff", || {
        installer.send(1, PREPARE);
        match installer.reply(1) {
            ResponseBody::Accepted => Some(()),
            ResponseBody::Error { message }
                if message == "command pending; try again"
                    || message.ends_with("not ready for handoff; try again") =>
            {
                None
            }
            reply => panic!("unexpected Prepare reply: {reply:?}"),
        }
    });
    installer
}

fn wait_for_commands(paths: &Paths) {
    let mut client = Client::new(paths);
    until("resuming commands", || {
        client.send(1, RequestBody::ListClients);
        match client.reply(1) {
            ResponseBody::Clients { .. } => Some(()),
            ResponseBody::Error { message } if message == "installation in progress; try again" => {
                None
            }
            reply => panic!("unexpected ListClients reply: {reply:?}"),
        }
    });
}

fn spool(holder: &Holder, paths: &Paths) -> Option<(u64, Vec<u8>)> {
    let first = holder.first_retained().ok()?;
    let dir = paths.holders().join(holder.id().as_str());
    let mut bytes = Vec::new();
    while let Ok(segment) = fs::read(dir.join(format!("out-{}", first + bytes.len() as u64))) {
        if segment.is_empty() {
            break;
        }
        bytes.extend(segment);
    }
    Some((first, bytes))
}

fn split_record(holder: &Holder, paths: &Paths) -> u64 {
    until(
        "retiring through the prefix and retaining the split record",
        || {
            let (first, bytes) = spool(holder, paths)?;
            let lf = bytes.iter().rposition(|&b| b == b'\n')?;
            (lf < 256
                && bytes[..lf].ends_with(b"prefix \"}}")
                && bytes[lf + 1..].starts_with(b"{")
                && bytes.ends_with(b"mid")
                && bytes.len() - lf > 256)
                .then_some(first + lf as u64 + 1)
        },
    )
}

fn finished_offline(holder: &Holder, paths: &Paths) {
    until("holder collecting the end of the answer", || {
        let (_, bytes) = spool(holder, paths)?;
        bytes
            .ends_with(b"{\"type\":\"agent_settled\",\"aborted\":false}\n")
            .then_some(())
    });
}

fn stream_items(prompt: &str) -> [Value; 3] {
    let mut items = work("prefix middle end", "Completed");
    items[0] = json!({"User":prompt});
    items
}

#[test]
fn refused_and_abandoned_preparations_leave_the_old_session_usable() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve_with(&paths, &["--segment-size", "256"]);
    let session = server.start("delayed");
    let dir = paths.state().join("delayed");
    let holder = server.open_holder(session);
    let refused = |body| {
        let ResponseBody::Error { message } = request(&paths, body) else {
            panic!("expected refusal")
        };
        assert!(message.contains("try again"), "{message}");
    };
    assert_eq!(server.state(session), "Starting");
    refused(PREPARE);
    fs::write(dir.join("start"), []).unwrap();
    server.send(session, "pending");
    until("Pi withholding the prompt reply", || {
        dir.join("pending").exists().then_some(())
    });
    refused(PREPARE);
    fs::write(dir.join("reply"), []).unwrap();
    split_record(&holder, &paths);
    let mut incompatible = installer(&paths);
    incompatible.send(
        1,
        RequestBody::Prepare {
            format: HANDOFF + 1,
        },
    );
    let ResponseBody::Error { message } = incompatible.reply(1) else {
        panic!("incompatible format accepted")
    };
    assert!(
        message.contains(&format!("end sessions [{session}]")),
        "{message}"
    );
    let installer = prepared(&paths);
    refused(RequestBody::StartSession {
        directory: dir.display().to_string(),
    });
    refused(RequestBody::EndSession { session });
    refused(PREPARE);
    fs::write(dir.join("finish"), []).unwrap();
    finished_offline(&holder, &paths);
    assert_eq!(server.state(session), json!({"Working":1}));
    drop(installer);
    wait_for_commands(&paths);
    server.ready(session);
    assert_eq!(server.items(session), stream_items("pending"));
    assert!(
        !server
            .db
            .prepare("SELECT 1 FROM handoff")
            .unwrap()
            .exists([])
            .unwrap()
    );
    server.send(session, "resumed");
    server.ready(session);
    assert_eq!(server.items(session)[3..], work("resumed", "Completed"));
    server.end(session);
}

#[test]
fn replacement_continues_stream_and_tool_and_drains_an_offline_exit() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let mut server = serve_with(&paths, &["--segment-size", "256"]);
    let start = |dir, prompt| {
        let id = server.start(dir);
        server.send(id, prompt);
        (id, server.open_holder(id))
    };
    let (stream, a) = start("answer", "stream");
    let (tool, b) = start("read", "tool");
    let (offline, c) = start("offline", "stream");
    let offset = split_record(&a, &paths);
    split_record(&c, &paths);
    until("one completed and one running tool", || {
        let items = server.items(tool);
        (items.len() == 3
            && items[1]["Tool"]["status"] == "Succeeded"
            && items[2]["Tool"]["status"] == "Running")
            .then_some(())
    });
    let installer = prepared(&paths);
    let saved: i64 = server
        .db
        .query_row(
            "SELECT offset FROM handoff WHERE session=?",
            [stream],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(u64::try_from(saved).unwrap(), offset);
    assert_eq!(server.items(stream)[1]["Text"]["text"], "prefix ");
    server.daemon.signal(rustix::process::Signal::TERM);
    assert!(server.daemon.wait().success());
    drop(server);
    drop(installer);
    for dir in ["answer", "read", "offline"] {
        fs::write(paths.state().join(dir).join("finish"), []).unwrap();
    }
    finished_offline(&a, &paths);
    finished_offline(&b, &paths);
    until("child exiting during replacement", || {
        matches!(c.status().unwrap(), Status::Exited(_)).then_some(())
    });
    let next = serve(&paths);
    assert_eq!(next.ended(offline), json!({"Exited":{"code":7}}));
    assert_eq!(next.items(offline), stream_items("stream"));
    next.ready(stream);
    next.ready(tool);
    assert_eq!(next.items(stream), stream_items("stream"));
    assert_eq!(
        next.items(tool),
        [
            json!({"User":"tool"}),
            json!({"Tool":{"name":"read","arguments":{"path":"first.txt"},"status":"Succeeded","result":[{"type":"text","text":"part"}]}}),
            json!({"Tool":{"name":"read","arguments":{"path":"second.txt"},"status":"Succeeded","result":[{"type":"text","text":"two"}]}}),
            json!({"Text":{"text":"part two","thinking":false,"complete":true}}),
            json!({"Outcome":"Completed"}),
        ]
    );
    for (id, old, dir, prompt) in [(stream, a, "answer", "stream"), (tool, b, "read", "tool")] {
        let current = next.open_holder(id);
        assert_eq!(
            (current.id(), current.pid(), current.child()),
            (old.id(), old.pid(), old.child())
        );
        next.send(id, "follow up");
        next.ready(id);
        let pid = old.child();
        assert_eq!(
            fs::read_to_string(paths.state().join(dir).join("received")).unwrap(),
            format!("{pid} {prompt}\n{pid} follow up\n")
        );
        assert!(next.items(id).ends_with(&work("follow up", "Completed")));
    }
    next.send(tool, "wait here");
    assert_eq!(next.state(tool), json!({"Working":3}));
    next.end(tool);
    drop(next);
    let crash = serve(&paths);
    assert_eq!(crash.ended(stream), "Interrupted");
    until("stopping the agent after an unprepared restart", || {
        (!crash.holder(stream).exists()).then_some(())
    });
}

#[test]
fn daemon_crash_keeps_committed_history_without_replaying_prompts() {
    let (_dir, paths) = roots();
    let _guard = KillHolders(paths.holders());
    let server = serve(&paths);
    let session = server.start("crash");
    let holder = server.holder(session);
    let received = paths.state().join("crash/received");
    server.send(session, "done");
    server.send(session, "wait here");
    let before = until("child receiving both prompts", || {
        let log = fs::read_to_string(&received).ok()?;
        log.ends_with(" wait here\n").then_some(log)
    });
    assert_eq!(before.lines().count(), 2);
    until("saving one result while the other tool runs", || {
        let items = server.items(session);
        (items.len() == 6
            && items[4]["Tool"]["status"] == "Succeeded"
            && items[5]["Tool"]["status"] == "Running")
            .then_some(())
    });
    drop(server);
    let reopened = serve(&paths);
    assert_eq!(reopened.ended(session), "Interrupted");
    until("stopping the abandoned agent", || {
        (!holder.exists()).then_some(())
    });
    assert_eq!(fs::read_to_string(received).unwrap(), before);
    let items = reopened.items(session);
    assert_eq!(items[..3], work("done", "Completed"));
    assert_eq!(items[3], json!({"User":"wait here"}));
    assert_eq!(items[4]["Tool"]["result"][0]["text"], "part");
    assert_eq!(items[5]["Tool"]["status"], "Unknown");
    assert_eq!(items[6], json!({"Outcome":"Interrupted"}));
}
