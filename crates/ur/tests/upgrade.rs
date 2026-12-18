//! Live upgrade gate. Only run explicitly: it stops the agents of the installed Ur.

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
use rustix::process::test_kill_process;
use serde_json::{Value, json};
use ur_protocol::{
    Item, Outcome, Paths, RequestBody, ResponseBody, SessionInfo, SessionState, Stop, ToolStatus,
};

use common::{Client, HANG, pid, request, until};
use install::Fixture;
use loopback::{FILES, chunk, has};

fn gone(raw: u32) -> bool {
    match test_kill_process(pid(raw)) {
        Ok(()) => false,
        Err(Errno::SRCH) => true,
        Err(e) => panic!("checking pid {raw}: {e}"),
    }
}

const CONTINUE: &str = "Ur restarted during your work. Continue where you left off.";

/// The agents `urd` runs.
fn agents(urd: u32) -> Vec<u32> {
    let output = Command::new("/usr/bin/pgrep")
        .args(["-P", &urd.to_string()])
        .output()
        .unwrap();
    let pids = String::from_utf8(output.stdout).unwrap();
    pids.lines().map(|line| line.parse().unwrap()).collect()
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
    assert_eq!(body["model"], "fixture");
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

/// An upgrade stops Pi mid-answer and at rest. The interrupted session continues on its own;
/// the one at rest resumes its context on the next message.
fn pi_upgrade(fixture: &Fixture) {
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
    let [a, b] = [(); 2].map(|()| start());
    let mut paused = read(paths, &listener, a, FILES[0]);
    let mut finishing = read(paths, &listener, b, FILES[1]);
    chunk(&mut paused, &json!({"content":"Partial"}), None);
    until("waiting for the visible fragment", || {
        (items(paths, a).last() == Some(&text("Partial", false))).then_some(())
    });
    chunk(
        &mut finishing,
        &json!({"content":"White oak."}),
        Some("stop"),
    );
    wait_for(paths, b, &SessionState::Ready);
    let running = agents(seed.urd.pid);
    assert_eq!(running.len(), 2, "{running:?}");

    let next = fixture.place(&next_build).replaces(&seed);
    assert_ne!(next.urd.build, seed.urd.build, "reused release ID");
    until("waiting for Pi to exit", || {
        running.iter().all(|&pid| gone(pid)).then_some(())
    });
    let (mut stream, body) = accept(&listener);
    let last = body["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(last["content"][0]["text"], CONTINUE);
    assert!(has(&body, "tool", FILES[0].1), "{body}");
    chunk(&mut stream, &json!({"content":"Done."}), Some("stop"));
    wait_for(paths, a, &SessionState::Ready);
    // Text still streaming was never saved.
    let mut continued = read_items(FILES[0], "Partial");
    continued.splice(
        2..,
        [
            Item::Outcome(Outcome::Interrupted),
            Item::User(CONTINUE.into()),
            text("Done.", true),
            Item::Outcome(Outcome::Completed),
        ],
    );
    assert_eq!(items(paths, a), continued);
    let interrupted = SessionState::Stopped(Stop::Interrupted);
    assert_eq!(session(paths, b).state, interrupted);
    assert_eq!(items(paths, b), read_items(FILES[1], "White oak."));

    let follow = "And then?";
    let (mut stream, body) = prompt(paths, &listener, b, follow);
    let context = has(&body, "assistant", "White oak.") && has(&body, "tool", FILES[1].1);
    assert!(context, "{body}");
    chunk(&mut stream, &json!({"content":"Done."}), Some("stop"));
    wait_for(paths, b, &SessionState::Ready);
    for session in [a, b] {
        let stop = RequestBody::StopSession { session };
        assert_eq!(request(paths, stop), ResponseBody::Accepted);
        wait_for(paths, session, &SessionState::Stopped(Stop::User));
    }
}

fn run(pi: bool, scenario: impl FnOnce(&Fixture) + UnwindSafe) {
    let fixture = Fixture::prepare(pi);
    let result = catch_unwind(|| scenario(&fixture));
    fixture.restore();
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
fn installed_upgrade_continues_pi_work() {
    run(true, pi_upgrade);
}
