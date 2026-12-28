//! The sessions' shell commands. They belong to their session, not to its agent process, so
//! they run on while the agent is parked.

use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use ox_protocol::{
    Caller, ChildExit, Output, ProcessCall, ProcessInfo, ProcessState, ShellCall, ToolCall,
};
use ox_shell::Shell;
use ox_tools::Plan;
use serde_json::Value;

use super::{Author, Message, Path, PathBuf, Permit, Sessions, approval, exit, permit, record};
use crate::told::now;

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
    caller: Option<Sender<Output>>,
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

    fn ran(&self) -> Output {
        Output::Ran {
            process: self.info.clone(),
            printed: self.shell.output(),
        }
    }
}

/// One session's commands, in the order they started.
#[derive(Default)]
pub(super) struct Processes {
    list: Mutex<Vec<Process>>,
    /// Told each time a command has ended and its result is delivered.
    ended: Condvar,
}

impl Processes {
    /// The commands, once every one has ended and any message of that is saved.
    fn ended(&self) -> MutexGuard<'_, Vec<Process>> {
        let running = |list: &mut Vec<Process>| list.iter().any(Process::running);
        let list = self.list.lock().unwrap();
        self.ended.wait_while(list, running).unwrap()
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

impl Sessions {
    fn processes(&self, id: i64) -> Arc<Processes> {
        Arc::clone(self.processes.lock().unwrap().entry(id).or_default())
    }

    /// Show the watchers `list`, the locked commands of session `id`.
    fn publish_processes(&self, id: i64, list: &MutexGuard<Vec<Process>>) {
        let processes = list.iter().map(|process| process.info.clone()).collect();
        self.publish(id, |info| info.processes = processes);
    }

    /// The file that holds all of the output of `process`, a command or a run of a job.
    pub(super) fn output_file(&self, process: &str) -> PathBuf {
        self.shells.join(format!("{process}.log"))
    }

    /// Whether `plan` only reads the output of one of session `id`'s own commands or jobs.
    pub(super) fn reads_output(&self, id: i64, plan: &Plan) -> bool {
        let processes = self.processes(id);
        let list = processes.list.lock().unwrap();
        let own = |process: &Process| self.output_file(&process.info.id) == plan.target();
        matches!(plan.call(), ToolCall::Read { .. } | ToolCall::Grep { .. })
            && (list.iter().any(own) || self.printed_by_job(id, plan.target()))
    }

    /// Run a shell command for the agent that is `caller`, once the user allows it in Manual.
    pub fn run_shell(self: &Arc<Self>, caller: &Caller, call: ShellCall) -> Result<Output> {
        ensure!(!call.description.trim().is_empty(), "description is blank");
        let (id, input) = self.holder(&caller.token)?;
        let directory = self.directory(id)?;
        let directory = Path::new(&directory);
        let approval = if self.manual(id)? {
            let arguments = serde_json::to_value(&call)?;
            Some(approval(&caller.call, "shell", directory, arguments))
        } else {
            None
        };
        let turn = permit(&input, approval)?;
        let (reply, result) = mpsc::channel();
        let reply = (!call.background).then_some(reply);
        let process = self.start_process(id, &turn, directory, call, reply)?;
        // Fails at once without a call to answer.
        let output = match result.recv_timeout(INLINE) {
            Ok(output) => output,
            Err(_) => self.detach(id, &process, &result)?,
        };
        Ok(record(&input, &turn, caller, output))
    }

