//! Exercise session commands through a real daemon and scripted Pi.

mod common;
#[path = "common/loopback.rs"]
mod loopback;

use std::fs;
use std::io::{ErrorKind, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Barrier;
use std::thread;

use rusqlite::Connection;
use rustix::process::{Signal, test_kill_process};
use serde_json::{Value, json};
use ur_protocol::{Item, Outcome, Paths, RequestBody, ResponseBody, SessionState, Settings, Stop};

use common::{Client, Daemon, HANG, pid, request, roots, until, urd};
use loopback::{chunk, has};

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
                harness: "pi".into(),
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
            assert!(state["Stopped"].is_null(), "{state}");
            (state == "Ready").then_some(())
        });
    }

    fn stopped(&self, session: i64) -> Value {
        until("waiting for Stopped", || {
            self.state(session).get("Stopped").cloned()
        })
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
        let send = RequestBody::Send {
            session,
            text: text.into(),
        };
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
        until("submitting the prompt", || {
            let items = self.items(session);
            let last = items.iter().rev().find_map(|item| item.get("User"));
            (last == Some(&json!(text))).then_some(())
        });
    }

    fn stop(&self, session: i64) {
        assert_eq!(
            request(self.paths, RequestBody::StopSession { session }),
            ResponseBody::Accepted
        );
        assert_eq!(self.stopped(session), "User");
    }
}

const CONTINUE: &str = "Ur restarted during your work. Continue where you left off.";

/// The PID of the scripted Pi that received `prompt` in `checkout`.
fn agent(paths: &Paths, checkout: &str, prompt: &str) -> u32 {
    let received = fs::read_to_string(paths.state().join(checkout).join("received")).unwrap();
    let mut lines = received.lines();
    lines
        .find_map(|line| line.strip_suffix(prompt)?.strip_suffix(' ')?.parse().ok())
        .unwrap()
}

fn exited(agent: u32) {
    until(&format!("agent {agent} exiting"), || {
        test_kill_process(pid(agent)).is_err().then_some(())
    });
}

#[test]
fn summary_and_conversation_watch_cross_the_snapshot_boundary() {
    let (_dir, paths) = roots();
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
    assert_eq!(summary().state, SessionState::Stopped(Stop::Parked));
    let mut view = Client::new(&paths);
    view.send(10, RequestBody::OpenConversation { session: id });
    assert_eq!(view.reply(10), ResponseBody::SnapshotEnd);
    let text = "stream".into();
    let send = RequestBody::Send { session: id, text };
    assert_eq!(request(&paths, send), ResponseBody::Accepted);
    assert_eq!(summary().state, SessionState::Starting);
    fs::write(paths.state().join("delayed/start"), []).unwrap();
    let ready = summary();
    assert_eq!(ready.state, SessionState::Ready);
    assert_eq!(ready.settings, Some(settings("loopback/fixture", "off")));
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
    server.stop(id);
    assert_eq!(summary().state, SessionState::Stopping);
    let stopped = summary();
    drop(server);
    let _reopened = serve(&paths);
    let mut history = Client::new(&paths);
    history.send(5, RequestBody::WatchSessions);
    assert_eq!(history.reply(5), ResponseBody::Session { session: stopped });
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
fn stalled_conversation_does_not_block_output_or_commands() {
    let (_dir, paths) = roots();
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
        ResponseBody::Item { position: 1, .. }
    ));
    let mut fast = Client::new(&paths);
    fast.send(2, RequestBody::OpenConversation { session: id });
    assert!(matches!(
        fast.reply(2),
        ResponseBody::Item { position: 0, .. }
    ));
    let ResponseBody::Item {
        position: 1,
        item: Item::Text { text, .. },
    } = fast.reply(2)
    else {
        panic!("missing answer")
    };
    assert_eq!(text, huge);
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
            panic!("expected the suffix")
        };
        suffix.push_str(&text);
        if complete {
            break;
        }
    }
    assert_eq!(suffix, huge);
    server.ready(id);
    server.stop(id);
    server.stop(other);
}

fn work(prompt: &str, outcome: &str) -> [Value; 3] {
    [
        json!({"User":prompt}),
        json!({"Text":{"text":prompt,"thinking":false,"complete":outcome == "Completed"}}),
        json!({"Outcome":outcome}),
    ]
}

