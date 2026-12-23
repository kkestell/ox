//! Hold a session at one step of its launch or its end, and check what the others can do.

use std::time::Instant;

use tempfile::TempDir;
use ur_protocol::{ProcessState, SessionState};

use super::*;

const HANG: Duration = Duration::from_secs(60);

fn until(what: &str, mut probe: impl FnMut() -> bool) {
    let deadline = Instant::now() + HANG;
    while !probe() {
        assert!(Instant::now() < deadline, "test hung: {what}");
        thread::sleep(Duration::from_millis(10));
    }
}

/// Sessions on the scripted Pi, each in a directory of its own.
struct Urd {
    sessions: Arc<Sessions>,
    root: PathBuf,
}

// Leaves each agent for its session's thread to reap.
impl Drop for Urd {
    fn drop(&mut self) {
        for &agent in self.sessions.agents.lock().unwrap().keys() {
            let _ = kill_process(agent, Signal::TERM);
        }
    }
}

impl Urd {
    fn open(root: &TempDir) -> Self {
        let root = root.path().to_owned();
        let programs = root.join("bin");
        fs::create_dir(&programs).unwrap();
        let agent = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/pi/agent");
        std::os::unix::fs::symlink(agent, programs.join("pi")).unwrap();
        let path = format!("{}:/usr/bin:/bin", programs.display());
        let log = Log::open(&root.join("log")).unwrap();
        let paths = Paths::new(&root, &root);
        let sessions = Sessions::open(&paths, path.into(), log, HANG).unwrap();
        Self { sessions, root }
    }

    /// Creates a session in `directory` whose agent has answered `begin`.
    fn start(&self, directory: &str) -> i64 {
        let directory = self.root.join(directory);
        fs::create_dir(&directory).unwrap();
        let directory = directory.to_str().unwrap();
        let started = (self.sessions).start(
            directory,
            "pi",
            BTreeMap::new(),
            ApprovalMode::Yolo,
            &from_user("begin"),
        );
        let id = started.unwrap();
        until("the agent answering", || {
            let items = self.sessions.store.load(id).unwrap().items;
            items.len() == 3 && self.state(id) == SessionState::Ready
        });
        id
    }

    fn state(&self, id: i64) -> SessionState {
        self.sessions.summaries.lock().unwrap().rows[&id]
            .state
            .clone()
    }

    fn reaches(&self, id: i64, state: &SessionState) {
        until(&format!("session {id} becoming {state:?}"), || {
            self.state(id) == *state
        });
    }

    fn stop(&self, id: i64) {
        self.sessions.request(id, Action::Stop).unwrap();
        self.reaches(id, &SessionState::Stopped(Stop::User));
    }

    fn lines(&self, directory: &str, file: &str) -> Vec<String> {
        let text = fs::read_to_string(self.root.join(directory).join(file));
        text.unwrap_or_default().lines().map(String::from).collect()
    }

    /// Waits for the agents in `directory` to have taken `expected`, in order and once each.
    fn takes(&self, directory: &str, expected: &[&str]) {
        until(&format!("{directory} taking {expected:?}"), || {
            self.lines(directory, "received").len() >= expected.len()
        });
        let received = self.lines(directory, "received");
        let taken = received.iter().map(|line| line.split_once(' ').unwrap().1);
        assert_eq!(taken.collect::<Vec<_>>(), expected);
    }

    fn launches(&self, directory: &str) -> usize {
        self.lines(directory, "launched").len()
    }
}

fn from_user(text: &str) -> Message<ImageData> {
    Message {
        from: Author::User,
        text: text.into(),
        images: Vec::new(),
    }
}

#[test]
fn a_launch_under_way_delays_no_other_session_and_is_the_only_one() {
    let root = tempfile::tempdir().unwrap();
    let urd = Urd::open(&root);
    let launching = urd.start("launching");
    urd.stop(launching);
    let other = urd.start("other");
    let sessions = &urd.sessions;
    thread::scope(|scope| {
        // Keeps the launch just short of its process.
        let gate = sessions.spawning.write().unwrap();
        let first = scope.spawn(|| sessions.send(launching, &from_user("one")));
        until("the message being saved", || {
            sessions.store.waiting(launching).unwrap().len() == 1
        });
        let second = scope.spawn(|| sessions.send(launching, &from_user("two")));

        let (done, finished) = mpsc::channel();
        let urd = &urd;
        scope.spawn(move || {
            sessions.send(other, &from_user("text")).unwrap();
            urd.takes("other", &["begin", "text"]);
            urd.reaches(other, &SessionState::Ready);
            urd.stop(other);
            sessions.archive(other, true).unwrap();
            done.send(()).unwrap();
        });
        let result = finished.recv_timeout(HANG);
        assert_eq!(urd.launches("launching"), 1);
        drop(gate);
        result.expect("the other session waited for the launch");
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
    });
    urd.takes("launching", &["begin", "one", "two"]);
    assert_eq!(urd.launches("launching"), 2);
}

