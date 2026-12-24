#![allow(dead_code, reason = "each test file uses part of this module")]

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rustix::process::{Pid, Signal, kill_process};
use serde_json::{Value, json};
use tempfile::TempDir;
use ur_protocol::{
    Approval, ApprovalMode, Attachments, ChildModel, Choice, Connection, Decision, Hello,
    HelloReply, Model, Output, PROTOCOL, Paths, Request, RequestBody, Response, ResponseBody,
    SessionInfo, SessionState, Stop, read_message, write_message,
};

pub fn urd() -> &'static Path {
    Path::new(env!("CARGO_BIN_EXE_urd"))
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
    let paths = Paths::new(
        dir.path().join("state"),
        dir.path().join("data"),
        dir.path().join("state/.config/ur"),
    );
    (dir, paths)
}

pub fn connect(paths: &Paths, name: &str) -> io::Result<Connection> {
    Connection::connect(paths.socket(), name, &format!("build-{name}"))
}

pub fn pid(raw: u32) -> Pid {
    Pid::from_raw(i32::try_from(raw).unwrap()).unwrap()
}

pub struct Daemon(pub Child);

pub fn scripted(paths: &Paths, args: &[&str]) -> Daemon {
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    fs::create_dir_all(paths.state()).unwrap();
    if !paths.state().join("pi").exists() {
        for harness in ["pi", "claude"] {
            let agent = fixtures.join(harness).join("agent");
            fs::copy(agent, paths.state().join(harness)).unwrap();
        }
    }
    let mut daemon = Daemon(
        Command::new(urd())
            .args(args)
            .env_clear()
            .env("HOME", paths.state())
            .env("UR_STATE_DIR", paths.state())
            .env("UR_DATA_DIR", paths.data())
            .env("PATH", format!("{}:/usr/bin:/bin", paths.state().display()))
            .spawn()
            .unwrap(),
    );
    daemon.connect(paths);
    daemon
}

// Stop urd with SIGTERM, so it stops its agents.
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
    reader: BufReader<UnixStream>,
}

impl Client {
    pub fn new(paths: &Paths) -> Self {
        let mut reader = raw(paths);
        write_message(
            reader.get_ref(),
            &Hello {
                protocol: PROTOCOL,
                name: "test".into(),
                build: "dev".into(),
                pid: std::process::id(),
            },
        )
        .unwrap();
        let Some(HelloReply::Welcome(_)) =
            read_message(&mut reader).expect("test hung or failed reading welcome")
        else {
            panic!("handshake refused")
        };
        Self { reader }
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
}

/// The work, ID and output of the next call that `watch`, whose request 1 opened a conversation,
/// hears did something.
pub fn called(watch: &mut Client) -> (usize, String, Output) {
    loop {
        if let ResponseBody::Called { work, call, output } = watch.reply(1) {
            return (work, call, output);
        }
    }
}

pub fn request(paths: &Paths, body: RequestBody) -> ResponseBody {
    let mut client = Client::new(paths);
    client.send(1, body);
    client.reply(1)
}

/// Has urd fail to run Pi until the returned path is moved back to `pi`. Without a `pi` there,
/// urd would find one installed here.
pub fn break_pi(paths: &Paths) -> PathBuf {
    let [pi, aside] = ["pi", "aside"].map(|name| paths.state().join(name));
    fs::rename(&pi, &aside).unwrap();
    fs::write(&pi, "#!/no/such/interpreter\n").unwrap();
    fs::set_permissions(pi, fs::Permissions::from_mode(0o700)).unwrap();
    aside
}

/// Installs a skill called `name` in `directory`, whose `SKILL.md` holds `text`.
pub fn install_skill(directory: &Path, name: &str, text: &str) {
    let folder = directory.join(name);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("SKILL.md"), text).unwrap();
}

/// A request for a session on `harness` in `folder`, which this creates.
pub fn starting(
    paths: &Paths,
    folder: &str,
    harness: &str,
    settings: &[(&str, &str)],
    mode: ApprovalMode,
    text: &str,
) -> RequestBody {
    let directory = paths.state().join(folder);
    fs::create_dir_all(&directory).unwrap();
    RequestBody::StartSession {
        directory: directory.display().to_string(),
        harness: harness.into(),
        settings: chosen(settings),
        mode,
        text: text.into(),
        images: Attachments::default(),
    }
}

