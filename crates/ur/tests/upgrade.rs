//! Live upgrade gate. Only run explicitly, on a Mac with no active user holders.

#![cfg(target_os = "macos")]

#[path = "../../urd/tests/common/mod.rs"]
mod common;
#[path = "upgrade/install.rs"]
mod install;
#[path = "../../urd/tests/common/loopback.rs"]
mod loopback;

use std::fs;
use std::io::ErrorKind;
use std::net::{TcpListener, TcpStream};
use std::panic::{UnwindSafe, catch_unwind, resume_unwind};
use std::path::Path;
use std::process::Command;

use rustix::io::Errno;
use rustix::process::{Signal, kill_process, test_kill_process};
use serde_json::{Value, json};
use ur_hold::{Holder, Status};
use ur_protocol::{
    Item, Outcome, Paths, RequestBody, ResponseBody, SessionInfo, SessionState, Stop, ToolStatus,
};

use common::{Client, HANG, KillHolders, pid, request, until};
use install::Fixture;
use loopback::{FILES, chunk, has};

fn gone(raw: u32) -> bool {
    match test_kill_process(pid(raw)) {
        Ok(()) => false,
        Err(Errno::SRCH) => true,
        Err(e) => panic!("checking pid {raw}: {e}"),
    }
}

/// A session holder's ID, holder PID, Pi PID and build.
type Row = (String, u32, u32, String);

/// Reads every session holder from disk, checking that each holder and its Pi are running.
fn session_holders(paths: &Paths) -> Vec<Row> {
    let listing = ur_hold::list(&paths.holders()).unwrap();
    assert!(listing.starting.is_empty(), "{listing:?}");
    let rows = listing.published.iter().map(|id| {
        let holder = Holder::open(&paths.holders(), id).unwrap();
        assert_eq!(holder.status().unwrap(), Status::Running);
        assert!(
            !gone(holder.pid()) && !gone(holder.child()),
            "dead pair: {id:?}"
        );
        let build = holder.build().to_owned();
        (id.as_str().to_owned(), holder.pid(), holder.child(), build)
    });
    rows.collect()
}

fn snapshot(paths: &Paths, body: RequestBody) -> Vec<ResponseBody> {
    let mut client = Client::new(paths);
    client.send(1, body);
    let mut rows = Vec::new();
    loop {
        match client.reply(1) {
            ResponseBody::SnapshotEnd => return rows,
            row => rows.push(row),
        }
    }
}

fn session(paths: &Paths, id: i64) -> SessionInfo {
    let rows = snapshot(paths, RequestBody::WatchSessions);
    let mut sessions = rows.into_iter().map(|row| match row {
        ResponseBody::Session { session } => session,
        row => panic!("unexpected session row: {row:?}"),
    });
    sessions
        .find(|session| session.id == id)
        .unwrap_or_else(|| panic!("no session {id}"))
}

fn items(paths: &Paths, session: i64) -> Vec<Item> {
    let rows = snapshot(paths, RequestBody::OpenConversation { session });
    let items = rows.into_iter().enumerate().map(|(index, row)| {
        let ResponseBody::Item { position, item } = row else {
            panic!("unexpected item row: {row:?}")
        };
        assert_eq!(position, index);
        item
    });
    items.collect()
}

fn wait_for(paths: &Paths, id: i64, state: &SessionState) -> SessionInfo {
    until(&format!("waiting for session {id} to be {state:?}"), || {
        Some(session(paths, id)).filter(|session| session.state == *state)
    })
}

fn accept(listener: &TcpListener) -> (TcpStream, Value) {
    let mut stream = until("waiting for a provider request", || {
        match listener.accept() {
            Ok((stream, _)) => Some(stream),
            Err(e) if e.kind() == ErrorKind::WouldBlock => None,
            Err(e) => panic!("{e}"),
        }
    });
    let body = loopback::request(&mut stream);
    (stream, body)
}

