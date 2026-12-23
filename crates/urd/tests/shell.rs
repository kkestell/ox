//! Exercise shell commands through a real daemon and the tools it gives a scripted Claude Code.

mod common;

use std::fs;
use std::path::PathBuf;

use serde_json::{Value, json};
use ur_protocol::{
    ApprovalMode, ChildExit, Decision, Output, Paths, ProcessInfo, ProcessState, RequestBody,
    ResponseBody, SessionState, Stop,
};

use common::{
    Agent, Client, call, called, no, prompt, received, request, roots, scripted, session, until,
};

/// Runs until the file `name` appears in the session's directory, then says so.
fn waits_for(name: &str) -> Value {
    let command = format!("until [ -e {name} ]; do sleep 0.01; done; echo saw {name}");
    json!({"command":command, "description":format!("Wait for {name}"), "background":true})
}

fn project(paths: &Paths) -> PathBuf {
    paths.state().join("project").canonicalize().unwrap()
}

fn processes(paths: &Paths) -> Vec<ProcessInfo> {
    session(paths, "project-1").processes
}

/// The latest command, once it has ended.
fn ended(paths: &Paths, index: usize) -> (ChildExit, bool) {
    until("the command ending", || {
        match processes(paths)[index].state {
            ProcessState::Ended { exit, stopped, .. } => Some((exit, stopped)),
            _ => None,
        }
    })
}

/// Lets the agent end its turn, its message number `count`.
fn finish(agent: &Agent, count: usize) {
    agent.accepted(prompt(agent.id, "finish"));
    received(agent.paths, "project", count);
}

fn idle(paths: &Paths) {
    until("the agent parking", || {
        let state = session(paths, "project-1").state;
        (state == SessionState::Stopped(Stop::Parked)).then_some(())
    });
}

const TERMINATED: ChildExit = ChildExit::Signal(15);

#[test]
fn a_command_answers_its_call_in_the_sessions_directory() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let shell = |command: &str| {
        let arguments = json!({"command":command, "description":"Try it"});
        agent.call("shell", &arguments)
    };
    let directory = project(&paths).display().to_string();
    let told = shell("pwd; echo problem >&2").unwrap();
    assert_eq!(told, format!("{directory}\nproblem\n[exit code 0]"));
    assert_eq!(shell("printf no; exit 3").unwrap_err(), "no\n[exit code 3]");
    assert_eq!(shell("kill -9 $$").unwrap_err(), "[signal 9]");
    assert_eq!(
        shell("-x").unwrap_err().lines().last(),
        Some("[exit code 127]")
    );
    let blank = json!({"command":"true", "description":" "});
    let blank = agent.call("shell", &blank).unwrap_err();
    assert_eq!(blank, "description is blank");
}

#[test]
fn what_a_call_did_reaches_the_user_and_outlives_the_daemon() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Yolo);
    let fail = json!({"command":"printf no; exit 3", "description":"Fail"});
    agent.call("shell", &fail).unwrap_err();
    let heard = agent.called();
    let (1, id, Output::Ran { process, printed }) = &heard else {
        panic!("{heard:?}")
    };
    assert_eq!((&**id, &**printed), ("call_shell", "no"));
    assert_eq!(process.description, "Fail");
    let exit = ChildExit::Code(3);
    assert!(matches!(process.state, ProcessState::Ended { exit: how, .. } if how == exit));

    let session = agent.id;
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    let mut watch = Client::new(&paths);
    watch.send(1, RequestBody::OpenConversation { session });
    assert_eq!(called(&mut watch), heard);
}

#[test]
fn manual_asks_before_a_command_and_before_changing_one() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let directory = project(&paths);
    let touch = json!({"command":"touch made", "description":"Make it"});
    let denied = agent.decide(("shell", &touch), no("Not now."), |approval| {
        assert_eq!(approval.path, directory.display().to_string());
        assert_eq!(approval.arguments["command"], "touch made");
    });
    assert_eq!(denied.unwrap_err(), "the user denied this call: Not now.");
    assert!(processes(&paths).is_empty() && !directory.join("made").exists());

    let wait = waits_for("go");
    let started = agent.decide(("shell", &wait), Decision::Allow, |_| ());
    let id = processes(&paths)[0].id.clone();
    assert!(
        started
            .unwrap()
            .starts_with(&format!("Process {id}, running:"))
    );
    let act = |action| json!({"action":action, "process_id":id});
    let read = agent.call("shell_process", &act("read")).unwrap();
    assert_eq!(read, format!("Process {id}, running:\n"));
    let stop = act("stop");
    let denied = agent.decide(("shell_process", &stop), no(""), |approval| {
        assert_eq!(approval.arguments["command"], wait["command"]);
        assert_eq!(approval.arguments["description"], wait["description"]);
    });
    denied.unwrap_err();
    assert_eq!(processes(&paths)[0].state, ProcessState::Background);
    let stopped = agent.decide(("shell_process", &stop), Decision::Allow, |_| ());
    stopped.unwrap();
    assert_eq!(ended(&paths, 0), (TERMINATED, true));
}

