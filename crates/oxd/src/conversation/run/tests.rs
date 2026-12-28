//! Hold a session at one step of its launch or its end, and check what the others can do.

use std::time::Instant;

use ox_protocol::SessionState;
use tempfile::TempDir;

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
struct Oxd {
    sessions: Arc<Sessions>,
    root: PathBuf,
}

// Leaves each agent for its session's thread to reap.
impl Drop for Oxd {
    fn drop(&mut self) {
        for &agent in self.sessions.agents.lock().unwrap().keys() {
            let _ = kill_process(agent, Signal::TERM);
        }
    }
}

impl Oxd {
    fn open(root: &TempDir) -> Self {
        let root = root.path().to_owned();
        let programs = root.join("bin");
        fs::create_dir(&programs).unwrap();
        let agent = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/ox/agent");
        std::os::unix::fs::symlink(agent, programs.join("ox-agent")).unwrap();
        let path = "/usr/bin:/bin";
        let log = Log::open(&root.join("log")).unwrap();
        let paths = Paths::new(&root, &root, &root);
        let sessions =
            Sessions::open(&paths, programs.join("oxd"), path.into(), log, HANG).unwrap();
        Self { sessions, root }
    }

    /// Creates a session in `directory` whose agent has answered `begin`.
    fn start(&self, directory: &str) -> i64 {
        let directory = self.root.join(directory);
        fs::create_dir(&directory).unwrap();
        let directory = directory.to_str().unwrap();
        let started = self.sessions.start(StartRequest {
            directory: directory.into(),
            harness: "ox".into(),
            settings: BTreeMap::new(),
            mode: ApprovalMode::Yolo,
            text: "begin".into(),
            images: Attachments::default(),
            pull: None,
        });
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
    let oxd = Oxd::open(&root);
    let launching = oxd.start("launching");
    oxd.park(launching);
    let other = oxd.start("other");
    let sessions = &oxd.sessions;
    thread::scope(|scope| {
        // Keeps the launch just short of its process.
        let gate = sessions.spawning.write().unwrap();
        let first = scope.spawn(|| sessions.send(launching, &from_user("one"), false));
        until("the message being saved", || {
            sessions.store.waiting(launching).unwrap().len() == 1
        });
        let second = scope.spawn(|| sessions.send(launching, &from_user("two"), false));

        let (done, finished) = mpsc::channel();
        let oxd = &oxd;
        scope.spawn(move || {
            sessions.send(other, &from_user("text"), false).unwrap();
            oxd.takes("other", &["begin", "text"]);
            oxd.reaches(other, &SessionState::Ready);
            oxd.park(other);
            done.send(()).unwrap();
        });
        let result = finished.recv_timeout(HANG);
        assert_eq!(oxd.launches("launching"), 1);
        drop(gate);
        result.expect("the other session waited for the launch");
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
    });
    oxd.takes("launching", &["begin", "one", "two"]);
    assert_eq!(oxd.launches("launching"), 2);
}

#[test]
fn a_message_saved_after_its_agent_exits_starts_another() {
    let root = tempfile::tempdir().unwrap();
    let oxd = Oxd::open(&root);
    let id = oxd.start("ending");
    let slot = oxd.sessions.slot(id).unwrap();
    // A send holds the slot as the session, whose agent is gone, waits to record its end.
    let held = slot.agent.lock().unwrap();
    held.as_ref().unwrap().send(Input::Park).unwrap();
    until("the agent exiting", || {
        oxd.sessions.agents.lock().unwrap().is_empty()
    });
    oxd.sessions
        .store
        .enqueue(id, &from_user("late"), false)
        .unwrap();
    drop(held);
    oxd.takes("ending", &["begin", "late"]);
    assert_eq!(oxd.launches("ending"), 2);
}

#[test]
fn a_held_queue_starts_no_agent_once_its_own_parks() {
    let root = tempfile::tempdir().unwrap();
    let oxd = Oxd::open(&root);
    let id = oxd.start("held");
    oxd.park(id);
    let sessions = &oxd.sessions;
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
    assert!(sessions.slot(id).unwrap().agent.lock().unwrap().is_none());
    assert_eq!(oxd.launches("held"), 1);
}

/// A job of the session in `directory`, whose agent creates it.
fn schedule(oxd: &Oxd, id: i64, command: &str) -> i64 {
    let call = json!({"action":"create", "schedule":"* * * * *", "command":command,
        "description":"Check"});
    let Output::Scheduled { job } = cron(oxd, id, call).unwrap() else {
        panic!("the job was not created")
    };
    job.id
}

/// Has the agent of session `id` call its `cron` tool during a turn.
fn cron(oxd: &Oxd, id: i64, call: Value) -> Result<Output> {
    let sessions = &oxd.sessions;
    sessions.send(id, &from_user("hold"), false).unwrap();
    until("the agent working", || {
        matches!(oxd.state(id), SessionState::Working { .. })
    });
    let token = {
        let agents = sessions.agents.lock().unwrap();
        let holder = agents.values().flatten().find(|h| h.session == id);
        holder.unwrap().token.clone()
    };
    let caller = Caller {
        token,
        call: "call".into(),
    };
    let result = sessions.cron(&caller, serde_json::from_value(call).unwrap());
    // Which pauses nothing.
    sessions.request(id, Action::Cancel).unwrap();
    oxd.reaches(id, &SessionState::Ready);
    result
}

impl Oxd {
    fn jobs(&self, id: i64) -> Vec<ox_protocol::JobInfo> {
        self.sessions.summaries.lock().unwrap().rows[&id]
            .jobs
            .clone()
    }

