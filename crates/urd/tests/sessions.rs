//! Exercise session commands through a real daemon and a scripted Pi.

mod common;
#[path = "common/loopback.rs"]
mod loopback;

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Barrier;
use std::thread;

use rusqlite::Connection;
use rustix::process::{Signal, kill_process, test_kill_process};
use serde_json::{Value, json};
use ur_protocol::{
    ApprovalMode, Attachments, Author, Decision, Item, Message, Model, Outcome, Output, Paths,
    Prompt, RequestBody, ResponseBody, SessionInfo, SessionState, Setting, Stop, Usage, UsageLimit,
};

use common::{Client, Daemon, HANG, called, pid, prompt, request, roots, until, urd};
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
    let daemon = common::scripted(paths, args);
    Server {
        paths,
        db: Connection::open(paths.database()).unwrap(),
        daemon,
    }
}

/// A request for a session of the scripted Pi in `checkout`.
fn starting(paths: &Paths, checkout: &str, settings: &[(&str, &str)], prompt: &str) -> RequestBody {
    let mode = ApprovalMode::Yolo;
    common::starting(paths, checkout, "pi", settings, mode, prompt)
}

/// The ID and value of each setting.
fn values(settings: &[Setting]) -> Vec<(&str, &str)> {
    (settings.iter())
        .map(|s| (s.id.as_str(), s.value.as_str()))
        .collect()
}