    fn start_process(
        self: &Arc<Self>,
        id: i64,
        turn: &Permit,
        directory: &Path,
        call: ShellCall,
        caller: Option<Sender<Output>>,
    ) -> Result<String> {
        let _spawning = self.spawning.read().unwrap();
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        // Under the lock, so what ends the turn's commands finds this one or stops it here.
        ensure!(!turn.ended(), ENDED);
        if list.len() == KEPT {
            let ended = list.iter().position(|process| !process.running());
            list.remove(ended.with_context(|| {
                format!("{KEPT} commands are running: stop one before starting another")
            })?);
        }
        let process = uuid::Uuid::new_v4().to_string();
        let mut bash = self.program("bash", directory)?;
        bash.args(["-c", "--", &call.command]);
        let log = self.output_file(&process);
        let (sessions, ended) = (Arc::clone(self), process.clone());
        let shell = Shell::start(bash, call.stdin, &log, move |status| {
            sessions.process_ended(id, &ended, exit(status));
        })
        .with_context(|| format!("running bash in {}", directory.display()))?;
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
    fn detach(&self, id: i64, process: &str, result: &Receiver<Output>) -> Result<Output> {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        if let Ok(output) = result.try_recv() {
            return Ok(output);
        }
        let process = find(&mut list, process)?;
        process.caller = None;
        if process.info.state == ProcessState::Waiting {
            process.info.state = ProcessState::Background;
        }
        let output = process.ran();
        self.publish_processes(id, &list);
        Ok(output)
    }

    fn process_ended(self: &Arc<Self>, id: i64, process: &str, exit: ChildExit) {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        let process = find(&mut list, process).expect("a running command is kept");
        let stopped = process.info.state == ProcessState::Stopping;
        process.info.state = ProcessState::Ended {
            at: now(),
            exit,
            stopped,
        };
        self.repositories.changed(&process.directory);
        let printed = process.shell.output();
        if exit == ChildExit::Code(0) {
            self.opened_pulls(id, &process.info.command, &printed);
        }
        let mut wake = false;
        if let Some(caller) = process.caller.take() {
            let _ = caller.send(Output::Ran {
                process: process.info.clone(),
                printed,
            });
        } else if !process.abandoned {
            let message = Message {
                from: Author::Command {
                    work: process.work,
                    description: process.info.description.clone(),
                    process: process.info.id.clone(),
                    exit,
                    stopped,
                },
                text: printed,
                images: Vec::new(),
                skill: None,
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
            // Once oxd is stopping, this waits for its end: the next one wakes the agent.
            drop(self.spawning.read().unwrap());
            self.resume(id);
        }
    }

    /// List, read, write to or stop the commands of the session whose agent is `caller`. In
    /// Manual, the user must allow a write or a stop.
    pub fn manage_process(&self, caller: &Caller, call: &ProcessCall) -> Result<Output> {
        let (id, input) = self.holder(&caller.token)?;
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
            && self.manual(id)?
        {
            let mut arguments = serde_json::to_value(call)?;
            // An ID alone says nothing to the user.
            let mut list = processes.list.lock().unwrap();
            let process = find(&mut list, process)?;
            arguments["command"] = Value::from(&*process.info.command);
            arguments["description"] = Value::from(&*process.info.description);
            let directory = &process.directory;
            Some(approval(
                &caller.call,
                "shell_process",
                directory,
                arguments,
            ))
        } else {
            None
        };
        let turn = permit(&input, approval)?;
        let mut list = processes.list.lock().unwrap();
        let output = match call {
            ProcessCall::List => Output::Commands {
                processes: list.iter().map(|process| process.info.clone()).collect(),
            },
            ProcessCall::Read { process_id } => {
                let process = find(&mut list, process_id)?;
                Output::Checked {
                    process: process.info.clone(),
                    printed: process.shell.output(),
                }
            }
            ProcessCall::Write {
                process_id,
                text,
                close_stdin,
            } => {
                let process = find_running(&mut list, process_id)?;
                let shell = Arc::clone(&process.shell);
                let description = process.info.description.clone();
                drop(list);
                shell.write(text, *close_stdin, || turn.ended())?;
                return Ok(record(&input, &turn, caller, Output::Sent { description }));
            }
            ProcessCall::Stop { process_id } => {
                let process = find_running(&mut list, process_id)?;
                ensure!(!turn.ended(), ENDED);
                process.stop();
                let description = process.info.description.clone();
                self.publish_processes(id, &list);
                Output::Stopping { description }
            }
        };
        drop(list);
        Ok(record(&input, &turn, caller, output))
    }

    /// Stop a command of session `id`, unless it has ended.
    pub fn stop_process(&self, id: i64, process: &str) -> Result<()> {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        find(&mut list, process)?.stop();
        self.publish_processes(id, &list);
        Ok(())
    }

    /// The work that started each command of session `id` whose end will become a message.
    pub(super) fn awaited_processes(&self, id: i64) -> Vec<usize> {
        let processes = self.processes(id);
        let list = processes.list.lock().unwrap();
        let awaited = |process: &&Process| {
            process.running() && process.caller.is_none() && !process.abandoned
        };
        list.iter().filter(awaited).map(|p| p.work).collect()
    }

    /// Stop the running commands of session `id`, only those of `work` if it is given. No message
    /// tells of their end.
    pub(super) fn abandon_processes(&self, id: i64, work: Option<usize>) {
        let processes = self.processes(id);
        let mut list = processes.list.lock().unwrap();
        let mut stopping = false;
        for process in list.iter_mut() {
            if process.running() && work.is_none_or(|work| work == process.work) {
                process.abandoned = true;
                process.stop();
                stopping = true;
            }
        }
        if stopping {
            self.publish_processes(id, &list);
        }
    }

    /// Forget the commands of session `id`, all told to stop, and their output once they end.
    pub(super) fn drop_processes(&self, id: i64) {
        self.processes(id).ended().clear();
        self.processes.lock().unwrap().remove(&id);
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
            drop(processes.ended());
        }
    }
}
