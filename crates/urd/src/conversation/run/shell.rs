//! The sessions' shell commands. They belong to their session, not to its agent process, so
//! they run on while the agent is parked.

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, anyhow, ensure};
use serde_json::{Value, json};
use ur_protocol::{ChildExit, ProcessCall, ProcessInfo, ProcessState, ShellCall};
use ur_shell::Shell;

use super::{Author, Folder, Message, Path, PathBuf, Permit, Sessions, approval, exit, permit};

/// How long a call waits for its command to end.
const INLINE: Duration = Duration::from_secs(5);
/// Commands a session keeps, running or ended.
const KEPT: usize = 16;
/// Bytes one call can write to a command.
const INPUT: usize = 16 * 1024;

pub(super) const ENDED: &str = "your turn ended before this call could run";

struct Process {
    info: ProcessInfo,
    /// Where it started.
    directory: PathBuf,
    /// The work that started it.
    work: usize,
    shell: Arc<Shell>,
    /// The call that waits for its result. Without one, its end becomes a message.
    caller: Option<Sender<Result<String>>>,
    /// Whether the user ended the work it was for, so its end becomes no message.
    abandoned: bool,
}

impl Process {
    fn running(&self) -> bool {
        !matches!(self.info.state, ProcessState::Ended { .. })
    }

    fn stop(&mut self) {
        if matches!(
            self.info.state,
            ProcessState::Waiting | ProcessState::Background
        ) {
            self.info.state = ProcessState::Stopping;
            self.shell.stop();
        }
    }

    fn describe(&self) -> String {
        let id = &self.info.id;
        let state = state(&self.info.state);
        format!("Process {id}, {state}:\n{}", self.shell.output())
    }
}

/// One session's commands, in the order they started.
#[derive(Default)]
pub(super) struct Processes {
    list: Mutex<Vec<Process>>,
    /// Told each time a command has ended and its result is delivered.
    ended: Condvar,
}

fn state(state: &ProcessState) -> String {
    let ProcessState::Ended { exit, stopped, .. } = state else {
        let stopping = *state == ProcessState::Stopping;
        return if stopping { "stopping" } else { "running" }.into();
    };
    let how = match exit {
        ChildExit::Code(code) => format!("exit code {code}"),
        ChildExit::Signal(signal) => format!("signal {signal}"),
    };
    if *stopped {
        format!("stopped, {how}")
    } else {
        how
    }
}

fn find<'a>(list: &'a mut [Process], id: &str) -> Result<&'a mut Process> {
    let process = list.iter_mut().find(|process| process.info.id == id);
    process.with_context(|| format!("no process {id}"))
}

fn find_running<'a>(list: &'a mut [Process], id: &str) -> Result<&'a mut Process> {
    let process = find(list, id)?;
    ensure!(process.running(), "the command has ended");
    Ok(process)
}

/// Milliseconds since the Unix epoch.
fn now() -> u64 {
    let time = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
    let time = time.expect("the clock is past 1970").as_millis();
    u64::try_from(time).expect("the clock is before the year 584 million")
}

impl Sessions {
    fn processes(&self, id: i64) -> Arc<Processes> {
        Arc::clone(self.processes.lock().unwrap().entry(id).or_default())
    }

    /// Show the watchers `list`, the locked commands of session `id`.
    fn publish_processes(&self, id: i64, list: &MutexGuard<Vec<Process>>) {
        let processes = list.iter().map(|process| process.info.clone()).collect();
        self.publish(id, |info| info.processes = processes);
    }

    /// Run a shell command for the agent that holds `token`, once the user allows it in Manual.
    /// Returns its result, or its process ID if it runs on.
    pub fn run_shell(self: &Arc<Self>, token: &str, call: ShellCall) -> Result<String> {
        ensure!(!call.description.trim().is_empty(), "description is blank");
        let (id, input) = self.holder(token)?;
        let directory = self.directory(id);
        let directory = Path::new(&directory);
        let folder = Folder::nearest(directory)?;
        let approval = if self.manual(id) {
            let arguments = serde_json::to_value(&call)?;
            Some(approval("shell", directory, arguments))
        } else {
            None
        };
        let turn = permit(&input, approval)?;
        folder.check()?;
        let (caller, result) = mpsc::channel();
        let caller = (!call.background).then_some(caller);
        let process = self.start_process(id, &turn, directory, call, caller)?;
        // Fails at once without a caller to answer.
        match result.recv_timeout(INLINE) {
            Ok(result) => result,
            Err(_) => self.detach(id, &process, &result),
        }
    }

