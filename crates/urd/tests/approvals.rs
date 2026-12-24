//! Exercise approvals through a real daemon and the tools it gives a scripted Claude Code.

mod common;

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::os::unix::fs::symlink;
use std::thread;

use serde_json::json;
use ur_protocol::{ApprovalMode, Decision, RequestBody, ResponseBody};

use common::{
    Agent, Client, install_skill, no, received, request, roots, scripted, session, until,
};

#[test]
fn manual_asks_before_changes_and_before_reading_outside() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    fs::write(paths.state().join("outside.txt"), "secret").unwrap();
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let project = paths.state().join("project").canonicalize().unwrap();
    symlink("..", project.join("up")).unwrap();

    // The list hears of it after the conversation.
    let asks = |asking| {
        until("the list showing whether a call waits", || {
            (session(&paths, "project-1").asking == asking).then_some(())
        });
    };

    // The file would exist if the call had run before the answer.
    let write = json!({"path":"a.txt", "content":"red"});
    let file = project.join("a.txt");
    let result = agent.decide(("write", &write), Decision::Allow, |approval| {
        assert!(!file.exists());
        assert_eq!(approval.path, file.display().to_string());
        assert_eq!(approval.arguments, write);
        asks(true);
    });
    assert_eq!(result.unwrap(), format!("Wrote {}.", file.display()));
    asks(false);

    // Reads and searches inside go ahead.
    let read = agent.call("read", &json!({"path":"a.txt"}));
    assert_eq!(read.unwrap(), "1\tred\n");
    let found = agent.call("grep", &json!({"pattern":"red"}));
    assert_eq!(found.unwrap(), "a.txt:1:red\n");

    let edit = json!({"path":"a.txt", "old_string":"red", "new_string":"blue"});
    let denied = agent.decide(("edit", &edit), no("Keep it."), |_| ());
    assert_eq!(denied.unwrap_err(), "the user denied this call: Keep it.");
    assert_eq!(fs::read_to_string(&file).unwrap(), "red");

    let outside = json!({"path":"up/outside.txt"});
    let denied = agent.decide(("read", &outside), no(""), |approval| {
        let target = project.parent().unwrap().join("outside.txt");
        assert_eq!(approval.path, target.display().to_string());
    });
    assert_eq!(denied.unwrap_err(), "the user denied this call");
    let read = agent.decide(("read", &outside), Decision::Allow, |_| ());
    assert_eq!(read.unwrap(), "1\tsecret\n");
    let search = json!({"pattern":"*", "path":".."});
    agent.decide(("glob", &search), no(""), |_| ()).unwrap_err();
}

#[test]
fn manual_lets_agents_read_the_users_skills_but_not_change_them() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let skills = paths.skills();
    install_skill(&skills, "plan", "Plan it.");
    let elsewhere = paths.state().join("elsewhere");
    install_skill(&elsewhere, "ship", "Ship it.");
    symlink(elsewhere.join("ship"), skills.join("ship")).unwrap();
    fs::write(elsewhere.join("secret.txt"), "secret").unwrap();
    symlink("../../../../elsewhere/secret.txt", skills.join("plan/leak")).unwrap();
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);

    for (name, text) in [("plan", "Plan it."), ("ship", "Ship it.")] {
        let folder = skills.join(name);
        let file = json!({"path":folder.join("SKILL.md")});
        let read = agent.call("read", &file).unwrap();
        assert!(read.contains(text), "{read}");
        let search = json!({"pattern":"it", "path":folder});
        agent.call("grep", &search).unwrap();
        let search = json!({"pattern":"*", "path":folder});
        agent.call("glob", &search).unwrap();
        let write = json!({"path":folder.join("SKILL.md"), "content":""});
        agent.decide(("write", &write), no(""), |_| ()).unwrap_err();
    }
    // Neither a link out of a skill nor what is beside a linked one is the skill's.
    for path in [skills.join("plan/leak"), elsewhere.join("secret.txt")] {
        let read = json!({"path":path});
        agent.decide(("read", &read), no(""), |_| ()).unwrap_err();
    }
}

#[test]
fn manual_asks_before_anything_goes_to_the_web() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let site = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/a", site.local_addr().unwrap());
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let search = json!({"query":"red"});
    agent
        .decide(("web_search", &search), no(""), |_| ())
        .unwrap_err();

    let fetch = json!({"url":url});
    let read = agent.decide(("web_fetch", &fetch), Decision::Allow, |approval| {
        assert_eq!(approval.path, "");
        assert_eq!(approval.arguments, fetch);
        site.set_nonblocking(true).unwrap();
        site.accept().unwrap_err();
        site.set_nonblocking(false).unwrap();
        thread::spawn(move || {
            let (mut stream, _) = site.accept().unwrap();
            let mut request = BufReader::new(&stream).lines().map(Result::unwrap);
            assert!(request.any(|line| line.is_empty()));
            write!(
                stream,
                "HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\nred"
            )
            .unwrap();
        });
    });
    assert_eq!(read.unwrap(), format!("{url}\n\nred"));
}