#[test]
fn manual_lets_a_session_read_only_its_own_commands_output() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let print = json!({"command":"seq 10000", "description":"Count"});
    let told = agent.decide(("shell", &print), Decision::Allow, |_| ());
    let told = told.unwrap();
    assert!(!told.contains("\n5000\n"));
    let (_, rest) = told.split_once("All of it is in ").unwrap();
    let (log, _) = rest.split_once("]\n").unwrap();
    let read = json!({"path":log, "offset":5000, "limit":1});
    let read = agent.call("read", &read).unwrap();
    assert!(read.starts_with("5000\t5000\n"), "{read}");
    agent
        .call("grep", &json!({"pattern":"^5000$", "path":log}))
        .unwrap();

    let write = json!({"path":log, "content":""});
    agent.decide(("write", &write), no(""), |_| ()).unwrap_err();
    let other = paths.shell().join("other.log");
    fs::write(&other, "secret").unwrap();
    let other = json!({"path":other});
    agent.decide(("read", &other), no(""), |_| ()).unwrap_err();
}

#[test]
fn a_command_runs_on_after_five_seconds_and_its_end_wakes_a_parked_agent() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &["--park-after", "1"]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let mut wait = waits_for("go");
    wait["background"] = json!(false);
    let told = agent.call("shell", &wait).unwrap();
    let id = processes(&paths)[0].id.clone();
    assert!(
        told.starts_with(&format!("Process {id}, running:")),
        "{told}"
    );
    finish(&agent, 2);
    idle(&paths);
    assert_eq!(processes(&paths)[0].state, ProcessState::Background);
    fs::write(project(&paths).join("go"), "").unwrap();
    let told = received(&paths, "project", 3).remove(2);
    assert!(told.starts_with("Your shell command “Wait for go” has ended."));
    let end = format!("Process {id}, exit code 0:\\nsaw go\\n");
    assert!(told.ends_with(&end), "{told}");
}

#[test]
fn an_interrupt_stops_the_turns_commands_and_holds_word_of_earlier_ones() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    agent.call("shell", &waits_for("first")).unwrap();
    finish(&agent, 2);
    agent.work(3);
    agent.call("shell", &waits_for("second")).unwrap();
    let session = agent.id;
    agent.accepted(RequestBody::Interrupt { session, work: 2 });
    assert_eq!(ended(&paths, 1), (TERMINATED, true));
    assert_eq!(processes(&paths)[0].state, ProcessState::Background);

    fs::write(project(&paths).join("first"), "").unwrap();
    assert_eq!(ended(&paths, 0), (ChildExit::Code(0), false));
    agent.work(5);
    let told = received(&paths, "project", 5);
    assert!(told[3].contains("saw first"), "{told:?}");
    assert_eq!(told[4], "wait");
    assert!(!told.concat().contains("second"), "{told:?}");
}

#[test]
fn stop_and_archive_end_every_command() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &["--park-after", "1"]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    agent.call("shell", &waits_for("first")).unwrap();
    finish(&agent, 2);
    idle(&paths);
    agent.work(3);
    let session = agent.id;
    agent.accepted(RequestBody::StopSession { session });
    assert_eq!(ended(&paths, 0), (TERMINATED, true));

    let refused = ResponseBody::Error {
        message: "session is not running".into(),
    };
    until("the agent stopping", || {
        let state = common::session(&paths, "project-1").state;
        (state == SessionState::Stopped(Stop::User)).then_some(())
    });
    let stop = || request(&paths, RequestBody::StopSession { session });
    assert_eq!(stop(), refused);

    // One whose agent is parked too, which it pauses like any other.
    agent.work(4);
    agent.call("shell", &waits_for("second")).unwrap();
    finish(&agent, 5);
    idle(&paths);
    assert!(!common::session(&paths, "project-1").paused);
    assert_eq!(stop(), ResponseBody::Accepted);
    assert!(common::session(&paths, "project-1").paused);
    assert_eq!(ended(&paths, 1), (TERMINATED, true));

    agent.work(6);
    agent.call("shell", &waits_for("third")).unwrap();
    finish(&agent, 7);
    idle(&paths);
    let archived = true;
    agent.accepted(RequestBody::ArchiveSession { session, archived });
    assert_eq!(ended(&paths, 2), (TERMINATED, true));
    assert_eq!(received(&paths, "project", 7).len(), 7);
}