#[test]
fn an_archive_under_way_leaves_what_begins_once_it_is_undone() {
    let root = tempfile::tempdir().unwrap();
    let urd = Urd::open(&root);
    let parent = urd.start("parent");
    fs::create_dir(root.path().join("child")).unwrap();
    let sessions = &urd.sessions;
    let directory = root.path().join("child").canonicalize().unwrap();
    let name = serde_json::from_value("child".into()).unwrap();
    let child = sessions.store.reserve().unwrap();
    let new = NewSession {
        id: child,
        child: Some((parent, &name)),
        directory: directory.to_str().unwrap(),
        harness: "pi",
        mode: ApprovalMode::Yolo,
        state: State::Stopped(Stop::Parked),
        settings: &[],
        pending: &BTreeMap::new(),
        conversation: None,
        message: &Message {
            from: Author::Session("parent-1".into()),
            text: "one".into(),
            images: Vec::new(),
        },
    };
    let slot = Arc::default();
    let created = sessions.create(&mut sessions.summaries.lock().unwrap(), &new, &slot);
    created.unwrap();
    sessions.resume(child);
    let ready = |id| urd.reaches(id, &SessionState::Ready);
    urd.takes("child", &["one"]);
    ready(child);
    until("the child reporting", || {
        urd.lines("parent", "received").len() == 2
    });
    ready(parent);
    let archived = || sessions.summaries.lock().unwrap().rows[&child].archived;
    thread::scope(|scope| {
        // Keeps the archive from getting past the parent.
        let slot = sessions.slot(parent).unwrap();
        let held = slot.lock().unwrap();
        let archive = scope.spawn(|| sessions.archive(parent, true));
        until("the family being archived", archived);
        sessions.archive(parent, false).unwrap();
        sessions.send(child, &from_user("wait two")).unwrap();
        urd.reaches(child, &SessionState::Working { work: 2 });
        let token = {
            let agents = sessions.agents.lock().unwrap();
            let mut holders = agents.values().flatten();
            let holder = holders.find(|holder| holder.session == child);
            holder.unwrap().token.clone()
        };
        let call = json!({"command":"sleep 1000", "description":"Sleep", "background":true});
        let call = serde_json::from_value(call).unwrap();
        sessions.run_shell(&token, call).unwrap();
        drop(held);
        archive.join().unwrap().unwrap();
    });
    // Answered after what the archive sent.
    let answer = Action::Answer("none".into(), Decision::Allow);
    sessions.request(child, answer).unwrap_err();
    let row = sessions.summaries.lock().unwrap().rows[&child].clone();
    assert_eq!(row.state, SessionState::Working { work: 2 });
    assert_eq!(row.processes[0].state, ProcessState::Background);
    sessions.abandon_processes(child, None);
    sessions.await_processes();
}

#[test]
fn only_the_output_of_commands_is_removed() {
    let root = tempfile::tempdir().unwrap();
    // The data can be kept in the same place.
    let shells = root.path().join("shell");
    fs::create_dir(&shells).unwrap();
    let output = format!("{}.log", uuid::Uuid::new_v4());
    for name in ["ur.db", "notes.log", &output] {
        fs::write(shells.join(name), "").unwrap();
    }
    clear(&shells).unwrap();
    let mut left: Vec<_> = fs::read_dir(&shells)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    left.sort();
    assert_eq!(left, ["notes.log", "ur.db"]);
}

#[test]
fn a_message_saved_after_its_agent_exits_starts_another() {
    let root = tempfile::tempdir().unwrap();
    let urd = Urd::open(&root);
    let id = urd.start("ending");
    let slot = urd.sessions.slot(id).unwrap();
    // A send holds the slot as the session, whose agent is gone, waits to record its end.
    let held = slot.lock().unwrap();
    held.as_ref().unwrap().send(Input::Park).unwrap();
    until("the agent exiting", || {
        urd.sessions.agents.lock().unwrap().is_empty()
    });
    urd.sessions.store.enqueue(id, &from_user("late")).unwrap();
    drop(held);
    urd.takes("ending", &["begin", "late"]);
    assert_eq!(urd.launches("ending"), 2);
}

#[test]
fn a_child_starts_on_choices_its_parents_model_has_no_setting_for() {
    let root = tempfile::tempdir().unwrap();
    let urd = Urd::open(&root);
    let parent = urd.start("plain");
    let sessions = &urd.sessions;
    sessions.send(parent, &from_user("wait")).unwrap();
    urd.takes("plain", &["begin", "wait"]);
    for (setting, value) in [("model", "test/reflect"), ("effort", "high")] {
        let configure = Action::Configure(setting.into(), value.into());
        sessions.request(parent, configure).unwrap();
    }
    let token = {
        let agents = sessions.agents.lock().unwrap();
        let mut holders = agents.values().flatten();
        let holder = holders.find(|holder| holder.session == parent);
        holder.unwrap().token.clone()
    };
    let name = serde_json::from_value("child".into()).unwrap();
    let chosen = BTreeMap::new();
    let child = sessions.start_child(&token, &name, "one".into(), None, None, chosen);
    urd.takes("plain", &["begin", "wait", "one"]);
    let settings = sessions.store.load(child.unwrap()).unwrap().setup.settings;
    let values: Vec<_> = settings.iter().map(|s| (&*s.id, &*s.value)).collect();
    assert_eq!(values, [("model", "test/reflect"), ("effort", "high")]);
}