#[test]
fn independent_sessions_and_stop_during_work_survive_reopen() {
    let (_dir, paths) = roots();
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
        server.stop(session);
    }
    assert!(
        fs::read_to_string(paths.state().join("other/received"))
            .unwrap()
            .ends_with(" third\n")
    );
    drop(server);
    let reopened = serve(&paths);
    for (session, prompt) in [(a, "wait a"), (b, "wait b")] {
        assert_eq!(reopened.state(session), json!({"Stopped":"User"}));
        assert_eq!(reopened.items(session), work(prompt, "Interrupted"));
    }
    assert_eq!(
        reopened.field(c, "settings"),
        r#"{"model":"loopback/fixture","effort":"off"}"#
    );
    assert_eq!(reopened.items(c), work("third", "Completed"));
}

fn watch(paths: &Paths) -> Client {
    let mut list = Client::new(paths);
    list.send(9, RequestBody::WatchSessions);
    while list.reply(9) != ResponseBody::SnapshotEnd {}
    list
}

fn next_stop(list: &mut Client, session: i64) -> (Stop, bool) {
    loop {
        if let ResponseBody::Session { session: info } = list.reply(9)
            && info.id == session
            && let SessionState::Stopped(stop) = info.state
        {
            return (stop, info.archived);
        }
    }
}

#[test]
fn stopped_sessions_resume_after_stop_archive_restart_and_park() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let session = server.start("resume");
    assert_eq!(server.state(session), json!({"Stopped":"Parked"}));
    let mut list = watch(&paths);
    server.send(session, "one");
    server.ready(session);
    let archive = |archived| request(&paths, RequestBody::ArchiveSession { session, archived });
    assert_eq!(archive(true), ResponseBody::Accepted);
    assert_eq!(next_stop(&mut list, session), (Stop::User, true));
    let archived: i64 = server
        .db
        .query_row("SELECT archived FROM sessions WHERE id=?", [session], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(archived, 1);
    exited(agent(&paths, "resume", "one"));
    let send = RequestBody::Send {
        session,
        text: "refused".into(),
    };
    let ResponseBody::Error { message } = request(&paths, send) else {
        panic!("archived session accepted Send")
    };
    assert!(message.contains("archived"), "{message}");
    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    let mut history = Vec::new();
    while let ResponseBody::Item { item, .. } = view.reply(1) {
        history.push(serde_json::to_value(item).unwrap());
    }
    assert_eq!(history, work("one", "Completed"));
    assert_eq!(archive(false), ResponseBody::Accepted);
    server.send(session, "wait two");
    assert_eq!(server.state(session), json!({"Working":2}));
    drop(server);

    let server = serve_with(&paths, &["--park-after", "100"]);
    exited(agent(&paths, "resume", "wait two"));
    until("continuing and parking the interrupted work", || {
        (server.state(session) == json!({"Stopped":"Parked"})).then_some(())
    });
    let mut list = watch(&paths);
    server.send(session, "three");
    assert_eq!(next_stop(&mut list, session), (Stop::Parked, false));
    exited(agent(&paths, "resume", "three"));
    server.send(session, "four");
    assert_eq!(next_stop(&mut list, session), (Stop::Parked, false));
    let received = fs::read_to_string(paths.state().join("resume/received")).unwrap();
    let pids: Vec<_> = received
        .lines()
        .map(|l| l.split_once(' ').unwrap())
        .collect();
    assert_eq!(
        pids.iter().map(|(_, prompt)| *prompt).collect::<Vec<_>>(),
        ["one", "wait two", CONTINUE, "three", "four"]
    );
    let distinct: std::collections::HashSet<_> = pids.iter().map(|(pid, _)| pid).collect();
    assert_eq!(distinct.len(), 5, "{received}");
    assert_eq!(
        server.items(session),
        [
            &work("one", "Completed")[..],
            &[json!({"User":"wait two"}), json!({"Outcome":"Interrupted"})],
            &work(CONTINUE, "Completed"),
            &work("three", "Completed"),
            &work("four", "Completed"),
        ]
        .concat()
    );
}

