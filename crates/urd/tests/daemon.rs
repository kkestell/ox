//! Exercise the daemon as a separate process with private state and data roots.

use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::ExitStatusExt;

use rustix::process::Signal;
use ur_protocol::{Connection, Request, RequestBody, Response, ResponseBody, read_message};

mod common;
use common::{Daemon, raw, roots, until};

/// Checks that `connection` still gets answers.
fn answers(connection: &mut Connection) {
    let body = RequestBody::ListHarnesses;
    connection.send(&Request { id: 9, body }).unwrap();
    let response = connection.receive().unwrap().unwrap();
    assert_eq!(response.id, 9);
    assert!(matches!(response.body, ResponseBody::Harnesses { .. }));
}

#[test]
fn only_the_user_can_open_urds_directories() {
    let (_dir, paths) = roots();
    for dir in [paths.state(), paths.data()] {
        fs::create_dir(dir).unwrap();
        fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    for dir in [paths.state(), paths.data()] {
        let mode = fs::metadata(dir).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}

#[test]
fn a_malformed_request_drops_only_its_sender() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    let mut connection = daemon.connect(&paths);
    let mut reader = raw(&paths);
    reader
        .get_ref()
        .write_all(b"{\"id\":7,\"type\":\"bad\\nrequest\"}\n")
        .unwrap();
    let reply = read_message::<Response>(&mut reader).expect("test hung or failed reading");
    assert_eq!(reply, None);
    answers(&mut connection);
    let log = fs::read_to_string(paths.log()).unwrap();
    assert!(log.contains("dropping a client:"), "{log}");
}

#[test]
fn second_urd_takes_over_when_the_first_exits() {
    let (_dir, paths) = roots();
    let mut first = Daemon::start(&paths);
    let mut a = first.connect(&paths);
    let mut second = Daemon::start(&paths);
    let waiting = format!(" {}: waiting for the daemon lock", second.pid());
    until("second urd did not reach the lock", || {
        assert_eq!(second.0.try_wait().unwrap(), None);
        let log = fs::read_to_string(paths.log()).unwrap();
        log.lines()
            .any(|line| line.ends_with(&waiting))
            .then_some(())
    });
    answers(&mut a);
    answers(&mut first.connect(&paths));
    assert!(!second.serves(&paths));
    assert_eq!(second.0.try_wait().unwrap(), None);
    first.signal(Signal::TERM);
    assert_eq!(first.wait().code(), Some(0));
    second.connect(&paths);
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
