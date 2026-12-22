#![allow(dead_code, reason = "each test file uses part of this module")]

use std::fs;
use std::io::{self, BufReader};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus};
use std::thread;
use std::time::{Duration, Instant};

use rustix::process::{Pid, Signal, kill_process};
use tempfile::TempDir;
use ur_protocol::{
    ClientInfo, Connection, Hello, HelloReply, PROTOCOL, Paths, Request, RequestBody, Response,
    ResponseBody, Welcome, read_message, write_message,
};

pub fn urd() -> &'static Path {
    let Some(executable) = option_env!("CARGO_BIN_EXE_urd") else {
        panic!("only urd integration tests have an implicit daemon binary");
    };
    Path::new(executable)
}

pub const HANG: Duration = Duration::from_secs(60);
pub const TIMER: Duration = Duration::from_millis(200);

pub fn until<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + HANG;
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(Instant::now() < deadline, "test hung: {what}");
        thread::sleep(Duration::from_millis(10));
    }
}

pub fn roots() -> (TempDir, Paths) {
    let dir = tempfile::Builder::new()
        .prefix("ur-")
        .tempdir_in("/tmp")
        .unwrap();
    let paths = Paths::new(dir.path().join("state"), dir.path().join("data"));
    (dir, paths)
}

pub fn connect(paths: &Paths, name: &str) -> io::Result<Connection> {
    Connection::connect(paths.socket(), name, &format!("build-{name}"))
}

pub fn pid(raw: u32) -> Pid {
    Pid::from_raw(i32::try_from(raw).unwrap()).unwrap()
}

pub struct Daemon(pub Child);

pub fn scripted(urd: &Path, paths: &Paths, args: &[&str]) -> Daemon {
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../urd/tests/fixtures/acp/agent");
    let config = paths.state().join(".config/ur");
    fs::create_dir_all(&config).unwrap();
    let agent = paths.state().join("agent");
    if !agent.exists() {
        fs::copy(fixture, agent).unwrap();
    }
    let agents = r#"{"agents":[{"id":"fixture","name":"Fixture","command":["agent"]}]}"#;
    fs::write(config.join("config.json"), agents).unwrap();
    let mut daemon = Daemon(
        Command::new(urd)
            .args(args)
            .env_clear()
            .env("HOME", paths.state())
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .env("PATH", paths.state())
            .spawn()
            .unwrap(),
    );
    daemon.connect(paths);
    daemon
}

// Stop urd as launchd does, so it stops its agents.
impl Drop for Daemon {
    fn drop(&mut self) {
        if self.0.try_wait().unwrap().is_none() {
            self.signal(Signal::TERM);
            self.wait();
        }
    }
}

impl Daemon {
    pub fn start_with(paths: &Paths, args: &[&str]) -> Self {
        Self(
            Command::new(urd())
                .args(args)
                .env("HOME", paths.state())
                .env("UR_STATE_DIR", paths.state())
                .env("UR_DATA_DIR", paths.data())
                .spawn()
                .unwrap(),
        )
    }

    pub fn start(paths: &Paths) -> Self {
        Self::start_with(paths, &[])
    }

    pub fn pid(&self) -> u32 {
        self.0.id()
    }

    pub fn connect(&mut self, paths: &Paths) -> Connection {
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

    pub fn signal(&self, signal: Signal) {
        kill_process(pid(self.pid()), signal).unwrap();
    }

    pub fn wait(&mut self) -> ExitStatus {
        until(&format!("waiting for urd {} to exit", self.pid()), || {
            self.0.try_wait().unwrap()
        })
    }
}

pub fn raw(paths: &Paths) -> BufReader<UnixStream> {
    let stream = UnixStream::connect(paths.socket()).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    BufReader::new(stream)
}

pub struct Client {
    pub welcome: Welcome,
    reader: BufReader<UnixStream>,
}

impl Client {
    pub fn new(paths: &Paths) -> Self {
        Self::named(paths, "test")
    }

    pub fn named(paths: &Paths, name: &str) -> Self {
        Self::hello(paths, name, PROTOCOL)
    }

    pub fn hello(paths: &Paths, name: &str, protocol: u32) -> Self {
        let mut reader = raw(paths);
        write_message(
            reader.get_ref(),
            &Hello {
                protocol,
                name: name.into(),
                build: "dev".into(),
                pid: std::process::id(),
            },
        )
        .unwrap();
        let Some(HelloReply::Welcome(welcome)) =
            read_message(&mut reader).expect("test hung or failed reading welcome")
        else {
            panic!("handshake refused")
        };
        Self { welcome, reader }
    }

    pub fn send(&self, id: u64, body: RequestBody) {
        write_message(self.reader.get_ref(), &Request { id, body }).unwrap();
    }

    pub fn reply(&mut self, id: u64) -> ResponseBody {
        let response: Response = read_message(&mut self.reader)
            .expect("test hung or failed reading response")
            .expect("urd closed connection");
        assert_eq!(response.id, id);
        response.body
    }

    pub fn list_clients(&mut self) -> Vec<ClientInfo> {
        self.send(4, RequestBody::ListClients);
        let ResponseBody::Clients { clients } = self.reply(4) else {
            panic!("expected client list")
        };
        clients
    }
}

pub fn request(paths: &Paths, body: RequestBody) -> ResponseBody {
    let mut client = Client::new(paths);
    client.send(1, body);
    client.reply(1)
}