#[test]
fn competing_sends_steer_interrupt_and_follow_up_reach_one_child() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    // The agent stays starting, so a losing Send cannot become a steer.
    let session = server.start("delayed");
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
    fs::write(paths.state().join("delayed/start"), []).unwrap();
    until("submitting the winning prompt", || {
        (server.state(session) == json!({"Working":1})).then_some(())
    });
    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    while view.reply(1) != ResponseBody::SnapshotEnd {}
    server.send(session, "steer");
    let mut queues = Vec::new();
    while queues.last() != Some(&Vec::new()) {
        if let ResponseBody::Queued { texts } = view.reply(1) {
            queues.push(texts);
        }
    }
    assert_eq!(queues, [vec!["steer".to_owned()], vec![]]);
    assert_eq!(
        request(&paths, RequestBody::Interrupt { session, work: 1 }),
        ResponseBody::Accepted
    );
    server.ready(session);
    server.send(session, "follow up");
    server.ready(session);
    server.stop(session);
    let pid = agent(&paths, "delayed", winner);
    assert_eq!(
        fs::read_to_string(paths.state().join("delayed/received")).unwrap(),
        format!("{pid} {winner}\n{pid} follow up\n")
    );
    let items = server.items(session);
    let [user, text, outcome] = work(winner, "Interrupted");
    assert_eq!(items[..4], [user, text, json!({"User":"steer"}), outcome]);
    assert_eq!(items[4..], work("follow up", "Completed"));
}

#[test]
fn failed_and_blocked_agents_leave_another_session_usable() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let healthy = server.start("healthy");
    let blocked = server.start("blocked");
    let large = "x".repeat(900_000);
    server.send(blocked, &large);
    until("blocked agent receiving the start of a prompt", || {
        (fs::read(paths.state().join("blocked/received")).ok()? == b"{").then_some(())
    });
    let broken = server.start("broken");
    server.send(broken, &large);
    let failure = server.stopped(broken);
    assert!(
        failure["Failed"].as_str().unwrap().contains("input"),
        "{failure}"
    );
    let items = server.items(broken);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["User"], large);
    assert_eq!(items[1]["Outcome"], failure);

    let first = |session| RequestBody::Send {
        session,
        text: "first".into(),
    };
    let session = server.start("startup");
    let mut list = watch(&paths);
    assert_eq!(request(&paths, first(session)), ResponseBody::Accepted);
    let (startup, _) = next_stop(&mut list, session);
    assert!(
        matches!(&startup, Stop::Failed(m) if m.contains("fixture startup failed")),
        "{startup:?}"
    );
    let bad = server.start("malformed");
    server.send(bad, "bad");
    assert!(
        server.stopped(bad)["Failed"]
            .as_str()
            .unwrap()
            .contains("Pi")
    );
    let quit = server.start("unexpected");
    server.send(quit, "quit");
    assert_eq!(server.stopped(quit), json!({"Exited":{"code":7}}));
    server.send(healthy, "still here");
    server.ready(healthy);
    assert_eq!(server.items(healthy), work("still here", "Completed"));

    let broken_exe = paths.state().join("broken-exe");
    fs::write(&broken_exe, "#!/no/such/interpreter\n").unwrap();
    fs::set_permissions(&broken_exe, fs::Permissions::from_mode(0o700)).unwrap();
    fs::rename(broken_exe, paths.state().join("pi")).unwrap();
    let interpreter = first(server.start("interpreter"));
    assert!(matches!(
        request(&paths, interpreter),
        ResponseBody::Error { .. }
    ));
    assert_eq!(server.state(blocked), json!({"Working":1}));
    server.stop(blocked);
    server.stop(healthy);
}