impl Server<'_> {
    /// Creates a session and waits for its agent to take `prompt`.
    fn start(&self, checkout: &str, prompt: &str) -> i64 {
        let start = starting(self.paths, checkout, &[], prompt);
        let session = common::started(request(self.paths, start));
        assert_eq!(
            PathBuf::from(self.field(session, "directory")),
            self.paths.state().join(checkout).canonicalize().unwrap()
        );
        self.takes(session, prompt);
        session
    }

    /// Creates a session and waits for its agent to answer `begin`.
    fn begin(&self, checkout: &str) -> i64 {
        let session = self.start(checkout, "begin");
        self.ready(session);
        session
    }

    /// Creates a session stopped after `begin`, whose next agent waits or fails for want of the
    /// file `start`.
    fn stalled(&self, checkout: &str) -> i64 {
        let dir = self.paths.state().join(checkout);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("start"), []).unwrap();
        let session = self.begin(checkout);
        self.stop(session);
        fs::remove_file(dir.join("start")).unwrap();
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

    /// The ID and value of each stored setting.
    fn stored(&self, session: i64) -> Vec<(String, String)> {
        let settings: Vec<Setting> =
            serde_json::from_str(&self.field(session, "settings")).unwrap();
        (settings.into_iter()).map(|s| (s.id, s.value)).collect()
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
        let send = prompt(session, text);
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
        self.takes(session, text);
    }

    fn takes(&self, session: i64, text: &str) {
        until("submitting the prompt", || {
            let items = self.items(session);
            let last = items.iter().rev().find(|item| !item["Message"].is_null());
            (last == Some(&user(text))).then_some(())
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

/// The PID of the scripted agent that received `prompt` in `checkout`.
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
    let id = server.begin("watched");
    let mut summary = || {
        let ResponseBody::Session { session } = list.reply(9) else {
            panic!("expected summary")
        };
        assert_eq!(session.id, id);
        session
    };
    let ready = summary();
    assert_eq!(ready.state, SessionState::Ready);
    assert_eq!(values(&ready.settings), [("model", "test/fixture")]);
    let working = summary();
    assert_eq!(working.title, "begin");
    assert_eq!(working.state, SessionState::Working { work: 1 });
    assert_eq!(summary().state, SessionState::Ready);
    let mut view = Client::new(&paths);
    view.send(10, RequestBody::OpenConversation { session: id });
    let mut begun = Vec::new();
    while let item @ ResponseBody::Item { .. } = view.reply(10) {
        begun.push(item);
    }
    assert_eq!(begun.len(), 3);
    let send = prompt(id, "stream");
    assert_eq!(request(&paths, send), ResponseBody::Accepted);
    assert_eq!(summary().state, SessionState::Working { work: 2 });
    let user = ResponseBody::Item {
        position: 3,
        item: Item::Message(from_user("stream")),
    };
    let text = |s: &str, complete| ResponseBody::Item {
        position: 4,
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
    for expected in begun.iter().chain([&user]) {
        assert_eq!(switched.reply(11), *expected);
    }
    fs::write(paths.state().join("watched/finish"), []).unwrap();
    assert_eq!(switched.reply(11), text("prefix ", false));
    assert_eq!(switched.reply(11), ResponseBody::SnapshotEnd);
    let outcome = ResponseBody::Item {
        position: 5,
        item: Item::Outcome(Outcome::Completed),
    };
    for (mut reader, request) in [(view, 10), (switched, 11)] {
        let mut tail = String::new();
        loop {
            let ResponseBody::Append {
                position: 4,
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
    let done = [
        user,
        text("prefix middle end", true),
        outcome,
        ResponseBody::SnapshotEnd,
    ];
    for expected in begun.into_iter().chain(done) {
        assert_eq!(history.reply(6), expected);
    }
}

#[test]
fn one_connection_hears_a_state_before_the_conversation_that_shows_it() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let mut client = Client::new(&paths);
    client.send(1, RequestBody::WatchSessions);
    assert_eq!(client.reply(1), ResponseBody::SnapshotEnd);
    let id = server.start("ordered", "one");
    server.ready(id);
    let shown = [
        user("one"),
        json!({"Text":{"text":"one", "thinking":false, "complete":true}}),
        json!({"Outcome":"Completed"}),
    ];
    let mut open = |request, states: &[SessionState]| {
        client.send(request, RequestBody::OpenConversation { session: id });
        for state in states {
            let ResponseBody::Session { session } = client.reply(1) else {
                panic!("expected a summary")
            };
            assert_eq!(session.state, *state);
        }
        for shown in &shown {
            let ResponseBody::Item { item, .. } = client.reply(request) else {
                panic!("expected an item")
            };
            assert_eq!(serde_json::to_value(item).unwrap(), *shown);
        }
        assert_eq!(client.reply(request), ResponseBody::SnapshotEnd);
    };
    open(
        2,
        &[
            SessionState::Ready,
            SessionState::Working { work: 1 },
            SessionState::Ready,
        ],
    );
    server.stop(id);
    open(
        3,
        &[SessionState::Stopping, SessionState::Stopped(Stop::User)],
    );
}

#[test]
fn stalled_conversation_does_not_block_output_or_commands() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let id = server.begin("big");
    let dir = paths.state().join("big");
    let huge = "\u{1}\n\\\"🌲".repeat(160_000);
    let message = json!({"type":"message_update",
        "assistantMessageEvent":{"type":"text_delta", "contentIndex":0, "delta":huge}});
    fs::write(dir.join("events"), format!("{message}\n")).unwrap();
    fs::write(dir.join("answer"), format!("{message}\n")).unwrap();
    let mut stalled = Client::new(&paths);
    stalled.send(1, RequestBody::OpenConversation { session: id });
    while stalled.reply(1) != ResponseBody::SnapshotEnd {}
    server.send(id, "inspect");
    assert!(matches!(
        stalled.reply(1),
        ResponseBody::Item { position: 3, .. }
    ));
    assert!(matches!(
        stalled.reply(1),
        ResponseBody::Item { position: 4, .. }
    ));
    let mut fast = Client::new(&paths);
    fast.send(2, RequestBody::OpenConversation { session: id });
    for expected in 0..4 {
        assert!(matches!(
            fast.reply(2),
            ResponseBody::Item { position, .. } if position == expected
        ));
    }
    let ResponseBody::Item {
        position: 4,
        item: Item::Text { text, .. },
    } = fast.reply(2)
    else {
        panic!("missing answer")
    };
    assert_eq!(text, huge);
    assert_eq!(fast.reply(2), ResponseBody::SnapshotEnd);
    let other = server.start("other", "text");
    server.ready(other);
    fs::write(dir.join("finish"), []).unwrap();
    let mut suffix = String::new();
    loop {
        let ResponseBody::Append {
            position: 4,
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

fn from_user(text: &str) -> Message {
    Message {
        from: Author::User,
        text: text.into(),
        images: Vec::new(),
        skill: None,
    }
}

/// The item of a message from the user.
fn user(text: &str) -> Value {
    json!({"Message":from_user(text)})
}

fn texts(prompts: Vec<Prompt>) -> Vec<String> {
    let messages = prompts.into_iter().map(|prompt| prompt.message);
    messages.map(|message| message.text).collect()
}

fn work(prompt: &str, outcome: &str) -> [Value; 3] {
    [
        user(prompt),
        json!({"Text":{"text":prompt,"thinking":false,"complete":outcome == "Completed"}}),
        json!({"Outcome":outcome}),
    ]
}

/// The work of a scripted agent that Ur told to continue.
fn continued() -> [Value; 3] {
    let mut work = work(CONTINUE, "Completed");
    work[0]["Message"]["from"] = json!("Ur");
    work
}

#[test]
fn independent_sessions_and_stop_during_work_survive_reopen() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let a = server.start("one checkout", "wait a");
    let b = server.start("one checkout", "wait b");
    let shared = paths.state().join("one checkout/received");
    until("both agents working in the shared checkout", || {
        let log = fs::read_to_string(&shared).ok()?;
        (log.contains("wait a\n") && log.contains("wait b\n")).then_some(())
    });
    let c = server.start("other", "third");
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
        reopened.stored(c),
        [("model".into(), "test/fixture".into())]
    );
    assert_eq!(reopened.items(c), work("third", "Completed"));
}

fn watch(paths: &Paths) -> Client {
    let mut list = Client::new(paths);
    list.send(9, RequestBody::WatchSessions);
    while list.reply(9) != ResponseBody::SnapshotEnd {}
    list
}

/// The next summary of `session` that `shows` what is awaited.
fn summary_when(
    list: &mut Client,
    session: i64,
    shows: impl Fn(&SessionInfo) -> bool,
) -> SessionInfo {
    loop {
        if let ResponseBody::Session { session: info } = list.reply(9)
            && info.id == session
            && shows(&info)
        {
            return info;
        }
    }
}

fn next_usage(list: &mut Client) -> Usage {
    loop {
        if let ResponseBody::Usage { usage } = list.reply(9) {
            return usage;
        }
    }
}

#[test]
fn usage_reaches_watchers_and_outlasts_a_failed_reading() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let id = server.begin("project");
    let folder = paths.state().join("project");
    let limits = vec![UsageLimit {
        seconds: 18_000,
        used: 22,
        resets: 1_793_767_800_000,
    }];
    let status = |text: Value| {
        let status = json!({"type":"extension_ui_request", "id":"1", "method":"setStatus",
            "statusKey":"ur:usage", "statusText":text.to_string()});
        format!("{status}\n")
    };
    let told = status(json!({"models":"openai/", "limits":limits}));
    fs::write(folder.join("events"), told).unwrap();
    fs::write(folder.join("answer"), status(json!({"error":"refused"}))).unwrap();
    let mut list = watch(&paths);
    server.send(id, "inspect");
    let usage = Usage {
        harness: "pi".into(),
        models: "openai/".into(),
        limits,
    };
    assert_eq!(next_usage(&mut list), usage);
    fs::write(folder.join("finish"), "").unwrap();
    server.ready(id);
    let mut late = Client::new(&paths);
    late.send(9, RequestBody::WatchSessions);
    assert_eq!(next_usage(&mut late), usage);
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
    let session = server.start("resume", "one");
    let mut list = watch(&paths);
    server.ready(session);
    let archive = |archived| request(&paths, RequestBody::ArchiveSession { session, archived });
    assert_eq!(archive(true), ResponseBody::Accepted);
    assert_eq!(next_stop(&mut list, session), (Stop::Parked, true));
    let archived: i64 = server
        .db
        .query_row("SELECT archived FROM sessions WHERE id=?", [session], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(archived, 1);
    exited(agent(&paths, "resume", "one"));
    let send = prompt(session, "refused");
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
    until("the agent receiving the prompt", || {
        (received(&paths, "resume") == ["one", "wait two"]).then_some(())
    });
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
            &[user("wait two"), json!({"Outcome":"Interrupted"})],
            &continued(),
            &work("three", "Completed"),
            &work("four", "Completed"),
        ]
        .concat()
    );
}

/// The prompts the scripted agents in `checkout` received, oldest first.
fn received(paths: &Paths, checkout: &str) -> Vec<String> {
    let received = fs::read_to_string(paths.state().join(checkout).join("received"));
    let received = received.unwrap_or_default();
    let prompts = received.lines().map(|l| l.split_once(' ').unwrap().1);
    prompts.map(String::from).collect()
}

fn accept(paths: &Paths, session: i64, text: &str) {
    let send = prompt(session, text);
    assert_eq!(request(paths, send), ResponseBody::Accepted);
}

/// The prompts waiting for `session`'s agent, as a new view of the conversation shows them.
fn waiting(paths: &Paths, session: i64) -> Vec<String> {
    let mut view = Client::new(paths);
    view.send(1, RequestBody::OpenConversation { session });
    let mut waiting = Vec::new();
    loop {
        match view.reply(1) {
            ResponseBody::Waiting { prompts } => waiting = texts(prompts),
            ResponseBody::SnapshotEnd => return waiting,
            _ => (),
        }
    }
}

/// The next change to the prompts waiting that `view` shows.
fn next_queue(view: &mut Client) -> Vec<String> {
    loop {
        if let ResponseBody::Waiting { prompts } = view.reply(1) {
            return texts(prompts);
        }
    }
}

#[test]
fn competing_sends_reach_one_child_and_interrupt_drops_a_steer() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    // The next agent stays starting, so both prompts wait.
    let session = server.stalled("delayed");
    let start = paths.state().join("delayed/start");
    let barrier = Barrier::new(2);
    let send = |prompt| {
        barrier.wait();
        accept(&paths, session, prompt);
    };
    thread::scope(|scope| {
        scope.spawn(|| send("wait a"));
        send("wait b");
    });
    let queue = waiting(&paths, session);
    let (first, second) = match [&*queue[0], &*queue[1]] {
        ["wait a", "wait b"] => ("wait a", "wait b"),
        ["wait b", "wait a"] => ("wait b", "wait a"),
        _ => panic!("expected both prompts: {queue:?}"),
    };
    assert_eq!(queue.len(), 2);
    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    while view.reply(1) != ResponseBody::SnapshotEnd {}
    fs::write(&start, []).unwrap();
    assert_eq!(next_queue(&mut view), [second]);
    until("the first prompt beginning", || {
        (server.state(session) == json!({"Working":2})).then_some(())
    });
    assert_eq!(
        request(&paths, RequestBody::Interrupt { session, work: 2 }),
        ResponseBody::Accepted
    );
    assert_eq!(next_queue(&mut view), [] as [&str; 0]);
    server.ready(session);
    server.send(session, "follow up");
    server.ready(session);
    server.stop(session);
    let [begun, pid] = ["begin", first].map(|prompt| agent(&paths, "delayed", prompt));
    assert_eq!(
        fs::read_to_string(paths.state().join("delayed/received")).unwrap(),
        format!("{begun} begin\n{pid} {first}\n{pid} follow up\n")
    );
    let items = server.items(session);
    assert_eq!(items[3..6], work(first, "Interrupted"));
    assert_eq!(items[6..], work("follow up", "Completed"));
}

#[test]
fn prompts_sent_during_startup_and_interruption_arrive_once_in_order() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let session = server.stalled("delayed");
    let checkout = paths.state().join("delayed");
    accept(&paths, session, "one");
    accept(&paths, session, "two");
    assert_eq!(waiting(&paths, session), ["one", "two"]);
    fs::write(checkout.join("start"), []).unwrap();
    until("both prompts arriving", || {
        (received(&paths, "delayed").len() == 3).then_some(())
    });
    server.ready(session);
    server.send(session, "stream");
    // The agent reads nothing more until told to finish, so the interruption lasts.
    let work = server.state(session)["Working"].as_u64().unwrap();
    let work = usize::try_from(work).unwrap();
    let interrupt = RequestBody::Interrupt { session, work };
    assert_eq!(request(&paths, interrupt), ResponseBody::Accepted);
    accept(&paths, session, "three");
    accept(&paths, session, "four");
    assert_eq!(waiting(&paths, session), ["three", "four"]);
    fs::write(checkout.join("finish"), []).unwrap();
    until("the later prompts arriving", || {
        (received(&paths, "delayed").len() == 6).then_some(())
    });
    server.ready(session);
    assert_eq!(
        received(&paths, "delayed"),
        ["begin", "one", "two", "stream", "three", "four"]
    );
    assert_eq!(waiting(&paths, session), [] as [&str; 0]);
}

#[test]
fn queued_prompts_change_until_their_turns_begin_with_or_without_an_agent() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let session = server.begin("queue");
    let open = || {
        let mut view = Client::new(&paths);
        view.send(1, RequestBody::OpenConversation { session });
        while view.reply(1) != ResponseBody::SnapshotEnd {}
        view
    };
    // Sends `text` to be queued and returns its ID, as `view` hears of it.
    let queue = |view: &mut Client, text: &str| {
        let send = RequestBody::Send {
            session,
            text: text.into(),
            images: Attachments::default(),
            queued: true,
        };
        assert_eq!(request(&paths, send), ResponseBody::Accepted);
        loop {
            if let ResponseBody::Waiting { prompts } = view.reply(1) {
                return prompts.last().unwrap().id;
            }
        }
    };
    let edit = |prompt, text: &str| {
        let edit = RequestBody::EditPrompt {
            session,
            prompt,
            text: text.into(),
            images: Attachments::default(),
        };
        request(&paths, edit)
    };
    let remove = |prompt| request(&paths, RequestBody::RemovePrompt { session, prompt });

    server.send(session, "stream");
    let mut view = open();
    let [one, two, three] = ["one", "two", "three"].map(|text| queue(&mut view, text));
    assert_eq!(edit(two, "dos"), ResponseBody::Accepted);
    assert_eq!(next_queue(&mut view), ["one", "dos", "three"]);
    assert_eq!(remove(three), ResponseBody::Accepted);
    assert_eq!(next_queue(&mut view), ["one", "dos"]);
    fs::write(paths.state().join("queue/finish"), []).unwrap();
    until("the queued prompts arriving", || {
        (received(&paths, "queue").len() == 4).then_some(())
    });
    server.ready(session);
    for reply in [edit(one, "late"), remove(two)] {
        assert!(matches!(reply, ResponseBody::Error { .. }), "{reply:?}");
    }
    let items = server.items(session);
    assert_eq!(items[6..9], work("one", "Completed"));
    assert_eq!(items[9..], work("dos", "Completed"));

    // An agent that dies leaves the queue to the next.
    server.send(session, "wait");
    until("the agent beginning", || {
        (received(&paths, "queue").len() == 5).then_some(())
    });
    let mut view = open();
    let [four, five] = ["four", "five"].map(|text| queue(&mut view, text));
    kill_process(pid(agent(&paths, "queue", "wait")), Signal::KILL).unwrap();
    until("the agent dying", || {
        (server.state(session) == json!({"Stopped":{"Exited":{"signal":9}}})).then_some(())
    });
    assert_eq!(edit(four, "cuatro"), ResponseBody::Accepted);
    assert_eq!(next_queue(&mut view), ["cuatro", "five"]);
    assert_eq!(remove(five), ResponseBody::Accepted);
    assert_eq!(next_queue(&mut view), ["cuatro"]);
    accept(&paths, session, "again");
    until("the prompts arriving", || {
        (received(&paths, "queue").len() == 7).then_some(())
    });
    assert_eq!(received(&paths, "queue")[5..], ["again", "cuatro"]);
}

