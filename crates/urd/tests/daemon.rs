//! Exercise the daemon as a separate process with private state and data roots.

use std::fs;
use std::io::{self, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, Command, ExitStatus};
use std::thread;
use std::time::{Duration, Instant};

use rustix::process::{Pid, Signal, kill_process};
use tempfile::TempDir;
use ur_protocol::{
    ClientInfo, Connection, Hello, HelloReply, MAX_LINE, PROTOCOL, Paths, Request, RequestBody,
    ResponseBody, Welcome, read_message, write_message,
};

const HANG: Duration = Duration::from_secs(60);
const TIMER: Duration = Duration::from_millis(200);

fn until<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + HANG;
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(Instant::now() < deadline, "test hung: {what}");
        thread::sleep(Duration::from_millis(10));
    }
}

fn roots() -> (TempDir, Paths) {
    let dir = tempfile::Builder::new()
        .prefix("ur-")
        .tempdir_in("/tmp")
        .unwrap();
    let paths = Paths::new(dir.path().join("state"), dir.path().join("data"));
    (dir, paths)
}

fn connect(paths: &Paths, name: &str) -> io::Result<Connection> {
    Connection::connect_with_timeout(paths.socket(), name, &format!("build-{name}"), HANG)
}

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Daemon {
    fn command(paths: &Paths) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_urd"));
        command
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data());
        command
    }

    fn start(paths: &Paths) -> Self {
        Self(Self::command(paths).spawn().unwrap())
    }

    fn start_with_lock_wait(paths: &Paths, wait: Duration) -> Self {
        Self(
            Self::command(paths)
                .arg("--lock-wait")
                .arg(wait.as_millis().to_string())
                .spawn()
                .unwrap(),
        )
    }

    fn pid(&self) -> u32 {
        self.0.id()
    }

    fn connect(&mut self, paths: &Paths) -> Connection {
        until(&format!("waiting for urd {} to serve", self.pid()), || {
            assert_eq!(
                self.0.try_wait().unwrap(),
                None,
                "urd exited before serving"
            );
            connect(paths, "a")
                .ok()
                .filter(|c| c.urd().pid == self.pid())
        })
    }

    fn signal(&self, signal: Signal) {
        let pid = Pid::from_raw(i32::try_from(self.pid()).unwrap()).unwrap();
        kill_process(pid, signal).unwrap();
    }

    fn wait(&mut self) -> ExitStatus {
        until(&format!("waiting for urd {} to exit", self.pid()), || {
            self.0.try_wait().unwrap()
        })
    }
}

fn list(connection: &mut Connection) -> Vec<ClientInfo> {
    connection
        .send(&Request {
            id: 9,
            body: RequestBody::ListClients,
        })
        .unwrap();
    let response = connection.receive().unwrap().unwrap();
    assert_eq!(response.id, 9);
    let ResponseBody::Clients { clients } = response.body;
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
    fs::create_dir(paths.state()).unwrap();
    fs::set_permissions(paths.state(), fs::Permissions::from_mode(0o755)).unwrap();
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
    let mode = fs::metadata(paths.state()).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
    assert!(!paths.state().join("spike").exists());
}

fn raw(paths: &Paths) -> BufReader<UnixStream> {
    let stream = UnixStream::connect(paths.socket()).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    BufReader::new(stream)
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
fn client_with_another_protocol_version_is_refused() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    let mut connection = daemon.connect(&paths);
    let hello = Hello {
        protocol: PROTOCOL + 1,
        name: "future".into(),
        build: "test".into(),
        pid: 123,
    };
    let mut line = Vec::new();
    write_message(&mut line, &hello).unwrap();
    assert_eq!(
        refusal(&paths, &line),
        format!(
            "client speaks protocol {}, urd speaks protocol {PROTOCOL}",
            hello.protocol
        )
    );
    assert!(refusal(&paths, b"not json\n").starts_with("invalid hello: "));
    // A parser diagnostic quoting the invalid PID must still fit in a refusal.
    let malformed = format!("{{\"pid\":\"{}\"}}\n", "x".repeat(MAX_LINE - 16));
    assert!(refusal(&paths, malformed.as_bytes()).starts_with("invalid hello: "));
    assert_eq!(list(&mut connection), [client("a")]);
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