#[test]
fn restart_continues_interrupted_work_without_replaying_prompts() {
    let (_dir, paths) = roots();
    let mut server = serve(&paths);
    let session = server.start("crash");
    let received = paths.state().join("crash/received");
    server.send(session, "done");
    server.ready(session);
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
    // The agent stays after SIGTERM until released.
    server.daemon.signal(Signal::TERM);
    let checkout = paths.state().join("crash");
    until("agent receiving SIGTERM", || {
        checkout.join("terminated").exists().then_some(())
    });
    let waited = server.daemon.0.try_wait().unwrap().is_none();
    fs::write(checkout.join("release"), []).unwrap();
    assert!(waited, "urd left its agent");
    drop(server);
    let reopened = serve(&paths);
    exited(agent(&paths, "crash", "wait here"));
    until("continuing the interrupted work", || {
        (reopened.state(session) == "Ready").then_some(())
    });
    let after = fs::read_to_string(received).unwrap();
    let pid = agent(&paths, "crash", CONTINUE);
    assert_eq!(after, format!("{before}{pid} {CONTINUE}\n"));
    let items = reopened.items(session);
    assert_eq!(items[..3], work("done", "Completed"));
    assert_eq!(items[3], json!({"User":"wait here"}));
    assert_eq!(items[4]["Tool"]["result"][0]["text"], "part");
    assert_eq!(items[5]["Tool"]["status"], "Unknown");
    assert_eq!(items[6], json!({"Outcome":"Interrupted"}));
    assert_eq!(items[7..], work(CONTINUE, "Completed"));
}

fn pi_daemon(root: &Path, paths: &Paths, args: &[&str]) -> Daemon {
    let mut daemon = Daemon(
        Command::new(urd())
            .args(args)
            .env_clear()
            .envs(loopback::environment(root))
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .spawn()
            .unwrap(),
    );
    daemon.connect(paths);
    daemon
}

struct Agent<'a> {
    paths: &'a Paths,
    listener: TcpListener,
    harness: &'static str,
    id: i64,
}

impl<'a> Agent<'a> {
    fn start(paths: &'a Paths, listener: TcpListener, root: &Path, harness: &'static str) -> Self {
        let directory = root.join("project").display().to_string();
        let start = RequestBody::StartSession {
            directory,
            harness: harness.into(),
        };
        let ResponseBody::SessionStarted { session } = request(paths, start) else {
            panic!("start failed")
        };
        Self {
            paths,
            listener,
            harness,
            id: session,
        }
    }

    fn accept(&self) -> (TcpStream, Value) {
        let mut stream = until("waiting for a provider request", || {
            match self.listener.accept() {
                Ok((stream, _)) => Some(stream),
                Err(e) if e.kind() == ErrorKind::WouldBlock => None,
                Err(e) => panic!("{e}"),
            }
        });
        let body = loopback::request(&mut stream);
        (stream, body)
    }

    fn send(&self, text: &str) -> (TcpStream, Value) {
        let send = RequestBody::Send {
            session: self.id,
            text: text.into(),
        };
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
        self.accept()
    }

    fn stream(&self, stream: &mut TcpStream, answer: &str) {
        match self.harness {
            "pi" => chunk(stream, &json!({"content":answer}), Some("stop")),
            _ => anthropic(stream, &json!({"type":"text", "text":answer})),
        }
    }

    fn answer(&self, stream: &mut TcpStream, answer: &str) {
        self.stream(stream, answer);
        let db = Connection::open(self.paths.database()).unwrap();
        until("waiting for the answer to settle", || {
            let sql = "SELECT state FROM sessions WHERE id=?";
            let state: String = db.query_row(sql, [self.id], |r| r.get(0)).unwrap();
            (!state.contains("Working")).then_some(())
        });
    }

    fn ask(&self, text: &str, answer: &str) -> Value {
        let (mut stream, body) = self.send(text);
        self.answer(&mut stream, answer);
        body
    }

    /// Steers work whose answer is held. Whether the agent reads the steer before or
    /// after that answer ends its turn, it answers the steer in the same work.
    fn steer(&self, text: &str, steer: &str) {
        let (mut stream, _) = self.send(text);
        let send = RequestBody::Send {
            session: self.id,
            text: steer.into(),
        };
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
        self.stream(&mut stream, "One.");
        let (mut stream, body) = self.accept();
        assert!(body["messages"].to_string().contains(steer), "{body}");
        self.answer(&mut stream, "Two.");
        let db = Connection::open(self.paths.database()).unwrap();
        let mut items: Vec<Value> = db
            .prepare("SELECT body FROM items WHERE session=? ORDER BY position DESC LIMIT 5")
            .unwrap()
            .query_map([self.id], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|row| serde_json::from_str(&row.unwrap()).unwrap())
            .collect();
        items.reverse();
        let answer = |text| json!({"Text":{"text":text, "thinking":false, "complete":true}});
        assert_eq!(
            items,
            [
                json!({"User":text}),
                answer("One."),
                json!({"User":steer}),
                answer("Two."),
                json!({"Outcome":"Completed"})
            ]
        );
    }
}

