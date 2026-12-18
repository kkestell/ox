//! Live upgrade gate. Only run explicitly, on a Mac with no active user holders.

#![cfg(target_os = "macos")]

#[path = "../../urd/tests/common/mod.rs"]
mod common;
#[path = "upgrade/install.rs"]
mod install;
#[path = "../../urd/tests/common/loopback.rs"]
mod loopback;

use std::ffi::OsStr;
use std::fs;
use std::io::{ErrorKind, Write};
use std::net::{TcpListener, TcpStream};
use std::panic::{UnwindSafe, catch_unwind, resume_unwind};
use std::path::Path;
use std::process::Command;

use rustix::io::Errno;
use rustix::process::{Signal, getpgid, kill_process, test_kill_process};
use serde_json::{Value, json};
use ur_hold::{Holder, Status};
use ur_protocol::{
    ChildExit, End, HolderInfo, HolderStatus, Item, Outcome, Paths, RequestBody, ResponseBody,
    SessionInfo, SessionState, ToolStatus,
};

use common::{
    Client, HANG, KillHolders, assert_exit, assert_same_processes, change, find, pid, request,
    until, watch,
};
use install::{Fixture, Installation, assert_mapped};
use loopback::{FILES, chunk};

#[derive(Clone, Copy)]
enum Seed {
    Ordinary,
    WithoutSetsid,
}

fn gone(raw: u32) -> bool {
    match test_kill_process(pid(raw)) {
        Ok(()) => false,
        Err(Errno::SRCH) => true,
        Err(e) => panic!("checking pid {raw}: {e}"),
    }
}

fn assert_running(paths: &Paths, row: &HolderInfo, original: &HolderInfo) -> Holder {
    assert_same_processes(row, original);
    assert_eq!(row.status, HolderStatus::Running);
    let holder = Holder::open(&paths.holders(), &row.id.parse().unwrap()).unwrap();
    assert_eq!(holder.pid(), row.pid);
    assert_eq!(holder.child(), row.child);
    assert_eq!(holder.build(), row.build);
    assert_eq!(holder.status().unwrap(), Status::Running);
    assert!(!gone(row.pid) && !gone(row.child), "dead pair: {row:?}");
    holder
}

fn start_ticker(paths: &Paths, build: &Installation, watcher: &mut Client) -> HolderInfo {
    let mut client = Client::new(paths);
    assert_eq!(client.welcome, build.urd);
    let holder = client.start_holder("100");
    assert_eq!(holder.build, build.urd.build);
    assert_running(paths, &change(watcher), &holder);
    assert_mapped(holder.pid, "ur-hold");
    assert_mapped(holder.child, "ur-ticker");
    println!("started {holder:?}");
    holder
}

fn assert_ended(paths: &Paths, row: &HolderInfo, original: &HolderInfo, exit: ChildExit) {
    assert_same_processes(row, original);
    assert_exit(row, exit);
    until("waiting for an ended holder and child to exit", || {
        (gone(row.pid) && gone(row.child)).then_some(())
    });
    assert!(!paths.holders().join(&row.id).try_exists().unwrap());
    println!("ended {row:?}");
}

fn stop_ticker(paths: &Paths, watcher: &mut Client, original: &HolderInfo) {
    let mut client = Client::new(paths);
    assert_eq!(client.welcome, watcher.welcome);
    client.stop_holder(&original.id);
    assert_ended(paths, &change(watcher), original, ChildExit::Signal(15));
}