#[test]
fn yolo_asks_nothing_and_a_change_of_mode_applies_to_the_next_call() {
    let (_dir, paths) = roots();
    let daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Yolo);
    let write = json!({"path":"../a.txt", "content":"red"});
    agent.call("write", &write).unwrap();
    let session = agent.id;
    let mode = ApprovalMode::Manual;
    agent.accepted(RequestBody::SetApprovalMode { session, mode });
    agent.decide(("write", &write), no(""), |_| ()).unwrap_err();
    drop(daemon);
    let _daemon = scripted(&paths, &[]);
    assert_eq!(common::session(&paths, "project-1").mode, mode);
}

#[test]
fn a_call_ends_with_its_turn_and_is_answered_once() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let write = json!({"path":"a.txt", "content":"red"});
    let gone = ResponseBody::Error {
        message: "the call no longer waits for approval".into(),
    };
    let calling = agent.calling("write", &write);
    let withdrawn = agent.asked().remove(0);
    // One who opens the conversation now sees the call too.
    let mut late = Client::new(&paths);
    let session = agent.id;
    late.send(1, RequestBody::OpenConversation { session });
    while late.reply(1)
        != (ResponseBody::Approvals {
            approvals: vec![withdrawn.clone()],
        })
    {}
    agent.accepted(RequestBody::Interrupt { session, work: 1 });
    assert_eq!(agent.asked(), []);
    let ended = calling.join().unwrap().unwrap_err();
    assert!(ended.starts_with("your turn ended"), "{ended}");
    assert_eq!(agent.answer(&withdrawn, Decision::Allow), gone);
    let child = json!({"name":"late", "message":"one"});
    for (tool, arguments) in [
        ("read", json!({"path":"a.txt"})),
        ("create_session", child),
        ("set_directory", json!({"directory":"."})),
        ("shell_process", json!({"action":"list"})),
    ] {
        let idle = agent.call(tool, &arguments).unwrap_err();
        assert_eq!(idle, "tools only run during your turn");
    }

    // An answer to one call never reaches another.
    agent.work(2);
    let mut answered = None;
    let denied = agent.decide(("write", &write), no(""), |approval| {
        let old = RequestBody::AnswerApproval {
            session: 1,
            approval: withdrawn.id.clone(),
            decision: Decision::Allow,
        };
        assert_eq!(request(&paths, old), gone);
        answered = Some(approval.clone());
    });
    denied.unwrap_err();
    assert_eq!(agent.answer(&answered.unwrap(), Decision::Allow), gone);
    assert!(!paths.state().join("project/a.txt").exists());
}

#[test]
fn a_waiting_call_holds_up_no_other() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let writes = ["a.txt", "b.txt"].map(|path| json!({"path":path, "content":path}));
    let [a, b] = [&writes[0], &writes[1]].map(|write| {
        let calling = agent.calling("write", write);
        let asked = agent.asked();
        (calling, asked.last().unwrap().clone())
    });
    agent.call("glob", &json!({"pattern":"*.txt"})).unwrap();
    agent.answer(&b.1, Decision::Allow);
    b.0.join().unwrap().unwrap();
    assert_eq!(agent.asked(), std::slice::from_ref(&a.1));
    agent.answer(&a.1, no(""));
    a.0.join().unwrap().unwrap_err();
    assert!(paths.state().join("project/b.txt").exists());
}

#[test]
fn a_child_takes_its_parents_mode_and_manual_asks_to_start_one_outside() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    fs::create_dir(paths.state().join("project/sub")).unwrap();
    fs::create_dir(paths.state().join("other")).unwrap();
    let settings = common::allow_fixture(&paths);
    let child = |name, directory| {
        json!({"name":name, "message":"one", "harness":"pi", "directory":directory,
            "settings":settings})
    };
    agent
        .call("create_session", &child("inside", "sub"))
        .unwrap();
    assert_eq!(session(&paths, "inside").mode, ApprovalMode::Manual);
    // Its report ends the turn.
    received(&paths, "project", 2);
    agent.work(3);

    let outside = child("outside", "../other");
    let other = paths.state().join("other").canonicalize().unwrap();
    let denied = agent.decide(("create_session", &outside), no(""), |approval| {
        assert_eq!(approval.path, other.display().to_string());
        assert_eq!(approval.arguments["message"], "one");
    });
    denied.unwrap_err();
    let named = |name| {
        let mut sessions = common::sessions(&paths).into_iter();
        sessions.any(|session| session.name == name)
    };
    assert!(!named("outside"));
    let started = agent.decide(("create_session", &outside), Decision::Allow, |_| ());
    started.unwrap();
    assert!(named("outside"));
}