#[test]
#[ignore = "requires Pi and Node"]
fn pi_resumes_its_context() {
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    // Ur's Pi configuration points at the loopback provider. The daemon's own
    // `PI_CODING_AGENT_DIR` names a directory that does not exist.
    loopback::configure(root, &paths.data().join("pi"), &listener);
    let daemon = pi_daemon(root, &paths, &[]);
    let pi = Agent::start(&paths, listener, root, "pi");
    let session = pi.id;
    let (path, contents) = loopback::FILES[0];
    let (mut stream, _) = pi.send(&format!("Read {path}."));
    let call = json!({"index":0, "id":"call_0", "type":"function",
        "function":{"name":"read", "arguments":json!({"path":path}).to_string()}});
    chunk(&mut stream, &json!({"tool_calls":[call]}), None);
    chunk(&mut stream, &json!({}), Some("tool_calls"));
    let (mut stream, body) = pi.accept();
    assert_eq!(body["model"], "fixture");
    assert!(has(&body, "tool", contents), "{body}");
    pi.answer(&mut stream, "Red maple.");
    assert!(
        paths
            .data()
            .join("pi/sessions")
            .join(format!("{session}.jsonl"))
            .exists()
    );
    let context =
        |body: &Value, answer| has(body, "assistant", answer) && has(body, "tool", contents);
    let mut list = watch(&paths);
    let stop = RequestBody::StopSession { session };
    assert_eq!(request(&paths, stop), ResponseBody::Accepted);
    assert_eq!(next_stop(&mut list, session), (Stop::User, false));
    let body = pi.ask("Which tree?", "A maple.");
    assert!(context(&body, "Red maple."), "{body}");
    // The running agent takes chosen settings for its next request, and a stopped one
    // starts with them.
    let configure = |model, effort| {
        let settings = settings(model, effort);
        request(&paths, RequestBody::Configure { session, settings })
    };
    let chosen =
        |body: &Value, effort| body["model"] == "reflect" && body["reasoning_effort"] == effort;
    assert_eq!(configure("loopback/reflect", "low"), ResponseBody::Accepted);
    let body = pi.ask("Think a little.", "Done.");
    assert!(chosen(&body, "low"), "{body}");
    let stop = RequestBody::StopSession { session };
    assert_eq!(request(&paths, stop), ResponseBody::Accepted);
    assert_eq!(next_stop(&mut list, session), (Stop::User, false));
    assert_eq!(
        configure("loopback/reflect", "high"),
        ResponseBody::Accepted
    );
    let body = pi.ask("Think more.", "Done.");
    assert!(chosen(&body, "high"), "{body}");
    drop(daemon);

    let _daemon = pi_daemon(root, &paths, &["--park-after", "100"]);
    let mut list = watch(&paths);
    let body = pi.ask("Which color?", "Red.");
    assert!(context(&body, "A maple."), "{body}");
    assert_eq!(next_stop(&mut list, session), (Stop::Parked, false));
    let body = pi.ask("Again?", "Red maple.");
    assert!(context(&body, "Red."), "{body}");
    assert_eq!(next_stop(&mut list, session), (Stop::Parked, false));
    let archive = |archived| request(&paths, RequestBody::ArchiveSession { session, archived });
    assert_eq!(archive(true), ResponseBody::Accepted);
    let refused = RequestBody::Send {
        session,
        text: "refused".into(),
    };
    assert!(matches!(
        request(&paths, refused),
        ResponseBody::Error { .. }
    ));
    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    let mut items = 0;
    while let ResponseBody::Item { .. } = view.reply(1) {
        items += 1;
    }
    assert_eq!(items, 19);
    assert_eq!(archive(false), ResponseBody::Accepted);
    let body = pi.ask("And the color?", "Red.");
    assert!(context(&body, "Red maple."), "{body}");
    pi.steer("Count to two.", "Skip the comma.");
}