    fn start_process(
        self: &Arc<Self>,
        id: i64,
        turn: &Permit,
        directory: &Path,
        call: ShellCall,
        caller: Option<Sender<Result<String>>>,
    ) -> Result<String> {
        let _spawning = self.spawning.read().unwrap();
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        // Under the lock, so what ends the turn's commands finds this one or stops it here.
        ensure!(!turn.ended(), ENDED);
        let oldest = if list.len() == KEPT {
            let ended = list.iter().position(|process| !process.running());
            Some(ended.with_context(|| {
                format!("{KEPT} commands are running: stop one before starting another")
            })?)
        } else {
            None
        };
        let process = uuid::Uuid::new_v4().to_string();
        let mut bash = self.program("bash", directory)?;
        bash.args(["-c", "--", &call.command]);
        let log = self.shells.join(format!("{process}.log"));
        let (sessions, ended) = (Arc::clone(self), process.clone());
        let shell = Shell::start(bash, call.stdin, &log, move |status| {
            sessions.process_ended(id, &ended, exit(status));
        })
        .with_context(|| format!("running bash in {}", directory.display()))?;
        if let Some(oldest) = oldest {
            list.remove(oldest);
        }
        list.push(Process {
            info: ProcessInfo {
                id: process.clone(),
                command: call.command,
                description: call.description,
                started: now(),
                state: ProcessState::Waiting,
            },
            directory: directory.into(),
            work: turn.work,
            shell: Arc::new(shell),
            caller,
            abandoned: false,
        });
        self.publish_processes(id, &list);
        Ok(process)
    }

    /// Have the end of `process` become a message, unless its call already has the `result`.
    fn detach(&self, id: i64, process: &str, result: &Receiver<Result<String>>) -> Result<String> {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        if let Ok(result) = result.try_recv() {
            return result;
        }
        let process = find(&mut list, process)?;
        process.caller = None;
        if process.info.state == ProcessState::Waiting {
            process.info.state = ProcessState::Background;
        }
        let described = process.describe();
        self.publish_processes(id, &list);
        Ok(format!("{described}\n[A message tells you when it ends.]"))
    }

    fn process_ended(self: &Arc<Self>, id: i64, process: &str, exit: ChildExit) {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        let process = find(&mut list, process).expect("a running command is kept");
        process.info.state = ProcessState::Ended {
            at: now(),
            exit,
            stopped: process.info.state == ProcessState::Stopping,
        };
        let succeeded = exit == ChildExit::Code(0);
        let mut wake = false;
        if let Some(caller) = process.caller.take() {
            let mut result = process.shell.output();
            if !result.is_empty() && !result.ends_with('\n') {
                result.push('\n');
            }
            let result = format!("{result}[{}]", state(&process.info.state));
            let _ = caller.send(if succeeded {
                Ok(result)
            } else {
                Err(anyhow!(result))
            });
        } else if !process.abandoned {
            let message = Message {
                from: Author::Command {
                    work: process.work,
                    description: process.info.description.clone(),
                    succeeded,
                },
                text: process.describe(),
                images: Vec::new(),
            };
            match self.store.notify(id, &message) {
                Ok(()) => wake = true,
                Err(error) => self.log.line(&format!("session {id}: {error:#}")),
            }
        }
        self.publish_processes(id, &list);
        drop(list);
        processes.ended.notify_all();
        if wake {
            // Once urd is stopping, this waits for its end: the next one wakes the agent.
            drop(self.spawning.read().unwrap());
            self.resume(id);
        }
    }