/// Sends `text` and returns the provider request it causes.
fn prompt(paths: &Paths, listener: &TcpListener, session: i64, text: &str) -> (TcpStream, Value) {
    let send = RequestBody::Send {
        session,
        text: text.into(),
    };
    assert_eq!(request(paths, send), ResponseBody::Accepted);
    let (stream, body) = accept(listener);
    let last = body["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(last["role"], "user");
    assert_eq!(last["content"][0]["text"], text);
    (stream, body)
}

/// Has the session read `path` and returns the open request that carries its contents.
fn read(
    paths: &Paths,
    listener: &TcpListener,
    session: i64,
    (path, contents): (&str, &str),
) -> TcpStream {
    let (mut stream, first) = prompt(paths, listener, session, &format!("Read {path}."));
    assert!(!first.to_string().contains(contents));
    let call = json!({"index":0, "id":"call_0", "type":"function",
        "function":{"name":"read", "arguments":json!({"path":path}).to_string()}});
    chunk(&mut stream, &json!({"tool_calls":[call]}), None);
    chunk(&mut stream, &json!({}), Some("tool_calls"));
    let (stream, second) = accept(listener);
    let messages = second["messages"].as_array().unwrap();
    let results: Vec<_> = messages.iter().filter(|m| m["role"] == "tool").collect();
    assert_eq!(results.len(), 1, "{second}");
    assert_eq!(results[0]["content"], contents);
    stream
}

fn text(value: &str, complete: bool) -> Item {
    Item::Text {
        text: value.into(),
        thinking: false,
        complete,
    }
}

fn read_items((path, contents): (&str, &str), answer: &str) -> Vec<Item> {
    vec![
        Item::User(format!("Read {path}.")),
        Item::Tool {
            name: "read".into(),
            arguments: json!({"path":path}),
            status: ToolStatus::Succeeded,
            result: vec![json!({"type":"text", "text":contents})],
        },
        text(answer, true),
        Item::Outcome(Outcome::Completed),
    ]
}

/// Configures the agent's Pi environment for a new loopback provider and checks
/// that Pi runs in it before anything is installed.
fn provider(pi: &Path, agent: &Path) -> TcpListener {
    fs::create_dir(pi).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    loopback::configure(pi, agent, &listener);
    let mut version = Command::new("pi");
    version
        .arg("--version")
        .env_clear()
        .envs(loopback::environment(pi));
    assert!(version.status().unwrap().success(), "{version:?}");
    listener
}

/// Two Pi sessions, one paused mid-answer, survive an upgrade and continue on it.
fn pi_handoff(fixture: &Fixture) {
    let paths = &fixture.paths;
    let pi = fixture.pi.as_deref().unwrap();
    let listener = provider(pi, &paths.data().join("pi"));
    let seed = fixture.first_install();
    // Build before any answer waits on the upgrade.
    let next_build = fixture.build();
    let project = pi.join("project").display().to_string();
    let start = || {
        let (directory, harness) = (project.clone(), "pi".into());
        let reply = request(paths, RequestBody::StartSession { directory, harness });
        let ResponseBody::SessionStarted { session } = reply else {
            panic!("start failed: {reply:?}")
        };
        session
    };
    // The new window opens on the latest session, so A, which pauses, starts last.
    let [b, a] = [(); 2].map(|()| start());
    let mut paused = read(paths, &listener, a, FILES[0]);
    let mut finishing = read(paths, &listener, b, FILES[1]);
    let model = Some(("loopback".into(), "fixture".into(), "off".into()));
    assert!([a, b].iter().all(|&id| session(paths, id).model == model));
    chunk(&mut paused, &json!({"content":"Partial"}), None);
    let partial = until("waiting for the visible fragment", || {
        let items = items(paths, a);
        (items.last() == Some(&text("Partial", false))).then_some(items)
    });
    let working = session(paths, a).state;
    assert!(
        matches!(working, SessionState::Working { .. }),
        "{working:?}"
    );
    let holders = session_holders(paths);
    assert_eq!(holders.len(), 2, "{holders:?}");
    assert!(
        holders.iter().all(|row| row.3 == seed.urd.build),
        "{holders:?}"
    );

    kill_process(pid(seed.client.pid), Signal::TERM).unwrap();
    until("waiting for the window to quit", || {
        gone(seed.client.pid).then_some(())
    });
    chunk(
        &mut finishing,
        &json!({"content":"White oak."}),
        Some("stop"),
    );
    wait_for(paths, b, &SessionState::Ready);
    let finished = read_items(FILES[1], "White oak.");
    assert_eq!(items(paths, b), finished);
    let stop = RequestBody::StopSession { session: b };
    assert_eq!(request(paths, stop), ResponseBody::Accepted);
    wait_for(paths, b, &SessionState::Stopped(Stop::User));
    let holders = session_holders(paths);
    assert_eq!(holders.len(), 1, "{holders:?}");

    let next = fixture.place(&next_build).replaces(&seed);
    assert_ne!(next.urd.build, seed.urd.build, "reused release ID");
    assert_eq!(session_holders(paths), holders);
    assert_eq!(session(paths, a).state, working);
    assert_eq!(items(paths, a), partial);
    assert_eq!(session(paths, b).state, SessionState::Stopped(Stop::User));
    assert_eq!(items(paths, b), finished);

    chunk(&mut paused, &json!({"content":" rest."}), Some("stop"));
    wait_for(paths, a, &SessionState::Ready);
    let mut expected = read_items(FILES[0], "Partial rest.");
    assert_eq!(items(paths, a), expected);
    let follow = "And then?";
    let (mut stream, body) = prompt(paths, &listener, a, follow);
    let context = has(&body, "assistant", "Partial rest.") && has(&body, "tool", FILES[0].1);
    assert!(context, "{body}");
    chunk(&mut stream, &json!({"content":"Done."}), Some("stop"));
    wait_for(paths, a, &SessionState::Ready);
    expected.extend([
        Item::User(follow.into()),
        text("Done.", true),
        Item::Outcome(Outcome::Completed),
    ]);
    assert_eq!(items(paths, a), expected);

    let (mut stream, body) = prompt(paths, &listener, b, follow);
    let context = has(&body, "assistant", "White oak.") && has(&body, "tool", FILES[1].1);
    assert!(context, "{body}");
    chunk(&mut stream, &json!({"content":"Done."}), Some("stop"));
    wait_for(paths, b, &SessionState::Ready);

    let c = start();
    let (mut stream, _) = prompt(paths, &listener, c, "Hello.");
    chunk(&mut stream, &json!({"content":"Hi."}), Some("stop"));
    wait_for(paths, c, &SessionState::Ready);
    let rows = session_holders(paths);
    let fresh: Vec<_> = rows.iter().filter(|row| !holders.contains(row)).collect();
    assert_eq!(fresh.len(), 2, "{rows:?}");
    assert!(fresh.iter().all(|row| row.3 == next.urd.build), "{rows:?}");

    for session in [a, b, c] {
        let stop = RequestBody::StopSession { session };
        assert_eq!(request(paths, stop), ResponseBody::Accepted);
        wait_for(paths, session, &SessionState::Stopped(Stop::User));
    }
    until("waiting for the holders and Pi to exit", || {
        let empty = paths.holders().read_dir().unwrap().next().is_none();
        let exited = rows.iter().all(|row| gone(row.1) && gone(row.2));
        (empty && exited).then_some(())
    });
    next.recheck(paths);
}

fn run(pi: bool, scenario: impl FnOnce(&Fixture) + UnwindSafe) {
    let fixture = Fixture::prepare(pi);
    let result = catch_unwind(|| {
        let _fallback = KillHolders(fixture.paths.holders());
        scenario(&fixture);
    });
    if result.is_err() {
        // A failed launchctl probe must not preempt restoration.
        let _ = catch_unwind(Fixture::diagnose);
    }
    if let Err(error) = catch_unwind(|| fixture.restore()) {
        fixture.retain();
        resume_unwind(error);
    }
    result.unwrap_or_else(|error| resume_unwind(error));
}

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-upgrade"]
fn launchd_restarts_a_killed_urd() {
    run(false, |fixture| {
        fixture.relaunch(&fixture.first_install());
    });
}

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-pi-upgrade"]
fn installed_upgrade_keeps_pi_sessions() {
    run(true, pi_handoff);
}
