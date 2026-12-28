//! The sessions' scheduled jobs. They belong to their session and outlive its agent and `oxd`.

use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use ox_protocol::{Caller, ChildExit, CronCall, JobInfo, JobRun, Output, Schedule};
use ox_shell::Shell;

use super::{Author, ENDED, Message, Path, Sessions, approval, exit, permit, record, thread};
use crate::told::now;

/// How often a schedule can come.
const MINUTE: u64 = 60_000;

struct Job {
    session: i64,
    info: JobInfo,
    /// The last run that printed something, whose output its agent may still read.
    printed: Option<Run>,
}

/// A run of a job.
struct Run {
    /// Names the file of its output.
    id: String,
    session: i64,
    job: i64,
    shell: Shell,
    /// Whether it was asked to stop, so its end tells nothing.
    stopped: bool,
}

#[derive(Default)]
struct State {
    /// In the order they were created.
    jobs: Vec<Job>,
    /// The runs under way, one at most for each job. One can outlast its job while it stops.
    runs: Vec<Run>,
}

impl State {
    fn stop(&mut self, which: impl Fn(&Run) -> bool) {
        for run in self.runs.iter_mut().filter(|run| which(run)) {
            run.stopped = true;
            run.shell.stop();
        }
    }
}

/// Every session's jobs.
pub(super) struct Jobs {
    state: Mutex<State>,
    /// Told each time a run has ended and any message of it is saved.
    ended: Condvar,
}

impl Jobs {
    /// Those `saved`, each with its session. What came while no `oxd` ran is skipped.
    pub fn new(saved: Vec<(i64, JobInfo)>) -> Self {
        let jobs = saved.into_iter().map(|(session, info)| Job {
            session,
            info,
            printed: None,
        });
        let state = State {
            jobs: jobs.collect(),
            runs: Vec::new(),
        };
        Self {
            state: Mutex::new(state),
            ended: Condvar::new(),
        }
    }

    /// Wait until none of the runs that are `which` is under way.
    fn await_runs(&self, which: impl Fn(&Run) -> bool) -> MutexGuard<'_, State> {
        let state = self.state.lock().unwrap();
        let running = |state: &mut State| state.runs.iter().any(&which);
        self.ended.wait_while(state, running).unwrap()
    }
}

/// When `schedule` next comes after `now`, in milliseconds since the Unix epoch.
pub(super) fn next(schedule: &Schedule, now: Timestamp) -> u64 {
    let next = schedule.next(now, &TimeZone::system());
    u64::try_from(next.as_millisecond()).expect("the clock is past 1970")
}

impl Sessions {
    /// Run the jobs as their schedules come from now on, on a thread of its own. Call this once.
    pub fn follow_jobs(self: &Arc<Self>) -> Result<()> {
        let sessions = Arc::clone(self);
        thread::Builder::new().spawn(move || {
            loop {
                thread::sleep(Duration::from_millis(MINUTE - now() % MINUTE));
                sessions.run_jobs(Timestamp::now());
            }
        })?;
        Ok(())
    }

    /// Run the jobs whose time has come by `now`, but for those that hold.
    pub(super) fn run_jobs(self: &Arc<Self>, now: Timestamp) {
        let _spawning = self.spawning.read().unwrap();
        let mut state = self.jobs.state.lock().unwrap();
        let time = u64::try_from(now.as_millisecond()).expect("the clock is past 1970");
        let due = state.jobs.iter().filter(|job| job.info.next <= time);
        let due: Vec<_> = due.map(|job| (job.session, job.info.id)).collect();
        for (session, id) in due {
            if let Err(error) = self.run_job(&mut state, session, id) {
                self.log
                    .line(&format!("session {session}: job {id}: {error:#}"));
            }
            // Unless it was deleted.
            if let Ok(job) = find(&mut state, session, id) {
                job.info.next = next(&job.info.schedule, now);
            }
            self.publish_jobs(session, &state);
        }
    }

    /// Run job `id` of `session`, unless it holds or runs already. If its directory is gone, delete
    /// it instead and tell the agent.
    fn run_job(self: &Arc<Self>, state: &mut State, session: i64, id: i64) -> Result<()> {
        let job = find(state, session, id)?;
        if job.info.running.is_some() || self.store.job_holds(session, id)? {
            return Ok(());
        }
        let directory = Path::new(&job.info.directory);
        if !directory.is_dir() {
            let text = format!("Its directory, {}, is gone.", job.info.directory);
            let message = message(&job.info, None, text);
            self.store.lose_job(session, id, &message)?;
            state.jobs.retain(|job| job.info.id != id);
            self.wake(session);
            return Ok(());
        }
        let run = uuid::Uuid::new_v4().to_string();
        let mut bash = self.program("bash", directory)?;
        bash.args(["-c", "--", &job.info.command]);
        let (sessions, ended) = (Arc::clone(self), run.clone());
        let shell = Shell::start(bash, false, &self.output_file(&run), move |status| {
            sessions.run_ended(&ended, exit(status));
        })?;
        job.info.running = Some(now());
        state.runs.push(Run {
            id: run,
            session,
            job: id,
            shell,
            stopped: false,
        });
        Ok(())
    }