#[test]
fn waiting_prompts_survive_a_restart_during_work_and_during_startup() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let working = server.start("working", "wait one");
    until("the agent beginning", || {
        (received(&paths, "working") == ["wait one"]).then_some(())
    });
    accept(&paths, working, "steer");
    let starting = server.stalled("delayed");
    accept(&paths, starting, "early");
    drop(server);

    fs::write(paths.state().join("delayed/start"), []).unwrap();
    let server = serve(&paths);
    until("the prompts arriving", || {
        (received(&paths, "working").len() == 3 && received(&paths, "delayed").len() == 2)
            .then_some(())
    });
    server.ready(working);
    server.ready(starting);
    assert_eq!(received(&paths, "working"), ["wait one", CONTINUE, "steer"]);
    assert_eq!(received(&paths, "delayed"), ["begin", "early"]);
}

#[test]
fn a_prompt_sent_as_the_agent_stops_starts_another() {
    let (_dir, paths) = roots();
    let server = serve_with(&paths, &["--park-after", "100"]);
    let session = server.start("crash", "begin");
    let checkout = paths.state().join("crash");
    // The agent stays after SIGTERM until released.
    until("parking the agent", || {
        checkout.join("terminated").exists().then_some(())
    });
    accept(&paths, session, "late");
    assert_eq!(waiting(&paths, session), ["late"]);
    fs::write(checkout.join("release"), []).unwrap();
    until("the prompt arriving", || {
        (received(&paths, "crash") == ["begin", "late"]).then_some(())
    });
}