    /// List, read, write to or stop the commands of the session whose agent holds `token`. In
    /// Manual, the user must allow a write or a stop.
    pub fn manage_process(&self, token: &str, call: &ProcessCall) -> Result<String> {
        let (id, input) = self.holder(token)?;
        let processes = self.processes(id);
        let changed = match call {
            ProcessCall::List | ProcessCall::Read { .. } => None,
            ProcessCall::Write {
                process_id,
                text,
                close_stdin,
            } => {
                ensure!(
                    !text.is_empty() || *close_stdin,
                    "give text to write, or close_stdin"
                );
                ensure!(text.len() <= INPUT, "text is over {INPUT} bytes");
                Some(process_id)
            }
            ProcessCall::Stop { process_id } => Some(process_id),
        };
        let approval = if let Some(process) = changed
            && self.manual(id)
        {
            let mut arguments = serde_json::to_value(call)?;
            // An ID alone says nothing to the user.
            let mut list = processes.list.lock().unwrap();
            let process = find(&mut list, process)?;
            arguments["command"] = Value::from(&*process.info.command);
            Some(approval("shell_process", &process.directory, arguments))
        } else {
            None
        };
        let turn = permit(&input, approval)?;
        let mut list = processes.list.lock().unwrap();
        match call {
            ProcessCall::List => {
                let lines = list.iter().map(|process| {
                    let info = &process.info;
                    let end = match info.state {
                        ProcessState::Ended { at, .. } => at,
                        _ => now(),
                    };
                    let line = json!({"process_id":info.id, "description":info.description,
                        "command":info.command, "state":state(&info.state),
                        "seconds":end.saturating_sub(info.started) / 1000});
                    line.to_string()
                });
                Ok(lines.collect::<Vec<_>>().join("\n"))
            }
            ProcessCall::Read { process_id } => Ok(find(&mut list, process_id)?.describe()),
            ProcessCall::Write {
                process_id,
                text,
                close_stdin,
            } => {
                let shell = Arc::clone(&find_running(&mut list, process_id)?.shell);
                drop(list);
                shell.write(text, *close_stdin, || turn.ended())?;
                Ok("Done.".into())
            }
            ProcessCall::Stop { process_id } => {
                let process = find_running(&mut list, process_id)?;
                ensure!(!turn.ended(), ENDED);
                process.stop();
                self.publish_processes(id, &list);
                Ok("Stopping it. A message tells you when it ends.".into())
            }
        }
    }

    /// Stop a command of session `id`, unless it has ended.
    pub fn stop_process(&self, id: i64, process: &str) -> Result<()> {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        find(&mut list, process)?.stop();
        self.publish_processes(id, &list);
        Ok(())
    }

    /// Stop the running commands of session `id`, only those of `work` if it is given, and
    /// return whether there are any. No message tells of their end.
    pub(super) fn abandon_processes(&self, id: i64, work: Option<usize>) -> bool {
        let processes = self.processes(id);
        self.abandon(id, &mut processes.list.lock().unwrap(), work)
    }

    /// Stop the running commands of session `id` as [`abandon_processes`] does, if it is still
    /// archived. Then no command has started since.
    ///
    /// [`abandon_processes`]: Self::abandon_processes
    pub(super) fn abandon_archived(&self, id: i64) {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        if self.archived(id) {
            self.abandon(id, &mut list, None);
        }
    }

    fn abandon(&self, id: i64, list: &mut MutexGuard<Vec<Process>>, work: Option<usize>) -> bool {
        let mut stopping = false;
        for process in list.iter_mut() {
            if process.running() && work.is_none_or(|work| work == process.work) {
                process.abandoned = true;
                process.stop();
                stopping = true;
            }
        }
        if stopping {
            self.publish_processes(id, list);
        }
        stopping
    }

    fn all_processes(&self) -> Vec<Arc<Processes>> {
        let all = self.processes.lock().unwrap();
        all.values().map(Arc::clone).collect()
    }

    /// Stop every command. The end of each becomes a message, even if a call waits for it, as
    /// the call's agent may not live to read the result.
    pub(super) fn stop_processes(&self) {
        for processes in self.all_processes() {
            for process in processes.list.lock().unwrap().iter_mut() {
                process.caller = None;
                process.stop();
            }
        }
    }

    /// Wait until every command has ended and any message of that is saved. No other may start
    /// meanwhile.
    pub(super) fn await_processes(&self) {
        for processes in self.all_processes() {
            let list = processes.list.lock().unwrap();
            let running = |list: &mut Vec<Process>| list.iter().any(Process::running);
            drop(processes.ended.wait_while(list, running).unwrap());
        }
    }
}
