//! Exercise the daemon as a separate process with private state and data roots.

use std::fs;
use std::io::{self, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::ExitStatusExt;
use std::time::Instant;

use rustix::process::Signal;
use ur_protocol::{
    ClientInfo, Connection, HANDOFF, Hello, HelloReply, MAX_LINE, PROTOCOL, Paths, Request,
    RequestBody, ResponseBody, Welcome, read_message, write_message,
};

mod common;
use common::{Client, Daemon, HANG, TIMER, connect, raw, request, roots, until};

fn list(connection: &mut Connection) -> Vec<ClientInfo> {
    connection
        .send(&Request {
            id: 9,
            body: RequestBody::ListClients,
        })
        .unwrap();
    let response = connection.receive().unwrap().unwrap();
    assert_eq!(response.id, 9);
    let ResponseBody::Clients { clients } = response.body else {
        panic!("expected client list")
    };
    clients
}

fn client(name: &str) -> ClientInfo {
    ClientInfo {
        name: name.to_owned(),
        build: format!("build-{name}"),
        pid: std::process::id(),
    }
}

#[test]
fn handshake_reports_protocol_build_and_pid() {
    let (_dir, paths) = roots();
    for dir in [paths.state(), paths.data()] {
        fs::create_dir(dir).unwrap();
        fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let mut daemon = Daemon::start(&paths);
    let connection = daemon.connect(&paths);
    assert_eq!(
        connection.urd(),
        &Welcome {
            protocol: PROTOCOL,
            build: "dev".into(),
            pid: daemon.pid()
        }
    );
    for dir in [paths.state(), paths.data()] {
        let mode = fs::metadata(dir).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}

#[test]
fn rejects_the_retired_stand_in_commands() {
    let (root, _) = roots();
    let dir = root.path().join("absent");
    for args in [&["stand-in"][..], &["stand-in", "--stay"]] {
        let result = std::process::Command::new(common::urd())
            .args(args)
            .arg(&dir)
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(2));
        assert_eq!(
            result.stderr,
            b"usage: urd [--lock-wait <milliseconds>] [--segment-size <bytes>] [--park-after <milliseconds>] | urd --check-database <path>\n"
        );
        assert!(!dir.try_exists().unwrap());
    }
}

fn reply(reader: &mut BufReader<UnixStream>) -> Option<HelloReply> {
    read_message(reader).expect("test hung or failed reading a handshake reply")
}

fn refusal(paths: &Paths, line: &[u8]) -> String {
    let mut reader = raw(paths);
    reader.get_ref().write_all(line).unwrap();
    let Some(HelloReply::Error { message }) = reply(&mut reader) else {
        panic!("expected a handshake refusal");
    };
    assert_eq!(reply(&mut reader), None);
    message
}

#[test]
fn only_an_installer_may_prepare_across_protocols() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    let mut connection = daemon.connect(&paths);
    let mismatch =
        |protocol| format!("client speaks protocol {protocol}, urd speaks protocol {PROTOCOL}");
    for protocol in [PROTOCOL - 1, PROTOCOL + 1] {
        let hello = Hello {
            protocol,
            name: "other".into(),
            build: "test".into(),
            pid: 123,
        };
        let mut line = Vec::new();
        write_message(&mut line, &hello).unwrap();
        assert_eq!(refusal(&paths, &line), mismatch(protocol));
    }
    assert!(refusal(&paths, b"not json\n").starts_with("invalid hello: "));
    // A parser diagnostic quoting the invalid PID must still fit in a refusal.
    let malformed = format!("{{\"pid\":\"{}\"}}\n", "x".repeat(MAX_LINE - 16));
    assert!(refusal(&paths, malformed.as_bytes()).starts_with("invalid hello: "));
    assert_eq!(list(&mut connection), [client("a")]);

    for protocol in [PROTOCOL - 1, PROTOCOL + 1] {
        let mut installer = Client::hello(&paths, "ur-install", protocol);
        assert_eq!(installer.welcome.protocol, PROTOCOL);
        installer.send(1, RequestBody::ListClients);
        assert_eq!(
            installer.reply(1),
            ResponseBody::Error {
                message: mismatch(protocol)
            }
        );
        // With no sessions, any handoff format is compatible.
        installer.send(
            2,
            RequestBody::Prepare {
                format: HANDOFF + 1,
            },
        );
        assert_eq!(installer.reply(2), ResponseBody::Accepted);
        drop(installer);
        until(
            "resuming commands after the installer leaves",
            || match request(&paths, RequestBody::ListClients) {
                ResponseBody::Clients { .. } => Some(()),
                ResponseBody::Error { message }
                    if message == "installation in progress; try again" =>
                {
                    None
                }
                reply => panic!("unexpected ListClients reply: {reply:?}"),
            },
        );
    }
}

#[test]
fn malformed_request_drops_only_its_sender() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    let mut connection = daemon.connect(&paths);
    let mut reader = raw(&paths);
    write_message(
        reader.get_ref(),
        &Hello {
            protocol: PROTOCOL,
            name: "bad".into(),
            build: "test".into(),
            pid: 123,
        },
    )
    .unwrap();
    assert!(matches!(reply(&mut reader), Some(HelloReply::Welcome(_))));
    reader
        .get_ref()
        .write_all(b"{\"id\":7,\"type\":\"bad\\nrequest\"}\n")
        .unwrap();
    assert_eq!(reply(&mut reader), None);
    assert_eq!(list(&mut connection), [client("a")]);
    let log = fs::read_to_string(paths.log()).unwrap();
    assert!(log.contains("dropping a client:"));
    assert_eq!(
        log.lines().count(),
        2,
        "expected serving and one diagnostic: {log}"
    );
}