/// A request to send `text` to `session`.
pub fn prompt(session: i64, text: &str) -> RequestBody {
    RequestBody::Send {
        session,
        text: text.into(),
        images: Attachments::default(),
        queued: false,
    }
}

pub fn chosen(settings: &[(&str, &str)]) -> BTreeMap<String, String> {
    (settings.iter())
        .map(|&(id, value)| (id.into(), value.into()))
        .collect()
}

/// `model` of Pi's at `efforts`, for child sessions.
pub fn child_model(model: &str, name: &str, efforts: &[&str]) -> ChildModel {
    ChildModel {
        harness: "pi".into(),
        model: Model {
            id: model.into(),
            name: name.into(),
            efforts: efforts.iter().map(|level| Choice::effort(level)).collect(),
        },
    }
}

/// Has the user allow child sessions `models` and no others.
pub fn allow(paths: &Paths, models: Vec<ChildModel>) {
    let allow = RequestBody::AllowModels { models };
    assert_eq!(request(paths, allow), ResponseBody::Accepted);
}

/// Has the user allow child sessions the scripted Pi's first model, and returns the settings that
/// choose it.
pub fn allow_fixture(paths: &Paths) -> Value {
    allow(paths, vec![child_model("test/fixture", "Fixture", &[])]);
    json!({"model":"test/fixture"})
}

/// The session that `reply` says started.
pub fn started(reply: ResponseBody) -> i64 {
    match reply {
        ResponseBody::SessionStarted { session } => session,
        reply => panic!("start failed: {reply:?}"),
    }
}

/// Runs the tool server that the Claude in `folder` was last given and calls `tool`, as the call
/// `call_<tool>`.
pub fn call(paths: &Paths, folder: &str, tool: &str, arguments: &Value) -> Result<String, String> {
    let file = paths.state().join(folder).join("tools");
    let servers: Value = until("the agent recording its tools", || {
        serde_json::from_slice(&fs::read(&file).ok()?).ok()
    });
    let server = &servers["mcpServers"]["ur"];
    let args: Vec<String> = serde_json::from_value(server["args"].clone()).unwrap();
    let mut urd = Command::new(server["command"].as_str().unwrap())
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let call = json!({"jsonrpc":"2.0", "id":1, "method":"tools/call",
        "params":{"name":tool, "arguments":arguments,
            "_meta":{"claudecode/toolUseId":format!("call_{tool}")}}});
    writeln!(urd.stdin.take().unwrap(), "{call}").unwrap();
    let output = urd.wait_with_output().unwrap();
    assert!(output.status.success());
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    let text = text.to_owned();
    if reply["result"]["isError"] == true {
        Err(text)
    } else {
        Ok(text)
    }
}

pub fn sessions(paths: &Paths) -> Vec<SessionInfo> {
    let mut list = Client::new(paths);
    list.send(1, RequestBody::WatchSessions);
    let mut sessions = Vec::new();
    while let ResponseBody::Session { session } = list.reply(1) {
        sessions.push(session);
    }
    sessions
}

pub fn session(paths: &Paths, name: &str) -> SessionInfo {
    let mut sessions = sessions(paths).into_iter();
    sessions.find(|session| session.name == name).unwrap()
}

/// Waits for session `id` to have no work.
pub fn idle(paths: &Paths, id: i64) {
    until("the agent being idle", || {
        let mut sessions = sessions(paths).into_iter();
        let state = sessions.find(|session| session.id == id).unwrap().state;
        matches!(state, SessionState::Ready | SessionState::Stopped(_)).then_some(())
    });
}

/// Has the user stop the turn session `id` is working on, and waits for its end.
pub fn interrupt(paths: &Paths, id: i64) {
    let work = until("the agent working", || {
        let mut sessions = sessions(paths).into_iter();
        match sessions.find(|session| session.id == id).unwrap().state {
            SessionState::Working { work } => Some(work),
            _ => None,
        }
    });
    let interrupt = RequestBody::Interrupt { session: id, work };
    assert_eq!(request(paths, interrupt), ResponseBody::Accepted);
    idle(paths, id);
}

