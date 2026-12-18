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
use ur_hold::{Holder, Starter};
use ur_protocol::{
    ChildExit, ClientInfo, Connection, Hello, HelloReply, HolderInfo, HolderStatus, PROTOCOL,
    Paths, Request, RequestBody, Response, ResponseBody, Welcome, read_message, write_message,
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

/// Start a quiet ticker before there is a daemon to adopt it.
pub fn independent_ticker(bin: &Path, paths: &Paths) -> Holder {
    Starter::new(bin.join("ur-hold"), paths.holders(), bin.join("ur-ticker"))
        .args(["--interval", "3600000"])
        .start()
        .unwrap()
}

pub fn connect(paths: &Paths, name: &str) -> io::Result<Connection> {
    Connection::connect_with_timeout(paths.socket(), name, &format!("build-{name}"), HANG)
}

pub fn pid(raw: u32) -> Pid {
    Pid::from_raw(i32::try_from(raw).unwrap()).unwrap()
}

pub struct Daemon(pub Child);

pub fn scripted(urd: &Path, paths: &Paths, args: &[&str]) -> Daemon {
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../urd/tests/fixtures/pi");
    fs::create_dir_all(paths.state()).unwrap();
    let pi = paths.state().join("pi");
    if !pi.exists() {
        fs::copy(fixtures.join("pi"), pi).unwrap();
    }
    let mut daemon = Daemon(
        Command::new(urd)
            .args(args)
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
    daemon
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Daemon {
    pub fn start_with(urd: &Path, paths: &Paths, args: &[&str]) -> Self {
        assert!(
            urd.with_file_name("ur-hold").exists(),
            "run cargo build --workspace first"
        );
        Self(
            Command::new(urd)
                .args(args)
                .env("UR_STATE_DIR", paths.state())
                .env("UR_DATA_DIR", paths.data())
                .spawn()
                .unwrap(),
        )
    }

    pub fn start(paths: &Paths) -> Self {
        Self::start_with(urd(), paths, &[])
    }

    pub fn start_with_lock_wait(paths: &Paths, wait: Duration) -> Self {
        Self::start_with(
            urd(),
            paths,
            &["--lock-wait", &wait.as_millis().to_string()],
        )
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

/// Only for private roots containing real holders started by this test, never fixtures.
pub struct KillHolders(pub PathBuf);

impl Drop for KillHolders {
    fn drop(&mut self) {
        let Ok(entries) = fs::read_dir(&self.0) else {
            return;
        };
        for entry in entries.flatten() {
            for name in ["child", "pid"] {
                if let Ok(text) = fs::read_to_string(entry.path().join(name))
                    && let Ok(n) = text.trim().parse::<i32>()
                    && n > 1
                    && let Some(pid) = Pid::from_raw(n)
                {
                    let _ = kill_process(pid, Signal::KILL);
                }
            }
        }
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

    pub fn start_holder(&mut self, interval: &str) -> HolderInfo {
        self.send(
            2,
            RequestBody::StartHolder {
                args: vec!["--interval".into(), interval.into()],
            },
        );
        let reply = self.reply(2);
        let ResponseBody::Started { holder } = reply else {
            panic!("start failed: {reply:?}")
        };
        assert_eq!(holder.status, HolderStatus::Running);
        holder
    }

    pub fn stop_holder(&mut self, id: &str) {
        self.send(3, RequestBody::StopHolder { holder: id.into() });
        assert_eq!(self.reply(3), ResponseBody::Stopping);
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

pub fn watch(paths: &Paths) -> (Client, Vec<HolderInfo>) {
    let mut client = Client::named(paths, "observer");
    client.send(1, RequestBody::WatchHolders);
    let ResponseBody::Holders { holders } = client.reply(1) else {
        panic!("expected holders")
    };
    (client, holders)
}

pub fn change(watch: &mut Client) -> HolderInfo {
    let ResponseBody::Holder { holder } = watch.reply(1) else {
        panic!("expected holder change")
    };
    holder
}

pub fn find<'a>(entries: &'a [HolderInfo], id: &str) -> &'a HolderInfo {
    entries
        .iter()
        .find(|entry| entry.id == id)
        .unwrap_or_else(|| panic!("no holder {id}: {entries:?}"))
}

pub fn assert_same_processes(entry: &HolderInfo, original: &HolderInfo) {
    let key = |e: &HolderInfo| (e.id.clone(), e.pid, e.child, e.build.clone());
    assert_eq!(key(entry), key(original));
}

pub fn assert_exit(entry: &HolderInfo, expected: ChildExit) {
    let HolderStatus::Exited { exit } = entry.status else {
        panic!("expected exit: {entry:?}")
    };
    assert_eq!(exit, expected);
}