/// Streams one Anthropic message holding `block` and ends the response.
fn anthropic(stream: &mut TcpStream, block: &Value) {
    let (start, delta, stop) = if block["type"] == "text" {
        let delta = json!({"type":"text_delta", "text":block["text"]});
        (json!({"type":"text", "text":""}), delta, "end_turn")
    } else {
        let mut start = block.clone();
        start["input"] = json!({});
        let input = block["input"].to_string();
        let delta = json!({"type":"input_json_delta", "partial_json":input});
        (start, delta, "tool_use")
    };
    let message = json!({"id":"msg_fixture", "type":"message", "role":"assistant",
        "model":"fixture", "content":[], "stop_reason":null, "stop_sequence":null,
        "usage":{"input_tokens":1, "output_tokens":1}});
    for event in [
        json!({"type":"message_start", "message":message}),
        json!({"type":"content_block_start", "index":0, "content_block":start}),
        json!({"type":"content_block_delta", "index":0, "delta":delta}),
        json!({"type":"content_block_stop", "index":0}),
        json!({"type":"message_delta", "delta":{"stop_reason":stop, "stop_sequence":null},
            "usage":{"output_tokens":1}}),
        json!({"type":"message_stop"}),
    ] {
        write!(
            stream,
            "event: {}\ndata: {event}\n\n",
            event["type"].as_str().unwrap()
        )
        .unwrap();
    }
    stream.shutdown(Shutdown::Write).unwrap();
}

/// A daemon whose own environment carries an override Ur must keep from Claude.
fn claude_daemon(root: &Path, paths: &Paths) -> Daemon {
    let bin = root.join("bin").display().to_string();
    let mut daemon = Daemon(
        Command::new(urd())
            .env_clear()
            .env("HOME", root.join("home"))
            .env("TMPDIR", root.join("tmp"))
            .env("PATH", format!("{bin}:/usr/bin:/bin"))
            .env("CLAUDE_CODE_EFFORT_LEVEL", "low")
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .spawn()
            .unwrap(),
    );
    daemon.connect(paths);
    daemon
}