fn handoff(fixture: &Fixture, seed_kind: Seed) {
    let paths = &fixture.paths;
    let faulty = matches!(seed_kind, Seed::WithoutSetsid);
    let seed = fixture.first_install(faulty.then_some(OsStr::new("--cfg ur_skip_setsid")));
    let (mut watcher, rows) = watch(paths);
    assert_eq!(watcher.welcome, seed.urd);
    assert_eq!(rows, []);
    let originals = [(); 2].map(|()| start_ticker(paths, &seed, &mut watcher));
    let processes = originals.each_ref().map(|o| [o.pid, o.child]);
    if faulty {
        let daemon_group = getpgid(Some(pid(seed.urd.pid))).unwrap();
        for &raw in processes.iter().flatten() {
            assert_eq!(
                getpgid(Some(pid(raw))).unwrap(),
                daemon_group,
                "faulty seed process {raw} left the daemon's group"
            );
        }
    }
    seed.recheck(paths);

    let next = fixture.install(None).replaces(&seed);
    assert_ne!(next.urd.build, seed.urd.build, "reused release ID");
    if faulty {
        // Allow launchd to finish ending the group. Prove loss before writing
        // input or letting fallback cleanup kill any surviving process.
        until(
            "waiting for the upgrade to end the faulty seed's holders and children",
            || {
                processes
                    .iter()
                    .flatten()
                    .all(|&raw| gone(raw))
                    .then_some(())
            },
        );
        return;
    }
    assert!(
        processes.iter().flatten().all(|&raw| !gone(raw)),
        "the upgrade ended an original holder or child: {originals:?}"
    );
    let (mut watcher, rows) = watch(paths);
    assert_eq!(watcher.welcome, next.urd);
    assert_eq!(rows.len(), 2, "{rows:?}");
    let [probed, stopped] = &originals;
    let holder = assert_running(paths, find(&rows, &probed.id), probed);
    assert_running(paths, find(&rows, &stopped.id), stopped);
    holder.input().unwrap().write_all(b"exit 7\n").unwrap();
    assert_ended(paths, &change(&mut watcher), probed, ChildExit::Code(7));
    stop_ticker(paths, &mut watcher, stopped);

    let fresh = start_ticker(paths, &next, &mut watcher);
    stop_ticker(paths, &mut watcher, &fresh);
    assert!(paths.holders().read_dir().unwrap().next().is_none());
    next.recheck(paths);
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
fn provider(pi: &Path) -> TcpListener {
    fs::create_dir(pi).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    loopback::configure(pi, &listener);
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
    let listener = provider(pi);
    let seed = fixture.first_install(None);
    // Build before any answer waits on the upgrade.
    let next_build = fixture.build();
    let project = pi.join("project").display().to_string();
    let start = || {
        let directory = project.clone();
        let reply = request(paths, RequestBody::StartSession { directory });
        let ResponseBody::SessionStarted { session } = reply else {
            panic!("start failed: {reply:?}")
        };
        let ready = wait_for(paths, session, &SessionState::Ready);
        let model = ("loopback".into(), "fixture".into(), "off".into());
        assert_eq!(ready.model, Some(model));
        session
    };
    // The new window opens on the latest session, so A, which pauses, starts last.
    let [b, a] = [(); 2].map(|()| start());
    let mut paused = read(paths, &listener, a, FILES[0]);
    let mut finishing = read(paths, &listener, b, FILES[1]);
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

    let next = fixture.place(&next_build).replaces(&seed);
    assert_ne!(next.urd.build, seed.urd.build, "reused release ID");
    assert_eq!(session_holders(paths), holders);
    assert_eq!(session(paths, a).state, working);
    assert_eq!(items(paths, a), partial);
    assert_eq!(session(paths, b).state, SessionState::Ready);
    assert_eq!(items(paths, b), finished);

    chunk(&mut paused, &json!({"content":" rest."}), Some("stop"));
    wait_for(paths, a, &SessionState::Ready);
    let mut expected = read_items(FILES[0], "Partial rest.");
    assert_eq!(items(paths, a), expected);
    let follow = "And then?";
    let (mut stream, body) = prompt(paths, &listener, a, follow);
    let messages = body["messages"].as_array().unwrap();
    let has = |role, content| {
        messages
            .iter()
            .any(|m| m["role"] == role && m["content"] == content)
    };
    assert!(
        has("assistant", "Partial rest.") && has("tool", FILES[0].1),
        "{body}"
    );
    chunk(&mut stream, &json!({"content":"Done."}), Some("stop"));
    wait_for(paths, a, &SessionState::Ready);
    expected.extend([
        Item::User(follow.into()),
        text("Done.", true),
        Item::Outcome(Outcome::Completed),
    ]);
    assert_eq!(items(paths, a), expected);

    let c = start();
    let rows = session_holders(paths);
    let fresh: Vec<_> = rows.iter().filter(|row| !holders.contains(row)).collect();
    assert_eq!(fresh.len(), 1, "{rows:?}");
    assert_eq!(fresh[0].3, next.urd.build);
    let (mut stream, _) = prompt(paths, &listener, c, "Hello.");
    chunk(&mut stream, &json!({"content":"Hi."}), Some("stop"));
    wait_for(paths, c, &SessionState::Ready);

    for session in [a, b, c] {
        let end = RequestBody::EndSession { session };
        assert_eq!(request(paths, end), ResponseBody::Accepted);
        wait_for(paths, session, &SessionState::Ended(End::User));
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
fn installed_upgrade_keeps_running_holders() {
    run(false, |fixture| handoff(fixture, Seed::Ordinary));
}

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-upgrade"]
fn launchd_restarts_a_killed_urd() {
    run(false, |fixture| {
        fixture.relaunch(&fixture.first_install(None));
    });
}

#[test]
#[ignore = "installs a deliberately broken seed; run make test-skip-setsid"]
fn upgrade_detects_holders_without_setsid() {
    run(false, |fixture| handoff(fixture, Seed::WithoutSetsid));
}

#[test]
#[ignore = "replaces the installed Ur.app and login agent; run make test-pi-upgrade"]
fn installed_upgrade_keeps_pi_sessions() {
    run(true, pi_handoff);
}