#[test]
fn a_send_racing_with_parking_or_archiving_is_delivered_or_refused() {
    let (_dir, paths) = roots();
    let server = serve_with(&paths, &["--park-after", "0"]);
    let session = server.start("race", "begin");
    let archive = |archived| request(&paths, RequestBody::ArchiveSession { session, archived });
    let mut sent = vec!["begin".to_owned()];
    for round in 0..10 {
        let parked = format!("parked {round}");
        accept(&paths, session, &parked);
        sent.push(parked);
        let text = format!("archived {round}");
        let barrier = Barrier::new(2);
        let reply = thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                archive(true)
            });
            barrier.wait();
            let text = text.clone();
            request(&paths, prompt(session, &text))
        });
        match reply {
            ResponseBody::Accepted => sent.push(text),
            ResponseBody::Error { message } => assert!(message.contains("archived"), "{message}"),
            reply => panic!("unexpected reply: {reply:?}"),
        }
        until("unarchiving", || {
            (archive(false) == ResponseBody::Accepted).then_some(())
        });
    }
    until("every accepted prompt arriving", || {
        (received(&paths, "race").len() >= sent.len()).then_some(())
    });
    until("parking the last agent", || {
        (server.state(session) == json!({"Stopped":"Parked"})).then_some(())
    });
    assert_eq!(received(&paths, "race"), sent);
}

#[test]
fn a_failed_start_keeps_its_prompt_for_the_next_send() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let session = server.stalled("startup");
    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    while view.reply(1) != ResponseBody::SnapshotEnd {}
    let mut list = watch(&paths);
    accept(&paths, session, "kept");
    assert_eq!(next_queue(&mut view), ["kept"]);
    assert!(matches!(next_stop(&mut list, session).0, Stop::Failed(_)));
    assert_eq!(waiting(&paths, session), ["kept"]);
    let archive = |archived| request(&paths, RequestBody::ArchiveSession { session, archived });
    let ResponseBody::Error { message } = archive(true) else {
        panic!("archived a session with a prompt waiting")
    };
    assert!(message.contains("waiting"), "{message}");
    assert_eq!(archive(false), ResponseBody::Accepted);
    assert_eq!(waiting(&paths, session), ["kept"]);
    fs::write(paths.state().join("startup/start"), []).unwrap();
    accept(&paths, session, "next");
    until("both prompts arriving", || {
        (received(&paths, "startup").len() == 3).then_some(())
    });
    assert_eq!(received(&paths, "startup"), ["begin", "kept", "next"]);
}

#[test]
fn failed_and_blocked_agents_leave_another_session_usable() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let healthy = server.begin("healthy");
    let large = "x".repeat(900_000);
    let blocked = server.start("blocked", &large);
    until("blocked agent receiving the start of a prompt", || {
        (fs::read(paths.state().join("blocked/received")).ok()? == b"{").then_some(())
    });
    let broken = server.start("broken", &large);
    let failure = server.stopped(broken);
    assert!(
        failure["Failed"].as_str().unwrap().contains("input"),
        "{failure}"
    );
    let items = server.items(broken);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0], user(&large));
    assert_eq!(items[1]["Outcome"], failure);

    let bad = server.start("malformed", "bad");
    assert!(
        server.stopped(bad)["Failed"]
            .as_str()
            .unwrap()
            .contains("Pi")
    );
    let quit = server.start("unexpected", "quit");
    assert_eq!(server.stopped(quit), json!({"Exited":{"code":7}}));
    server.send(healthy, "still here");
    server.ready(healthy);
    assert_eq!(server.items(healthy)[3..], work("still here", "Completed"));
    assert_eq!(server.state(blocked), json!({"Working":1}));
    server.stop(blocked);
    server.stop(healthy);
}

#[test]
fn restart_continues_interrupted_work_without_replaying_prompts() {
    let (_dir, paths) = roots();
    let mut server = serve(&paths);
    let session = server.start("crash", "done");
    let received = paths.state().join("crash/received");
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
    // The agent is also ready just before it is told to continue.
    until("continuing the interrupted work", || {
        let last = reopened.items(session).pop();
        (last == Some(json!({"Outcome":"Completed"}))).then_some(())
    });
    let after = fs::read_to_string(received).unwrap();
    let pid = agent(&paths, "crash", CONTINUE);
    assert_eq!(after, format!("{before}{pid} {CONTINUE}\n"));
    let items = reopened.items(session);
    assert_eq!(items[..3], work("done", "Completed"));
    assert_eq!(items[3], user("wait here"));
    assert_eq!(items[4]["Tool"]["result"][0]["text"], "part");
    assert_eq!(items[5]["Tool"]["status"], "Unknown");
    assert_eq!(items[6], json!({"Outcome":"Interrupted"}));
    assert_eq!(items[7..], continued());
}

/// PNG files of one pixel, in base64.
const BLACK: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
const WHITE: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==";

struct Agent<'a> {
    paths: &'a Paths,
    listener: TcpListener,
    harness: &'static str,
    id: i64,
}

impl<'a> Agent<'a> {
    /// Starts an agent on `settings` that answers its first prompt, and returns the request that
    /// prompt made of the provider.
    fn start(
        paths: &'a Paths,
        listener: TcpListener,
        root: &Path,
        harness: &'static str,
        settings: &[(&str, &str)],
    ) -> (Self, Value) {
        let start = RequestBody::StartSession {
            directory: root.join("project").display().to_string(),
            harness: harness.into(),
            settings: common::chosen(settings),
            mode: ApprovalMode::Yolo,
            text: "Say hello.".into(),
            images: Attachments::default(),
        };
        let agent = Self {
            paths,
            listener,
            harness,
            id: common::started(request(paths, start)),
        };
        let (mut stream, body) = agent.accept();
        agent.answer(&mut stream, "Hello.");
        (agent, body)
    }