    fn run_ended(self: &Arc<Self>, run: &str, exit: ChildExit) {
        let mut state = self.jobs.state.lock().unwrap();
        let mut runs = state.runs.iter();
        let index = runs.position(|under_way| under_way.id == run);
        let run = state.runs.remove(index.expect("a run under way is kept"));
        let session = run.session;
        let mut wake = false;
        if let Ok(job) = find(&mut state, session, run.job) {
            job.info.running = None;
            if !run.stopped {
                self.repositories.changed(Path::new(&job.info.directory));
                let last = JobRun { at: now(), exit };
                job.info.last = Some(last);
                let printed = run.shell.output();
                let message =
                    (!printed.trim().is_empty()).then(|| message(&job.info, Some(exit), printed));
                match self
                    .store
                    .job_ran(session, run.job, &last, message.as_ref())
                {
                    Ok(()) => wake = message.is_some(),
                    Err(error) => self.log.line(&format!("session {session}: {error:#}")),
                }
                if wake {
                    job.printed = Some(run);
                }
            }
            self.publish_jobs(session, &state);
        }
        drop(state);
        self.jobs.ended.notify_all();
        if wake {
            // Once oxd is stopping, this waits for its end: the next one wakes the agent.
            drop(self.spawning.read().unwrap());
            self.resume(session);
        }
    }

    /// Show the watchers the jobs of `session` in `state`.
    fn publish_jobs(&self, session: i64, state: &State) {
        let jobs = state.jobs.iter().filter(|job| job.session == session);
        let jobs = jobs.map(|job| job.info.clone()).collect();
        self.publish(session, |info| info.jobs = jobs);
    }

    /// Whether `file` holds what a job of `session` last printed.
    pub(super) fn printed_by_job(&self, session: i64, file: &Path) -> bool {
        let state = self.jobs.state.lock().unwrap();
        let jobs = state.jobs.iter().filter(|job| job.session == session);
        let mut runs = jobs.filter_map(|job| job.printed.as_ref());
        runs.any(|run| self.output_file(&run.id) == file)
    }

    /// Create, list or delete the jobs of the session whose agent is `caller`. In Manual, the user
    /// must allow a new one.
    pub fn cron(&self, caller: &Caller, call: CronCall) -> Result<Output> {
        let (session, input) = self.holder(&caller.token)?;
        let directory = self.directory(session)?;
        let mut asks = None;
        if let CronCall::Create {
            command,
            description,
            ..
        } = &call
        {
            ensure!(!description.trim().is_empty(), "description is blank");
            ensure!(!command.trim().is_empty(), "command is blank");
            if self.manual(session)? {
                let arguments = serde_json::to_value(&call)?;
                let directory = Path::new(&directory);
                asks = Some(approval(&caller.call, "cron", directory, arguments));
            }
        }
        let turn = permit(&input, asks)?;
        let mut state = self.jobs.state.lock().unwrap();
        // Under the lock, so what ends the turn comes before or after the change.
        ensure!(!turn.ended(), ENDED);
        let output = match call {
            CronCall::Create {
                schedule,
                command,
                description,
            } => {
                let mut info = JobInfo {
                    id: 0,
                    description,
                    command,
                    directory,
                    next: next(&schedule, Timestamp::now()),
                    schedule,
                    running: None,
                    last: None,
                };
                info.id = self.store.add_job(session, &info)?;
                state.jobs.push(Job {
                    session,
                    info: info.clone(),
                    printed: None,
                });
                self.publish_jobs(session, &state);
                Output::Scheduled { job: info }
            }
            CronCall::List => {
                let jobs = state.jobs.iter().filter(|job| job.session == session);
                Output::Jobs {
                    jobs: jobs.map(|job| job.info.clone()).collect(),
                }
            }
            CronCall::Delete { job_id } => Output::Unscheduled {
                description: self.remove_job(&mut state, session, job_id)?,
            },
        };
        drop(state);
        Ok(record(&input, &turn, caller, output))
    }

    /// Delete job `id` of `session` for the user, and stop any run of it.
    pub fn delete_job(&self, session: i64, id: i64) -> Result<()> {
        let mut state = self.jobs.state.lock().unwrap();
        self.remove_job(&mut state, session, id).map(|_| ())
    }

    /// Delete job `id` of `session`, and stop any run of it. Returns its label.
    fn remove_job(&self, state: &mut State, session: i64, id: i64) -> Result<String> {
        let description = find(state, session, id)?.info.description.clone();
        self.store.delete_job(id)?;
        state.jobs.retain(|job| job.info.id != id);
        state.stop(|run| run.job == id);
        self.publish_jobs(session, state);
        Ok(description)
    }

    /// Stop the runs of the jobs of `session`. No message tells of their end.
    pub(super) fn stop_runs(&self, session: i64) {
        let mut state = self.jobs.state.lock().unwrap();
        state.stop(|run| run.session == session);
    }

    /// Forget the jobs of `session`, whose runs were told to stop, once those end.
    pub(super) fn drop_jobs(&self, session: i64) {
        let mut state = self.jobs.await_runs(|run| run.session == session);
        state.jobs.retain(|job| job.session != session);
    }

    /// Stop every run, and wait for them to end. No other may start meanwhile.
    pub(super) fn end_runs(&self) {
        self.jobs.state.lock().unwrap().stop(|_| true);
        drop(self.jobs.await_runs(|_| true));
    }
}

fn find(state: &mut State, session: i64, id: i64) -> Result<&mut Job> {
    let mut jobs = state.jobs.iter_mut();
    let job = jobs.find(|job| job.session == session && job.info.id == id);
    job.with_context(|| format!("no job {id}"))
}

/// What the agent of `job` is told: that a run of it that ended with `exit` printed `text`, or
/// without one, that Ox deleted it because of `text`.
pub(super) fn message(
    job: &JobInfo,
    exit: Option<ChildExit>,
    text: String,
) -> Message<super::ImageData> {
    Message {
        from: Author::Job {
            job: job.id,
            description: job.description.clone(),
            exit,
        },
        text,
        images: Vec::new(),
        skill: None,
    }
}