/// Ends the idle agent of session `id`, so its next prompt starts another.
pub fn park(paths: &Paths, id: i64) {
    let archive = |archived| {
        let session = id;
        request(paths, RequestBody::ArchiveSession { session, archived })
    };
    assert_eq!(archive(true), ResponseBody::Accepted);
    until("the agent parking", || {
        let mut sessions = sessions(paths).into_iter();
        let state = sessions.find(|session| session.id == id).unwrap().state;
        (state == SessionState::Stopped(Stop::Parked)).then_some(())
    });
    assert_eq!(archive(false), ResponseBody::Accepted);
}

/// Waits for the agent in `folder` to have taken `count` messages and returns them.
pub fn received(paths: &Paths, folder: &str, count: usize) -> Vec<String> {
    let file = paths.state().join(folder).join("received");
    until(&format!("{count} messages reaching {folder}"), || {
        let received = fs::read_to_string(&file).ok()?;
        let lines: Vec<_> = received.lines().map(String::from).collect();
        (lines.len() >= count).then_some(lines)
    })
}

/// A session whose agent is at work, and the user's view of it.
pub struct Agent<'a> {
    pub paths: &'a Paths,
    pub id: i64,
    watch: Client,
}

impl<'a> Agent<'a> {
    pub fn working(paths: &'a Paths, mode: ApprovalMode) -> Self {
        let start = starting(paths, "project", "claude", &[], mode, "wait");
        let id = started(request(paths, start));
        let mut watch = Client::new(paths);
        let open = RequestBody::OpenConversation { session: id };
        watch.send(1, open);
        while watch.reply(1) != ResponseBody::SnapshotEnd {}
        received(paths, "project", 1);
        Self { paths, id, watch }
    }

    /// Gives the agent, once idle, its prompt number `count`, which it works on until
    /// interrupted.
    pub fn work(&self, count: usize) {
        idle(self.paths, self.id);
        self.accepted(prompt(self.id, "wait"));
        received(self.paths, "project", count);
    }

    pub fn accepted(&self, body: RequestBody) {
        assert_eq!(request(self.paths, body), ResponseBody::Accepted);
    }

    pub fn call(&self, tool: &str, arguments: &Value) -> Result<String, String> {
        call(self.paths, "project", tool, arguments)
    }

    /// Has the agent call `tool` on a thread no failed test waits for.
    pub fn calling(&self, tool: &str, arguments: &Value) -> JoinHandle<Result<String, String>> {
        let (paths, tool, arguments) = (self.paths.clone(), tool.to_owned(), arguments.clone());
        thread::spawn(move || call(&paths, "project", &tool, &arguments))
    }

    /// The work, ID and output of the next call that did something.
    pub fn called(&mut self) -> (usize, String, Output) {
        called(&mut self.watch)
    }

    /// The calls waiting, once they change.
    pub fn asked(&mut self) -> Vec<Approval> {
        loop {
            if let ResponseBody::Approvals { approvals } = self.watch.reply(1) {
                return approvals;
            }
        }
    }

    pub fn answer(&self, approval: &Approval, decision: Decision) -> ResponseBody {
        let answer = RequestBody::AnswerApproval {
            session: self.id,
            approval: approval.id.clone(),
            decision,
        };
        request(self.paths, answer)
    }

    /// Has the agent call `tool` and the user give `decision` once `check` has seen the
    /// request. Returns what the agent is told.
    pub fn decide(
        &mut self,
        (tool, arguments): (&str, &Value),
        decision: Decision,
        check: impl FnOnce(&Approval),
    ) -> Result<String, String> {
        let calling = self.calling(tool, arguments);
        let [approval] = &*self.asked() else {
            panic!("expected one approval")
        };
        assert_eq!(approval.tool, tool);
        assert_eq!(approval.call, format!("call_{tool}"));
        check(approval);
        assert_eq!(self.answer(approval, decision), ResponseBody::Accepted);
        assert_eq!(self.asked(), []);
        calling.join().unwrap()
    }
}

pub fn no(reason: &str) -> Decision {
    Decision::Deny {
        reason: reason.into(),
    }
}