    fn accept(&self) -> (TcpStream, Value) {
        until("waiting for a provider request", || {
            match self.listener.accept() {
                Ok((mut stream, _)) => {
                    let body = loopback::request(&mut stream);
                    Some((stream, body))
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => None,
                Err(e) => panic!("{e}"),
            }
        })
    }

    fn send(&self, text: &str) -> (TcpStream, Value) {
        let send = prompt(self.id, text);
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
        self.accept()
    }

    fn stream(&self, stream: &mut TcpStream, answer: &str) {
        match self.harness {
            "pi" => chunk(stream, &json!({"content":answer}), Some("stop")),
            _ => anthropic(stream, &json!({"type":"text", "text":answer})),
        }
    }

    /// Has the model call Ur's `tool`.
    fn call(&self, stream: &mut TcpStream, tool: &str, input: &Value) {
        // Unique, as a provider's call IDs are.
        let id = format!("call_{tool}");
        let name = format!("mcp__ur__{tool}");
        if self.harness == "pi" {
            let call = json!({"index":0, "id":id, "type":"function",
                "function":{"name":name, "arguments":input.to_string()}});
            chunk(stream, &json!({"tool_calls":[call]}), None);
            chunk(stream, &json!({}), Some("tool_calls"));
        } else {
            let call = json!({"type":"tool_use", "id":id, "name":name, "input":input});
            anthropic(stream, &call);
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

    /// Sends `text` with the PNG file `image`, in base64.
    fn show(&self, text: &str, image: &str) {
        let send = RequestBody::Send {
            session: self.id,
            text: text.into(),
            images: Attachments::try_from(vec![image.to_owned()]).unwrap(),
            queued: false,
        };
        assert_eq!(request(self.paths, send), ResponseBody::Accepted);
    }

    /// Sends an image without text, which the model gets.
    fn look(&self) {
        self.show("", BLACK);
        let (mut stream, body) = self.accept();
        assert!(has(&body, BLACK), "{body}");
        self.answer(&mut stream, "A dot.");
    }

    /// Steers work whose answer is held with an image and `steer`, after choosing a low effort in place of a high one.
    /// Whether the agent reads the steer before or after that answer ends its turn, it answers
    /// the steer in the same work, and the effort changes after it.
    fn steer(&self, text: &str, steer: &str) {
        let effort = |body: &Value| match self.harness {
            "pi" => body["reasoning_effort"].clone(),
            _ => body["output_config"]["effort"].clone(),
        };
        let (mut stream, body) = self.send(text);
        assert_eq!(effort(&body), "high", "{body}");
        let accepted = ResponseBody::Accepted;
        assert_eq!(configure(self.paths, self.id, "effort", "low"), accepted);
        self.show(steer, WHITE);
        self.stream(&mut stream, "One.");
        let (mut stream, body) = self.accept();
        assert!(has(&body, steer) && has(&body, WHITE), "{body}");
        assert_eq!(effort(&body), "high", "{body}");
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
        let images = items[2]["Message"]["images"].take();
        assert_eq!(images.as_array().unwrap().len(), 1, "{images}");
        items[2]["Message"]["images"] = json!([]);
        let answer = |text| json!({"Text":{"text":text, "thinking":false, "complete":true}});
        assert_eq!(
            items,
            [
                user(text),
                answer("One."),
                user(steer),
                answer("Two."),
                json!({"Outcome":"Completed"})
            ]
        );
        let body = self.ask("Count again.", "One, two.");
        assert_eq!(effort(&body), "low", "{body}");
    }
}

/// A daemon whose own environment carries an override Ur must keep from Pi.
fn pi_daemon(root: &Path, paths: &Paths) -> Daemon {
    pi_daemon_with(root, paths, "")
}

/// [`pi_daemon`], whose Pis run Node with `options`.
fn pi_daemon_with(root: &Path, paths: &Paths, options: &str) -> Daemon {
    let mut daemon = Daemon(
        Command::new(urd())
            .env_clear()
            .env("HOME", root.join("home"))
            .env("TMPDIR", root.join("tmp"))
            .env("PATH", "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
            .env("PI_CODING_AGENT_DIR", root.join("absent"))
            .env("NODE_OPTIONS", options)
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .spawn()
            .unwrap(),
    );
    daemon.connect(paths);
    daemon
}

/// Points Ur's Pi at a provider, which it returns.
fn configure_pi(root: &Path, paths: &Paths) -> TcpListener {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    loopback::configure(root);
    let home = paths.data().join("pi");
    let models = json!({"providers":{"loopback":{
        "baseUrl":format!("http://{}/v1", listener.local_addr().unwrap()),
        "api":"openai-completions", "apiKey":"fixture-key",
        "models":[{"id":"fixture"}, {"id":"reflect", "name":"Reflect", "reasoning":true,
            "input":["text", "image"]}]}}});
    let settings = json!({"defaultProvider":"loopback", "defaultModel":"fixture",
        "cacheWarming":"off", "retry":{"enabled":false, "provider":{"maxRetries":0}}});
    fs::create_dir_all(&home).unwrap();
    fs::write(home.join("models.json"), models.to_string()).unwrap();
    fs::write(home.join("settings.json"), settings.to_string()).unwrap();
    listener
}

#[test]
#[ignore = "requires Pi and Node"]
fn pi_tells_the_usage_of_the_models_subscription() {
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = configure_pi(root, &paths);
    let login = |access: &str, expires: u64| {
        json!({"type":"oauth", "access":access, "refresh":"old", "expires":expires,
            "accountId":"fixture"})
    };
    let logins = json!({"opencode-go":{"type":"api_key", "key":"go"},
        "openai":login("models", 4_102_444_800_000)});
    fs::write(paths.data().join("pi/auth.json"), logins.to_string()).unwrap();
    // The user's own Pi, whose login has run out.
    let own = root.join("home/.pi/agent/auth.json");
    fs::create_dir_all(own.parent().unwrap()).unwrap();
    let kept = json!({"type":"api_key", "key":"kept"});
    let logins = json!({"openai-codex":login("old", 0), "openrouter":kept});
    fs::write(&own, logins.to_string()).unwrap();
    let providers = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/pi/providers.mjs");
    let options = format!("--import={}", providers.display());
    let _daemon = pi_daemon_with(root, &paths, &options);
    let harness = "pi".into();
    let ResponseBody::Models { models } = request(&paths, RequestBody::ListModels { harness })
    else {
        panic!("no models")
    };
    let (pi, _) = Agent::start(&paths, listener, root, "pi", &[]);
    let mut list = watch(&paths);
    let limit = |seconds, used, resets| UsageLimit {
        seconds,
        used,
        resets,
    };
    let go = |month, resets| {
        vec![
            limit(18_000, 0, 1_798_063_200_000),
            limit(604_800, 64, 1_798_416_000_000),
            limit(month, 48, resets),
        ]
    };
    let week = vec![limit(604_800, 65, 1_798_323_588_000)];
    for (provider, limits) in [
        // From December 9 to January 9, then from January 31 to February 28.
        ("opencode-go/", go(2_678_400, 1_799_452_800_000)),
        ("openai/", week),
        ("opencode-go/", go(2_419_200, 1_803_819_600_000)),
    ] {
        let model = models.iter().find(|m| m.id.starts_with(provider)).unwrap();
        let choose = RequestBody::Configure {
            session: pi.id,
            setting: "model".into(),
            value: model.id.clone(),
        };
        assert_eq!(request(&paths, choose), ResponseBody::Accepted);
        let usage = Usage {
            harness: "pi".into(),
            models: provider.into(),
            limits,
        };
        assert_eq!(next_usage(&mut list), usage);
    }
    let logins: Value = serde_json::from_slice(&fs::read(own).unwrap()).unwrap();
    assert_eq!(logins["openai-codex"]["refresh"], "new");
    assert_eq!(logins["openrouter"], kept);
}

#[test]
#[ignore = "requires Pi and Node"]
fn pi_resumes_its_context() {
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = configure_pi(root, &paths);
    let daemon = pi_daemon(root, &paths);
    install(root, "ship", "Release the app");
    let (pi, body) = Agent::start(&paths, listener, root, "pi", &[]);
    assert!(tells(&body, "Release the app"), "{body}");
    let session = pi.id;
    let (path, contents) = loopback::FILES[0];
    let (mut stream, _) = pi.send(&format!("Read {path}."));
    pi.call(&mut stream, "read", &json!({"path":path}));
    let (mut stream, body) = pi.accept();
    has_only_urs_tools(&body);
    assert_eq!(body["model"], "fixture");
    assert!(has(&body, contents), "{body}");
    pi.answer(&mut stream, "Red maple.");
    let file = paths
        .data()
        .join("pi/sessions")
        .join(format!("{session}.jsonl"));
    assert!(file.exists());
    let context = |body: &Value, answer| has(body, answer) && has(body, contents);
    let configure = |setting: &str, value: &str| {
        let (setting, value) = (setting.into(), value.into());
        let configure = RequestBody::Configure {
            session,
            setting,
            value,
        };
        assert_eq!(request(&paths, configure), ResponseBody::Accepted);
    };
    let chosen =
        |body: &Value, effort| body["model"] == "reflect" && body["reasoning_effort"] == effort;
    // The running agent takes chosen settings for its next request, and a stopped one
    // starts with them.
    configure("model", "loopback/reflect");
    configure("effort", "low");
    let body = pi.ask("Think a little.", "Done.");
    assert!(chosen(&body, "low"), "{body}");
    let mut list = watch(&paths);
    let stop = RequestBody::StopSession { session };
    assert_eq!(request(&paths, stop), ResponseBody::Accepted);
    assert_eq!(next_stop(&mut list, session), (Stop::User, false));
    configure("effort", "high");
    let body = pi.ask("Which tree?", "A maple.");
    assert!(chosen(&body, "high"), "{body}");
    assert!(context(&body, "Red maple."), "{body}");

    // Interrupting a held answer leaves Pi ready for the next prompt.
    let (mut held, _) = pi.send("Continue.");
    chunk(&mut held, &json!({"content":"Partial"}), None);
    let interrupt = RequestBody::Interrupt { session, work: 5 };
    assert_eq!(request(&paths, interrupt), ResponseBody::Accepted);
    let db = Connection::open(paths.database()).unwrap();
    until("settling the interrupted work", || {
        let sql = "SELECT body FROM items WHERE session=? ORDER BY position DESC LIMIT 1";
        let item: String = db.query_row(sql, [session], |r| r.get(0)).unwrap();
        (item == r#"{"Outcome":"Interrupted"}"#).then_some(())
    });
    drop(daemon);

    install(root, "undo", "Take a release back");
    let _daemon = pi_daemon(root, &paths);
    let body = pi.ask("Which color?", "Red.");
    assert!(tells(&body, "Take a release back"), "{body}");
    assert!(context(&body, "A maple."), "{body}");
    let body = pi.ask("/ship 1.2", "Shipped.");
    assert!(has(&body, "ship 1.2 now."), "{body}");
    pi.look();
    pi.steer("Count to two.", "Skip the comma.");
    writes_once_allowed(&pi, root);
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

/// Installs the Claude Code under test and points Ur's Claude at a provider, which it returns.
fn configure_claude(root: &Path, paths: &Paths) -> TcpListener {
    let claude = std::env::var_os("UR_TEST_CLAUDE").expect("UR_TEST_CLAUDE names Claude Code");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    loopback::configure(root);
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
    listener
}

const TOOLS: [&str; 19] = [
    "read",
    "write",
    "edit",
    "glob",
    "grep",
    "web_search",
    "web_fetch",
    "shell",
    "shell_process",
    "set_directory",
    "create_session",
    "send_message",
    "interrupt_session",
    "archive_session",
    "unarchive_session",
    "list_models",
    "list_sessions",
    "read_session",
    "notify_user",
];

/// Checks that a request of Claude's or Pi's offers the model Ur's tools and no others.
fn has_only_urs_tools(body: &Value) {
    let tools = body["tools"].as_array().unwrap().iter();
    let name = |tool: &Value| {
        let name = tool["name"].as_str().or(tool["function"]["name"].as_str());
        name.unwrap().to_owned()
    };
    let mut names: Vec<_> = tools.map(name).collect();
    names.sort();
    let mut expected = TOOLS.map(|tool| format!("mcp__ur__{tool}"));
    expected.sort();
    assert_eq!(names, expected);
}

/// Installs a skill for the project in `root`, described as `description`.
fn install(root: &Path, name: &str, description: &str) {
    let text = format!("---\ndescription: {description}\n---\n{name} $ARGUMENTS now.");
    common::install_skill(&root.join("project/.ur/skills"), name, &text);
}

/// Whether a provider request carries `text` anywhere, such as in its system prompt.
fn tells(body: &Value, text: &str) -> bool {
    body.to_string().contains(text)
}

/// Has `agent` write a file in Manual, which the user allows.
fn writes_once_allowed(agent: &Agent, root: &Path) {
    let session = agent.id;
    let mode = ApprovalMode::Manual;
    let manual = RequestBody::SetApprovalMode { session, mode };
    assert_eq!(request(agent.paths, manual), ResponseBody::Accepted);
    let mut watch = Client::new(agent.paths);
    watch.send(1, RequestBody::OpenConversation { session });
    let (mut stream, _) = agent.send("Write it down.");
    let input = json!({"path":"new.txt", "content":"red"});
    agent.call(&mut stream, "write", &input);
    // The approval and the item of its call come in either order.
    let (mut approval, mut item) = (None, None);
    while approval.is_none() || item.is_none() {
        match watch.reply(1) {
            ResponseBody::Approvals { mut approvals } => approval = approvals.pop(),
            ResponseBody::Item {
                item: Item::Tool { id, name, .. },
                ..
            } if name == "write" => item = Some(id),
            _ => (),
        }
    }
    let approval = approval.unwrap();
    let item = item.unwrap();
    assert_eq!(item, approval.call);
    let file = root.join("project/new.txt");
    assert!(!file.exists());
    let answer = RequestBody::AnswerApproval {
        session,
        approval: approval.id,
        decision: Decision::Allow,
    };
    assert_eq!(request(agent.paths, answer), ResponseBody::Accepted);
    let (mut stream, body) = agent.accept();
    assert!(has(&body, "Wrote "), "{body}");
    assert_eq!(fs::read_to_string(file).unwrap(), "red");
    let (_, call, output) = called(&mut watch);
    assert_eq!(call, item);
    assert!(matches!(output, Output::Written { created: true, .. }));
    agent.answer(&mut stream, "Done.");
}

/// Has `agent` start a command and end its turn, then hear of the command's end.
fn hears_of_a_commands_end(agent: &Agent, root: &Path) {
    let (mut stream, _) = agent.send("Build it.");
    let input = json!({"command":"until [ -e go ]; do sleep 0.01; done; echo built",
        "description":"Build", "background":true});
    agent.call(&mut stream, "shell", &input);
    let (mut stream, body) = agent.accept();
    assert!(has(&body, ", running:"), "{body}");
    agent.answer(&mut stream, "Building.");
    fs::write(root.join("project/go"), "").unwrap();
    let (mut stream, body) = agent.accept();
    assert!(
        has(&body, "Your shell command “Build” has ended.") && has(&body, "exit code 0:"),
        "{body}"
    );
    agent.answer(&mut stream, "Built.");
}

/// Has `parent` start a child on its own harness, hear its answer and send it a message.
fn starts_a_child_and_hears_from_it(parent: &Agent) {
    // The next requests of the parent and its child, which come in either order.
    let both = || {
        let [a, b] = [parent.accept(), parent.accept()];
        if has(&a.1, "Delegate.") {
            (a, b)
        } else {
            (b, a)
        }
    };
    let (mut stream, body) = parent.send("Delegate.");
    has_only_urs_tools(&body);
    assert!(
        body.to_string()
            .contains(&format!("You are session {}.", parent.id)),
        "{body}"
    );
    let input = json!({"name":"tests", "message":"Count the trees."});
    parent.call(&mut stream, "create_session", &input);
    let ((mut stream, body), (mut child, first)) = both();
    assert!(has(&body, "Started session "), "{body}");
    assert!(
        has(
            &first,
            "Message from project-1, the session that started you"
        ),
        "{first}"
    );
    assert!(has(&first, "Count the trees."), "{first}");
    parent.answer(&mut stream, "Waiting.");
    parent.stream(&mut child, "Two trees.");
    let (mut stream, body) = parent.accept();
    assert!(
        has(&body, "Message from tests, a session you started"),
        "{body}"
    );
    assert!(
        has(&body, "Turn completed.") && has(&body, "Two trees."),
        "{body}"
    );

    let input = json!({"to":"tests", "message":"Name them."});
    parent.call(&mut stream, "send_message", &input);
    let ((mut stream, body), (mut child, second)) = both();
    assert!(has(&body, "Done."), "{body}");
    assert!(
        has(&second, "Two trees.") && has(&second, "Name them."),
        "{second}"
    );
    parent.answer(&mut stream, "Waiting again.");
    parent.stream(&mut child, "Maple and oak.");
    let (mut stream, body) = parent.accept();
    assert!(has(&body, "Maple and oak."), "{body}");
    parent.answer(&mut stream, "Done.");
}

/// `model` and `effort` as settings, once `harness` lists them.
fn listed<'a>(
    paths: &Paths,
    harness: &str,
    model: &'a str,
    effort: &'a str,
) -> [(&'static str, &'a str); 2] {
    let harness = harness.into();
    let models = match request(paths, RequestBody::ListModels { harness }) {
        ResponseBody::Models { models } => models,
        reply => panic!("expected models: {reply:?}"),
    };
    let takes = |m: &Model| m.id == model && m.efforts.iter().any(|e| e.value == effort);
    assert!(models.iter().any(takes), "{models:?}");
    [("model", model), ("effort", effort)]
}

#[test]
#[ignore = "requires Pi and Node"]
fn pi_starts_a_child_and_hears_from_it() {
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = configure_pi(root, &paths);
    let _daemon = pi_daemon(root, &paths);
    let settings = listed(&paths, "pi", "loopback/reflect", "high");
    let (agent, body) = Agent::start(&paths, listener, root, "pi", &settings);
    assert_eq!(body["model"], "reflect", "{body}");
    assert_eq!(body["reasoning_effort"], "high", "{body}");
    starts_a_child_and_hears_from_it(&agent);
    hears_of_a_commands_end(&agent, root);
}

#[test]
#[ignore = "requires Claude Code"]
fn claude_starts_a_child_and_hears_from_it() {
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = configure_claude(root, &paths);
    let _daemon = claude_daemon(root, &paths);
    let settings = listed(&paths, "claude", "claude-haiku-5-5", "high");
    let (agent, body) = Agent::start(&paths, listener, root, "claude", &settings);
    assert_eq!(body["model"], "claude-haiku-5-5", "{body}");
    assert_eq!(body["output_config"]["effort"], "high", "{body}");
    starts_a_child_and_hears_from_it(&agent);
    hears_of_a_commands_end(&agent, root);
}

#[test]
#[ignore = "requires Claude Code"]
fn claude_resumes_its_context() {
    let (dir, paths) = roots();
    let root = dir.path();
    let listener = configure_claude(root, &paths);
    let daemon = claude_daemon(root, &paths);
    install(root, "ship", "Release the app");
    let (claude, body) = Agent::start(&paths, listener, root, "claude", &[]);
    assert!(tells(&body, "Release the app"), "{body}");
    let session = claude.id;
    let (path, contents) = loopback::FILES[0];
    let (mut stream, _) = claude.send(&format!("Read {path}."));
    claude.call(&mut stream, "read", &json!({"path":path}));
    let (mut stream, body) = claude.accept();
    has_only_urs_tools(&body);
    assert!(body["messages"].to_string().contains(contents), "{body}");
    claude.answer(&mut stream, "Red maple.");
    // The daemon's `CLAUDE_CODE_EFFORT_LEVEL=low` never reached Claude.
    let db = Connection::open(paths.database()).unwrap();
    let sql = "SELECT settings FROM sessions WHERE id=?";
    let settings: String = db.query_row(sql, [session], |r| r.get(0)).unwrap();
    let settings: Vec<Setting> = serde_json::from_str(&settings).unwrap();
    assert!(
        !values(&settings).contains(&("effort", "low")),
        "{settings:?}"
    );
    assert!(paths.data().join("claude").join("projects").is_dir());
    // The running agent takes chosen settings for its next request.
    for (setting, value) in [("model", "claude-haiku-5-5"), ("effort", "high")] {
        let (setting, value) = (setting.into(), value.into());
        let configure = RequestBody::Configure {
            session,
            setting,
            value,
        };
        assert_eq!(request(&paths, configure), ResponseBody::Accepted);
    }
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

    install(root, "undo", "Take a release back");
    let _daemon = claude_daemon(root, &paths);
    let body = claude.ask("Which color?", "Red.");
    assert!(tells(&body, "Take a release back"), "{body}");
    assert!(context(&body, "A maple."), "{body}");
    let body = claude.ask("/ship 1.2", "Shipped.");
    assert!(has(&body, "ship 1.2 now."), "{body}");
    claude.look();
    claude.steer("Count to two.", "Skip the comma.");
    writes_once_allowed(&claude, root);
}

fn configure(paths: &Paths, session: i64, setting: &str, value: &str) -> ResponseBody {
    let (setting, value) = (setting.into(), value.into());
    let configure = RequestBody::Configure {
        session,
        setting,
        value,
    };
    request(paths, configure)
}

fn pairs<const N: usize>(pairs: [(&str, &str); N]) -> [(String, String); N] {
    pairs.map(|(id, value)| (id.into(), value.into()))
}

/// The setting and value of each change the scripted agent in `checkout` applied.
fn configured(paths: &Paths, checkout: &str) -> Vec<(String, String)> {
    let configured = fs::read_to_string(paths.state().join(checkout).join("configured")).unwrap();
    let changes = configured.lines().map(|line| line.split_once(' ').unwrap());
    changes
        .map(|(id, value)| (id.into(), value.into()))
        .collect()
}

#[test]
fn settings_chosen_during_a_turn_show_to_every_client_and_apply_when_it_ends() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let id = server.begin("chosen");
    server.send(id, "stream");
    let checkout = paths.state().join("chosen");
    let mut other = watch(&paths);
    let accepted = ResponseBody::Accepted;
    // The agent answers nothing until its turn ends, and only Reflect takes these efforts.
    assert_eq!(configure(&paths, id, "model", "test/reflect"), accepted);
    assert_eq!(configure(&paths, id, "effort", "low"), accepted);
    assert_eq!(configure(&paths, id, "effort", "high"), accepted);
    let chosen = BTreeMap::from(pairs([("model", "test/reflect"), ("effort", "high")]));
    let shown = summary_when(&mut other, id, |s| s.pending == chosen);
    assert_eq!(shown.state, SessionState::Working { work: 2 });
    let before = [("model", "test/fixture")];
    assert_eq!(values(&shown.settings), before);

    fs::write(checkout.join("finish"), []).unwrap();
    let applied = summary_when(&mut other, id, |s| s.pending.is_empty());
    assert_eq!(applied.state, SessionState::Ready);
    let after = pairs([("model", "test/reflect"), ("effort", "high")]);
    assert_eq!(configured(&paths, "chosen"), after);
    assert_eq!(server.stored(id), after);
    assert_eq!(server.field(id, "pending"), "{}");
}

#[test]
fn settings_chosen_without_an_agent_or_before_a_restart_apply_when_one_starts() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let id = server.begin("chosen");
    server.stop(id);
    assert!(matches!(
        configure(&paths, id, "effort", "high"),
        ResponseBody::Error { .. }
    ));
    let accepted = ResponseBody::Accepted;
    assert_eq!(configure(&paths, id, "model", "test/reflect"), accepted);
    assert_eq!(server.stored(id), pairs([("model", "test/fixture")]));
    server.send(id, "wait");
    let reflect = pairs([("model", "test/reflect"), ("effort", "off")]);
    assert_eq!(server.stored(id), reflect);
    assert_eq!(configure(&paths, id, "effort", "medium"), accepted);
    common::received(&paths, "chosen", 2);
    drop(server);

    let server = serve(&paths);
    assert!(common::received(&paths, "chosen", 3)[2].ends_with(CONTINUE));
    let medium = pairs([("model", "test/reflect"), ("effort", "medium")]);
    assert_eq!(server.stored(id), medium);
    let [first, second] = medium;
    // The second agent starts on what the first ran on, then takes the choice it missed.
    assert_eq!(configured(&paths, "chosen"), [first.clone(), first, second]);
}

#[test]
fn a_refused_setting_says_why_to_every_client() {
    let (_dir, paths) = roots();
    let server = serve(&paths);
    let id = server.begin("refuse");
    let mut other = watch(&paths);
    assert_eq!(
        configure(&paths, id, "model", "test/reflect"),
        ResponseBody::Accepted
    );
    let session = summary_when(&mut other, id, |s| s.refused.is_some());
    assert_eq!(session.refused.as_deref(), Some("Model refused"));
    assert_eq!(session.pending, BTreeMap::new());
    let kept = [("model", "test/fixture")];
    assert_eq!(values(&session.settings), kept);
    server.send(id, "next");
}

#[test]
fn a_session_starts_on_what_the_user_chose() {
    let (_dir, paths) = roots();
    let _daemon = common::scripted(&paths, &[]);
    // Only Reflect takes a high effort.
    let settings = [("effort", "high"), ("model", "test/reflect")];
    let mode = ApprovalMode::Manual;
    let start = common::starting(&paths, "chosen", "pi", &settings, mode, "one");
    common::started(request(&paths, start));
    assert_eq!(common::received(&paths, "chosen", 1).len(), 1);
    let session = common::session(&paths, "chosen-1");
    assert_eq!(
        values(&session.settings),
        [("model", "test/reflect"), ("effort", "high")]
    );
    assert_eq!((session.mode, &*session.title), (mode, "one"));
}

#[test]
fn a_session_that_cannot_start_as_chosen_leaves_nothing() {
    let (_dir, paths) = roots();
    let _daemon = common::scripted(&paths, &[]);
    let refused = |checkout: &str, settings: &[(&str, &str)]| {
        let reply = request(&paths, starting(&paths, checkout, settings, "one"));
        let ResponseBody::Error { message } = reply else {
            panic!("started: {reply:?}")
        };
        assert_eq!(common::sessions(&paths), []);
        assert_eq!(received(&paths, checkout), [] as [&str; 0]);
        message
    };
    assert_eq!(
        refused("startup", &[]),
        "Pi exited during startup: Code(1) fixture startup failed"
    );
    assert_eq!(
        refused("other", &[("effort", "high")]),
        "the agent has no setting effort"
    );
    assert_eq!(
        refused("refuse", &[("model", "test/reflect")]),
        "the agent set model to test/fixture, not test/reflect. \
            It offers test/fixture, test/reflect. It refused: Model refused"
    );
    common::break_pi(&paths);
    refused("interpreter", &[]);
}

#[test]
fn a_starting_session_delays_no_other_request_and_is_not_there_until_it_runs() {
    let (_dir, paths) = roots();
    let mut daemon = common::scripted(&paths, &[]);
    let mut client = Client::new(&paths);
    let launched = |count| {
        until("the agent starting", || {
            let launched = fs::read_to_string(paths.state().join("delayed/launched")).ok()?;
            (launched.lines().count() == count).then_some(())
        });
    };
    client.send(1, starting(&paths, "delayed", &[], "one"));
    launched(1);
    client.send(2, RequestBody::ListHarnesses);
    assert!(matches!(client.reply(2), ResponseBody::Harnesses { .. }));
    assert_eq!(common::sessions(&paths), []);
    // One that urd stops while it starts leaves nothing.
    daemon.signal(Signal::TERM);
    daemon.wait();

    let _daemon = common::scripted(&paths, &[]);
    assert_eq!(common::sessions(&paths), []);
    let client = Client::new(&paths);
    client.send(1, starting(&paths, "delayed", &[], "two"));
    launched(2);
    // The session is urd's to start, whether or not the client waits.
    drop(client);
    fs::write(paths.state().join("delayed/start"), []).unwrap();
    until("the prompt arriving", || {
        (received(&paths, "delayed") == ["two"]).then_some(())
    });
    assert_eq!(common::sessions(&paths).len(), 1);
}