#[test]
fn client_list_shows_each_connected_client() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    let mut a = daemon.connect(&paths);
    let b = connect(&paths, "b").expect("test hung or failed connecting client b");
    assert_eq!(list(&mut a), [client("a"), client("b")]);
    drop(b);
    until("waiting for client b to be removed", || {
        (list(&mut a) == [client("a")]).then_some(())
    });
}

#[test]
fn second_urd_takes_over_when_the_first_exits() {
    let (_dir, paths) = roots();
    let mut first = Daemon::start(&paths);
    let mut a = first.connect(&paths);
    let mut second = Daemon::start_with_lock_wait(&paths, HANG);
    let waiting = format!(" {}: waiting for the daemon lock", second.pid());
    until("second urd did not reach the lock", || {
        assert_eq!(second.0.try_wait().unwrap(), None);
        let log = fs::read_to_string(paths.log()).unwrap();
        log.lines()
            .any(|line| line.ends_with(&waiting))
            .then_some(())
    });
    assert_eq!(list(&mut a), [client("a")]);
    let probe = connect(&paths, "probe").expect("test hung or failed probing the first urd");
    assert_eq!(probe.urd().pid, first.pid());
    assert_eq!(second.0.try_wait().unwrap(), None);
    first.signal(Signal::TERM);
    assert_eq!(first.wait().code(), Some(0));
    second.connect(&paths);
}

#[test]
fn second_urd_gives_up_when_the_lock_stays_held() {
    let (_dir, paths) = roots();
    let mut first = Daemon::start(&paths);
    first.connect(&paths);
    let start = Instant::now();
    let mut second = Daemon::start_with_lock_wait(&paths, TIMER);
    assert_eq!(second.wait().code(), Some(1));
    assert!(start.elapsed() >= TIMER);
    let error = format!(" {}: another urd holds the daemon lock", second.pid());
    let log = fs::read_to_string(paths.log()).unwrap();
    assert!(log.lines().any(|line| line.ends_with(&error)), "{log}");
    let connection = connect(&paths, "probe").expect("test hung or failed probing the first urd");
    assert_eq!(connection.urd().pid, first.pid());
}

#[test]
fn urd_serves_over_a_socket_left_by_a_killed_urd() {
    let (_dir, paths) = roots();
    let mut first = Daemon::start(&paths);
    first.connect(&paths);
    first.signal(Signal::KILL);
    assert_eq!(first.wait().signal(), Some(libc::SIGKILL));
    assert_eq!(
        UnixStream::connect(paths.socket()).unwrap_err().kind(),
        io::ErrorKind::ConnectionRefused
    );
    drop(UnixListener::bind(paths.state().join("urd.sock.new")).unwrap());
    let mut second = Daemon::start(&paths);
    second.connect(&paths);
}

#[test]
fn urd_exits_with_status_0_on_sigterm_and_sigint() {
    let (_dir, paths) = roots();
    for signal in [Signal::TERM, Signal::INT] {
        let mut daemon = Daemon::start(&paths);
        let mut idle = daemon.connect(&paths);
        daemon.signal(signal);
        assert_eq!(daemon.wait().code(), Some(0));
        assert_eq!(idle.receive().unwrap(), None);
    }
}