#[test]
#[ignore = "requires Claude Code"]
fn claude_resumes_its_context() {
    let claude = std::env::var_os("UR_TEST_CLAUDE").expect("UR_TEST_CLAUDE names Claude Code");
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    loopback::configure(root, &root.join("agent"), &listener);
    fs::create_dir(root.join("bin")).unwrap();
    std::os::unix::fs::symlink(claude, root.join("bin/claude")).unwrap();
    // Ur's Claude configuration points at the loopback provider.
    let address = listener.local_addr().unwrap();
    let settings = json!({"env":{"ANTHROPIC_BASE_URL":format!("http://{address}"),
        "ANTHROPIC_API_KEY":"fixture-key", "ANTHROPIC_MODEL":"fixture",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC":"1"}});
    fs::create_dir_all(paths.data().join("claude")).unwrap();
    fs::write(
        paths.data().join("claude").join("settings.json"),
        settings.to_string(),
    )
    .unwrap();
    let daemon = claude_daemon(root, &paths);
    let claude = Agent::start(&paths, listener, root, "claude");
    let session = claude.id;
    let (path, contents) = loopback::FILES[0];
    let file = root.join("project").join(path).canonicalize().unwrap();
    let (mut stream, _) = claude.send(&format!("Read {path}."));
    let call = json!({"type":"tool_use", "id":"toolu_0", "name":"Read",
        "input":{"file_path":file}});
    anthropic(&mut stream, &call);
    let (mut stream, body) = claude.accept();
    assert!(body["messages"].to_string().contains(contents), "{body}");
    claude.answer(&mut stream, "Red maple.");
    // The daemon's `CLAUDE_CODE_EFFORT_LEVEL=low` never reached Claude.
    let db = Connection::open(paths.database()).unwrap();
    let sql = "SELECT settings FROM sessions WHERE id=?";
    let settings: String = db.query_row(sql, [session], |r| r.get(0)).unwrap();
    assert_ne!(
        serde_json::from_str::<Value>(&settings).unwrap()["effort"],
        "low",
        "{settings}"
    );
    assert!(paths.data().join("claude").join("projects").is_dir());
    // The running agent takes chosen settings for its next request.
    let haiku = RequestBody::Configure {
        session,
        settings: self::settings("claude-haiku-5-5", "high"),
    };
    assert_eq!(request(&paths, haiku), ResponseBody::Accepted);
    let body = claude.ask("Answer briefly.", "Briefly.");
    assert_eq!(body["model"], "claude-haiku-5-5", "{body}");
    assert_eq!(body["output_config"]["effort"], "high", "{body}");
    let context = |body: &Value, answer| {
        let messages = body["messages"].to_string();
        messages.contains(answer) && messages.contains(contents)
    };
    let mut list = watch(&paths);
    let stop = RequestBody::StopSession { session };
    assert_eq!(request(&paths, stop), ResponseBody::Accepted);
    assert_eq!(next_stop(&mut list, session), (Stop::User, false));
    let body = claude.ask("Which tree?", "A maple.");
    assert!(context(&body, "Red maple."), "{body}");
    drop(daemon);

    let _daemon = claude_daemon(root, &paths);
    let body = claude.ask("Which color?", "Red.");
    assert!(context(&body, "A maple."), "{body}");
    claude.steer("Count to two.", "Skip the comma.");
}

fn settings(model: &str, effort: &str) -> Settings {
    Settings {
        model: model.into(),
        effort: effort.into(),
    }
}

#[test]
fn settings_launch_stopped_agents_and_apply_to_running_ones() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let ResponseBody::Models(models) = request(
        &paths,
        RequestBody::ListModels {
            harness: "pi".into(),
        },
    ) else {
        panic!("Pi listed no models")
    };
    let ids: Vec<_> = models.models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["loopback/fixture", "loopback/reflect"]);
    assert_eq!(models.models[1].efforts.len(), 5);
    assert_eq!(models.default, settings("loopback/fixture", "off"));
    // The scripted daemon's search path holds no Claude Code.
    let claude = RequestBody::ListModels {
        harness: "claude".into(),
    };
    assert!(matches!(
        request(&paths, claude),
        ResponseBody::Error { .. }
    ));

    let configure = |session, model, effort| {
        let settings = settings(model, effort);
        request(&paths, RequestBody::Configure { session, settings })
    };
    let stored =
        |session| -> Value { serde_json::from_str(&server.field(session, "settings")).unwrap() };
    let id = server.start("chosen");
    assert!(matches!(
        configure(id, "loopback/fixture", "high"),
        ResponseBody::Error { .. }
    ));
    assert_eq!(
        configure(id, "loopback/reflect", "low"),
        ResponseBody::Accepted
    );
    assert_eq!(
        stored(id),
        json!({"model":"loopback/reflect", "effort":"low"})
    );
    server.send(id, "wait");
    let checkout = paths.state().join("chosen");
    let launched = fs::read_to_string(checkout.join("launched")).unwrap();
    assert!(
        launched.ends_with(".jsonl --provider loopback --model reflect --thinking low\n"),
        "{launched}"
    );
    // During the run, Pi selects the model before the level, which selecting resets.
    assert_eq!(
        configure(id, "loopback/reflect", "medium"),
        ResponseBody::Accepted
    );
    assert_eq!(
        stored(id),
        json!({"model":"loopback/reflect", "effort":"medium"})
    );
    let configured = fs::read_to_string(checkout.join("configured")).unwrap();
    let commands: Vec<Value> = configured
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(commands[0]["type"], "set_model");
    assert_eq!(commands[0]["modelId"], "reflect");
    assert_eq!(commands[1]["type"], "set_thinking_level");
    assert_eq!(commands[1]["level"], "medium");
    server.stop(id);

    let refused = server.start("refuse");
    server.send(refused, "hello");
    server.ready(refused);
    assert_eq!(
        configure(refused, "loopback/reflect", "low"),
        ResponseBody::Error {
            message: "Model refused".into()
        }
    );
    assert_eq!(
        stored(refused),
        json!({"model":"loopback/fixture", "effort":"off"})
    );
}
