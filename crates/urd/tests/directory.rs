//! Exercise moves to another directory through a real daemon and the tools it gives a scripted
//! Claude Code.

mod common;

use std::fs;
use std::path::PathBuf;

use serde_json::{Value, json};
use ur_protocol::{Approval, ApprovalMode, Decision, Paths, RequestBody};

use common::{Agent, idle, no, received, roots, scripted, session, until};

/// Creates `name` beside the project or in it, and returns its canonical path.
fn folder(paths: &Paths, name: &str) -> PathBuf {
    let path = paths.state().join(name);
    fs::create_dir_all(&path).unwrap();
    path.canonicalize().unwrap()
}

fn to(directory: &str) -> Value {
    json!({"directory":directory})
}

fn directory(paths: &Paths) -> PathBuf {
    session(paths, "project-1").directory.into()
}

fn shell(agent: &Agent, command: &str) -> Result<String, String> {
    agent.call("shell", &json!({"command":command, "description":"Try it"}))
}

#[test]
fn every_tool_moves_and_the_agent_program_stays() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let [project, other] = ["project", "other"].map(|name| folder(&paths, name));
    let waits = "until [ -e go ]; do sleep 0.01; done; pwd > ended";
    let waits = json!({"command":waits, "description":"Wait", "background":true});
    agent.call("shell", &waits).unwrap();

    let moved = agent.call("set_directory", &to("../other")).unwrap();
    assert_eq!(
        moved,
        format!("Your working directory is now {}.", other.display())
    );
    let write = json!({"path":"a.txt", "content":"red"});
    agent.call("write", &write).unwrap();
    assert_eq!(fs::read_to_string(other.join("a.txt")).unwrap(), "red");
    let found = agent.call("grep", &json!({"pattern":"red"})).unwrap();
    assert_eq!(found, "a.txt:1:red\n");
    let here = format!("{}\n[exit code 0]", other.display());
    assert_eq!(shell(&agent, "pwd").unwrap(), here);
    for (path, why) in [("missing", "opening "), ("a.txt", "not a directory")] {
        let refused = agent.call("set_directory", &to(path)).unwrap_err();
        assert!(refused.starts_with(why), "{refused}");
    }
    assert_eq!(directory(&paths), other);

    // The command that was running stays where it started. Its end ends the turn.
    fs::write(project.join("go"), "").unwrap();
    until("the command ending", || {
        let ended = fs::read_to_string(project.join("ended")).ok()?;
        (ended == format!("{}\n", project.display())).then_some(())
    });
    received(&paths, "project", 2);
    // Work still under way would go on after the restart.
    idle(&paths, agent.id);

    // The next urd runs the agent where it started, and its tools where it moved.
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    let info = session(&paths, "project-1");
    assert_eq!(PathBuf::from(info.origin), project);
    assert_eq!(PathBuf::from(info.directory), other);
    agent.work(3);
    assert_eq!(shell(&agent, "pwd").unwrap(), here);
    let child = json!({"name":"kid", "message":"one", "harness":"pi"});
    agent.call("create_session", &child).unwrap();
    assert_eq!(PathBuf::from(session(&paths, "kid").origin), other);
}

#[test]
fn an_agent_can_leave_a_directory_that_is_gone() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    let [project, other] = ["project", "other"].map(|name| folder(&paths, name));
    agent.call("set_directory", &to("../other")).unwrap();
    fs::remove_dir(&other).unwrap();
    let session = agent.id;
    agent.accepted(RequestBody::StopSession { session });
    agent.work(2);
    let lost = shell(&agent, "pwd").unwrap_err();
    let running = format!("running bash in {}: ", other.display());
    assert!(lost.starts_with(&running), "{lost}");
    let back = to(&project.display().to_string());
    agent.call("set_directory", &back).unwrap();
    shell(&agent, "pwd").unwrap();
}

#[test]
fn manual_asks_before_leaving_the_current_directory() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let project = folder(&paths, "project");
    let sub = folder(&paths, "project/sub");
    let other = folder(&paths, "other");
    fs::write(project.join("a.txt"), "red").unwrap();
    let read = json!({"path":project.join("a.txt")});

    // Moving in needs no approval, and leaves the rest outside.
    agent.call("read", &read).unwrap();
    agent.call("set_directory", &to("sub")).unwrap();
    agent.decide(("read", &read), no(""), |_| ()).unwrap_err();
    let up = to("..");
    let denied = agent.decide(("set_directory", &up), no(""), |approval| {
        assert_eq!(approval.path, project.display().to_string());
    });
    denied.unwrap_err();
    assert_eq!(directory(&paths), sub);
    let moved = agent.decide(("set_directory", &up), Decision::Allow, |_| ());
    moved.unwrap();
    assert_eq!(directory(&paths), project);

    // A move the user allows from one directory never leaves another.
    let calling = agent.calling("set_directory", &to("../other"));
    let asked = agent.asked().remove(0);
    assert_eq!(asked.path, other.display().to_string());
    agent.call("set_directory", &to("sub")).unwrap();
    agent.answer(&asked, Decision::Allow);
    let stale = calling.join().unwrap().unwrap_err();
    assert_eq!(stale, "another call moved you while this one waited");
    assert_eq!(directory(&paths), sub);
}

#[test]
fn an_approval_holds_only_where_the_command_runs() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let project = folder(&paths, "project");
    let sub = folder(&paths, "project/sub");
    let here = |approval: &Approval| assert_eq!(approval.path, project.display().to_string());

    // A command stays where it started when its session moves.
    let reads = json!({"command":"cat", "description":"Read", "stdin":true, "background":true});
    let started = agent.decide(("shell", &reads), Decision::Allow, here);
    let started = started.unwrap();
    let id = started.strip_prefix("Process ").unwrap();
    let (id, _) = id.split_once(',').unwrap();
    agent.call("set_directory", &to("sub")).unwrap();
    let write = json!({"action":"write", "process_id":id, "text":"red"});
    let written = agent.decide(("shell_process", &write), Decision::Allow, here);
    assert_eq!(written.unwrap(), "Done.");

    // Another directory put at the same path is not the one the user saw.
    let touches = json!({"command":"touch ran", "description":"Touch"});
    let refused = agent.decide(("shell", &touches), Decision::Allow, |approval| {
        assert_eq!(approval.path, sub.display().to_string());
        fs::rename(&sub, project.join("aside")).unwrap();
        fs::create_dir(&sub).unwrap();
    });
    let replaced = format!("{} was replaced while this call waited", sub.display());
    assert_eq!(refused.unwrap_err(), replaced);
    assert!(!sub.join("ran").exists());
}
