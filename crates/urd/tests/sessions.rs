//! Exercise session commands through a real daemon, holders and scripted Pi.

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Barrier;
use std::thread;

use rusqlite::Connection;
use serde_json::{Value, json};
use ur_protocol::{Paths, RequestBody, ResponseBody};

use common::{Client, Daemon, KillHolders, roots, until, urd};

struct Server<'a> {
    paths: &'a Paths,
    db: Connection,
    _daemon: Daemon,
}

fn serve(paths: &Paths) -> Server<'_> {
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/pi");
    fs::create_dir_all(paths.state()).unwrap();
    let pi = paths.state().join("pi");
    if !pi.exists() {
        fs::copy(fixtures.join("pi"), pi).unwrap();
    }
    let mut daemon = Daemon(
        Command::new(urd())
            .env_clear()
            .env("HOME", paths.state())
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .env("PATH", paths.state())
            .env("PI_RECORDING", fixtures.join("1.10.0.jsonl"))
            .spawn()
            .unwrap(),
    );
    daemon.connect(paths);
    Server {
        paths,
        db: Connection::open(paths.database()).unwrap(),
        _daemon: daemon,
    }
}

fn request(paths: &Paths, body: RequestBody) -> ResponseBody {
    let mut client = Client::new(paths);
    client.send(1, body);
    client.reply(1)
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