#[test]
fn a_command_ends_with_its_daemon_and_the_next_tells_the_agent() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &["--park-after", "1"]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let record = json!({"command":"echo $$ > pid; echo begun; sleep 1000; true",
        "description":"Sleep", "background":true});
    agent.call("shell", &record).unwrap();
    let file = project(&paths).join("pid");
    let pid = until("the command starting", || {
        let text = fs::read_to_string(&file).ok()?;
        text.strip_suffix('\n')?.parse().ok()
    });
    finish(&agent, 2);
    idle(&paths);
    drop(daemon);
    rustix::process::test_kill_process(common::pid(pid)).unwrap_err();

    let _daemon = scripted(&paths, &[]);
    let told = received(&paths, "project", 3).remove(2);
    assert!(told.contains("stopped, signal 15:\\nbegun"), "{told}");
    assert_eq!(processes(&paths), []);
    assert_eq!(fs::read_dir(paths.shell()).unwrap().count(), 0);
}

#[test]
fn a_daemon_that_stops_during_a_call_tells_the_agent_of_its_command() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let sleep = json!({"command":"echo begun; touch up; sleep 1000", "description":"Sleep"});
    let calling = agent.calling("shell", &sleep);
    let up = project(&paths).join("up");
    until("the command starting", || up.exists().then_some(()));
    drop(daemon);
    // The agent is gone, so what its call returns reaches no one.
    let _ = calling.join();

    let _daemon = scripted(&paths, &[]);
    let told = received(&paths, "project", 3);
    assert!(told[1].starts_with("Ur restarted"), "{told:?}");
    assert!(told[2].contains("stopped, signal 15:\\nbegun"), "{told:?}");
}

#[test]
fn a_command_takes_input_and_only_its_own_session_reaches_it() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let cat = json!({"command":"cat", "description":"Echo", "background":true, "stdin":true});
    agent.call("shell", &cat).unwrap();
    let id = processes(&paths)[0].id.clone();
    let write = json!({"action":"write", "process_id":id, "text":"red", "close_stdin":true});

    let mode = ApprovalMode::Yolo;
    let other = common::starting(&paths, "other", "claude", &[], mode, "wait");
    common::started(request(&paths, other));
    received(&paths, "other", 1);
    let foreign = call(&paths, "other", "shell_process", &write).unwrap_err();
    assert_eq!(foreign, format!("no process {id}"));

    let mut long = write.clone();
    long["text"] = json!("x".repeat(16 * 1024 + 1));
    let refused = agent.call("shell_process", &long).unwrap_err();
    assert_eq!(refused, "text is over 16384 bytes");
    assert_eq!(agent.call("shell_process", &write).unwrap(), "Done.");
    assert_eq!(ended(&paths, 0), (ChildExit::Code(0), false));
    // Word of its end ended the turn.
    received(&paths, "project", 2);
    let transcript = json!({"session":agent.id});
    let transcript = call(&paths, "other", "read_session", &transcript).unwrap();
    let told = "Shell command “Echo” ended: exit code 0\n";
    assert!(transcript.contains(told), "{transcript}");
    assert!(!transcript.contains("\nred"), "{transcript}");
    agent.work(3);
    let list = agent.call("shell_process", &json!({"action":"list"}));
    let list: Value = serde_json::from_str(&list.unwrap()).unwrap();
    assert_eq!(
        (&list["process_id"], &list["state"]),
        (&json!(id), &json!("exit code 0"))
    );
    let read = json!({"action":"read", "process_id":id});
    let read = agent.call("shell_process", &read).unwrap();
    assert_eq!(read, format!("Process {id}, exit code 0:\nred"));
    let late = agent.call("shell_process", &write).unwrap_err();
    assert_eq!(late, "the command has ended");
}

#[test]
fn the_user_can_stop_a_command_and_the_agent_hears_of_it() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    agent.call("shell", &waits_for("go")).unwrap();
    let stop = |process: &str| {
        let (session, process) = (agent.id, process.into());
        request(&paths, RequestBody::StopProcess { session, process })
    };
    let id = processes(&paths)[0].id.clone();
    assert_eq!(stop(&id), ResponseBody::Accepted);
    let told = received(&paths, "project", 2).remove(1);
    assert!(told.contains("stopped, signal 15"), "{told}");
    let message = "no process gone".into();
    assert_eq!(stop("gone"), ResponseBody::Error { message });
}
