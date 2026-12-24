//! Hold a session at one step of its launch or its end, and check what the others can do.

use std::time::Instant;

use tempfile::TempDir;
use ur_protocol::SessionState;

use super::super::session::{Item, Outcome};
use super::*;

const HANG: Duration = Duration::from_secs(60);

fn until(what: &str, mut probe: impl FnMut() -> bool) {
    let deadline = Instant::now() + HANG;
    while !probe() {
        assert!(Instant::now() < deadline, "test hung: {what}");
        thread::sleep(Duration::from_millis(10));
    }
}

/// Sessions on the scripted agent, each in a directory of its own.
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
        let agent = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/ur/agent");
        std::os::unix::fs::symlink(agent, programs.join("ur-agent")).unwrap();
        let path = "/usr/bin:/bin";
        let log = Log::open(&root.join("log")).unwrap();
        let paths = Paths::new(&root, &root, &root);
        let sessions =
            Sessions::open(&paths, programs.join("urd"), path.into(), log, HANG).unwrap();
        Self { sessions, root }
    }

    /// Creates a session in `directory` whose agent has answered `begin`.
    fn start(&self, directory: &str) -> i64 {
        let directory = self.root.join(directory);
        fs::create_dir(&directory).unwrap();
        let directory = directory.to_str().unwrap();
        let started = (self.sessions).start(
            directory,
            "ur",
            BTreeMap::new(),
            ApprovalMode::Yolo,
            "begin".into(),
            Attachments::default(),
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

    /// Ends the session's idle agent.
    fn park(&self, id: i64) {
        self.sessions.archive(id, true).unwrap();
        self.reaches(id, &SessionState::Stopped(Stop::Parked));
        self.sessions.archive(id, false).unwrap();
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
        skill: None,
    }
}

#[test]
fn a_launch_under_way_delays_no_other_session_and_is_the_only_one() {
    let root = tempfile::tempdir().unwrap();
    let urd = Urd::open(&root);
    let launching = urd.start("launching");
    urd.park(launching);
    let other = urd.start("other");
    let sessions = &urd.sessions;
    thread::scope(|scope| {
        // Keeps the launch just short of its process.
        let gate = sessions.spawning.write().unwrap();
        let first = scope.spawn(|| sessions.send(launching, &from_user("one"), false));
        until("the message being saved", || {
            sessions.store.waiting(launching).unwrap().len() == 1
        });
        let second = scope.spawn(|| sessions.send(launching, &from_user("two"), false));

        let (done, finished) = mpsc::channel();
        let urd = &urd;
        scope.spawn(move || {
            sessions.send(other, &from_user("text"), false).unwrap();
            urd.takes("other", &["begin", "text"]);
            urd.reaches(other, &SessionState::Ready);
            urd.park(other);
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
    urd.sessions
        .store
        .enqueue(id, &from_user("late"), false)
        .unwrap();
    drop(held);
    urd.takes("ending", &["begin", "late"]);
    assert_eq!(urd.launches("ending"), 2);
}

#[test]
fn a_held_queue_starts_no_agent_once_its_own_parks() {
    let root = tempfile::tempdir().unwrap();
    let urd = Urd::open(&root);
    let id = urd.start("held");
    urd.park(id);
    let sessions = &urd.sessions;
    sessions
        .store
        .enqueue(id, &from_user("queued"), true)
        .unwrap();
    let failed = Item::Outcome(Outcome::Failed("limit".into()));
    let mut session = Session::new(
        None,
        Vec::new(),
        Pending::default(),
        None,
        vec![failed],
        Vec::new(),
    );
    session.closed(Stop::Parked);
    sessions.ended(id, &mut session).unwrap();
    assert!(sessions.slot(id).unwrap().lock().unwrap().is_none());
    assert_eq!(urd.launches("held"), 1);
}