    /// Lets the next time of session `id`'s only job come, and waits for any run to end.
    fn tick(&self, id: i64) {
        let next = i64::try_from(self.jobs(id)[0].next).unwrap();
        let next = Timestamp::from_millisecond(next).unwrap();
        self.sessions.run_jobs(next);
        until("the run ending", || {
            self.jobs(id).iter().all(|job| job.running.is_none())
        });
    }

    fn count(&self, directory: &str) -> usize {
        self.lines(directory, "runs").len()
    }
}

#[test]
fn a_job_wakes_a_parked_agent_only_when_it_prints() {
    let root = tempfile::tempdir().unwrap();
    let oxd = Oxd::open(&root);
    let id = oxd.start("watched");
    // A blank line, as of a variable that is empty, and a failure say nothing.
    let job = schedule(
        &oxd,
        id,
        "echo >> runs; echo \"$(cat news 2>/dev/null)\"; exit 3",
    );
    oxd.park(id);
    let unread = || {
        oxd.sessions.summaries.lock().unwrap().rows[&id]
            .unread
            .clone()
    };
    let seen = unread();
    let next = oxd.jobs(id)[0].next;
    oxd.tick(id);
    assert_eq!(oxd.count("watched"), 1);
    let [ran] = &*oxd.jobs(id) else {
        panic!("the job is gone")
    };
    assert_eq!(ran.next, next + 60_000);
    assert_eq!(ran.last.unwrap().exit, ChildExit::Code(3));
    assert_eq!(oxd.state(id), SessionState::Stopped(Stop::Parked));

    fs::write(oxd.root.join("watched/news"), "red").unwrap();
    oxd.tick(id);
    until("the agent hearing of it", || {
        oxd.lines("watched", "received").len() == 3
    });
    let told = oxd.lines("watched", "received").remove(2);
    assert!(
        told.contains("Your scheduled job “Check” printed something."),
        "{told}"
    );
    let end = format!("Job {job}, exit code 3:\\nred\\n");
    assert!(told.ends_with(&end), "{told}");
    // The user hears of such a turn only if the agent says so.
    oxd.reaches(id, &SessionState::Ready);
    assert_eq!(unread(), seen);
}

#[test]
fn a_job_holds_while_its_session_is_stopped_archived_or_failed_and_while_it_waits() {
    let root = tempfile::tempdir().unwrap();
    let oxd = Oxd::open(&root);
    let id = oxd.start("held");
    let job = schedule(&oxd, id, "echo >> runs");
    let store = &oxd.sessions.store;
    oxd.tick(id);
    assert_eq!(oxd.count("held"), 1);

    oxd.sessions.archive(id, true).unwrap();
    oxd.reaches(id, &SessionState::Stopped(Stop::Parked));
    oxd.tick(id);
    assert_eq!(oxd.count("held"), 1);
    oxd.sessions.archive(id, false).unwrap();
    oxd.tick(id);
    assert_eq!(oxd.count("held"), 2);

    let info = oxd.jobs(id).remove(0);
    let printed = jobs::message(&info, Some(ChildExit::Code(0)), "red".into());
    store.notify(id, &printed).unwrap();
    assert!(store.job_holds(id, job).unwrap());
    assert!(!store.job_holds(id, job + 1).unwrap());
    let waiting = store.waiting(id).unwrap().remove(0).id;
    store.withdraw(id, waiting, false).unwrap();
    assert!(!store.job_holds(id, job).unwrap());

    fs::write(oxd.root.join("held/finish"), "").unwrap();
    oxd.sessions.send(id, &from_user("fail"), false).unwrap();
    until("the turn failing", || {
        let items = oxd.sessions.store.load(id).unwrap().items;
        matches!(items.last(), Some(Item::Outcome(Outcome::Failed(_))))
    });
    oxd.tick(id);
    assert_eq!(oxd.count("held"), 2);

    oxd.sessions.send(id, &from_user("hold"), false).unwrap();
    until("the agent working", || {
        matches!(oxd.state(id), SessionState::Working { .. })
    });
    oxd.tick(id);
    assert_eq!(oxd.count("held"), 3);
    let SessionState::Working { work } = oxd.state(id) else {
        panic!("the work ended")
    };
    oxd.sessions.request(id, Action::Interrupt(work)).unwrap();
    oxd.reaches(id, &SessionState::Ready);
    oxd.tick(id);
    assert_eq!(oxd.count("held"), 3);
}

#[test]
fn a_run_ends_with_its_job_and_no_other_starts_meanwhile() {
    let root = tempfile::tempdir().unwrap();
    let oxd = Oxd::open(&root);
    let id = oxd.start("long");
    let job = schedule(&oxd, id, "echo $$ >> runs; echo red; sleep 1000; true");
    let start = || {
        let next = i64::try_from(oxd.jobs(id)[0].next).unwrap();
        let next = Timestamp::from_millisecond(next).unwrap();
        oxd.sessions.run_jobs(next);
    };
    start();
    until("the run starting", || oxd.count("long") == 1);
    let started = oxd.jobs(id)[0].running;
    start();
    assert_eq!(oxd.jobs(id)[0].running, started);
    assert!(started.is_some());

    oxd.sessions.delete_job(id, job).unwrap();
    assert_eq!(oxd.jobs(id), []);
    oxd.sessions.end_runs();
    let pid = oxd.lines("long", "runs").remove(0).parse().unwrap();
    rustix::process::test_kill_process(Pid::from_raw(pid).unwrap()).unwrap_err();
    assert_eq!(oxd.sessions.store.waiting(id).unwrap(), []);
    assert_eq!(oxd.count("long"), 1);
    let error = oxd.sessions.delete_job(id, job).unwrap_err();
    assert_eq!(error.to_string(), format!("no job {job}"));
}

#[test]
fn a_job_whose_directory_is_gone_is_deleted_and_its_agent_told() {
    let root = tempfile::tempdir().unwrap();
    let oxd = Oxd::open(&root);
    let id = oxd.start("moved");
    let worktree = oxd.root.join("worktree");
    fs::create_dir(&worktree).unwrap();
    let path = worktree.to_str().unwrap();
    oxd.sessions
        .publish(id, |info| info.directory = path.into());
    schedule(&oxd, id, "true");
    fs::remove_dir(&worktree).unwrap();
    oxd.tick(id);
    until("the agent hearing of it", || {
        oxd.lines("moved", "received").len() == 3
    });
    let told = oxd.lines("moved", "received").remove(2);
    let end = format!("Its directory, {path}, is gone.");
    assert!(told.ends_with(&end), "{told}");
    assert_eq!(oxd.jobs(id), []);
    assert_eq!(oxd.sessions.store.jobs(|_| 0).unwrap(), []);
}
