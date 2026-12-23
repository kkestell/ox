//! Exercise approvals through a real daemon and the tools it gives a scripted Claude Code.

mod common;

use std::fs;
use std::os::unix::fs::symlink;
use std::thread;

use serde_json::{Value, json};
use ur_protocol::{Approval, ApprovalMode, Decision, Paths, RequestBody, ResponseBody};

use common::{Client, call, received, request, roots, scripted, session, start};

/// A session whose agent is at work, and the user's view of it.
struct Agent<'a> {
    paths: &'a Paths,
    id: i64,
    watch: Client,
}

impl<'a> Agent<'a> {
    fn working(paths: &'a Paths, mode: ApprovalMode) -> Self {
        let id = start(paths, "project", "claude", mode);
        let mut watch = Client::new(paths);
        let open = RequestBody::OpenConversation { session: id };
        watch.send(1, open);
        while watch.reply(1) != ResponseBody::SnapshotEnd {}
        let agent = Self { paths, id, watch };
        agent.work(1);
        agent
    }

    /// Gives the agent its prompt number `count`, which it works on until interrupted.
    fn work(&self, count: usize) {
        let text = "wait".into();
        let session = self.id;
        self.accepted(RequestBody::Send { session, text });
        received(self.paths, "project", count);
    }

    fn accepted(&self, body: RequestBody) {
        assert_eq!(request(self.paths, body), ResponseBody::Accepted);
    }

    fn call(&self, tool: &str, arguments: &Value) -> Result<String, String> {
        call(self.paths, "project", tool, arguments)
    }

    /// The calls waiting, once they change.
    fn asked(&mut self) -> Vec<Approval> {
        loop {
            if let ResponseBody::Approvals { approvals } = self.watch.reply(1) {
                return approvals;
            }
        }
    }

    fn answer(&self, approval: &Approval, decision: Decision) -> ResponseBody {
        let answer = RequestBody::AnswerApproval {
            session: self.id,
            approval: approval.id.clone(),
            decision,
        };
        request(self.paths, answer)
    }

    /// Has the agent call `tool` and the user give `decision` once `check` has seen the
    /// request. Returns what the agent is told.
    fn decide(
        &mut self,
        (tool, arguments): (&str, &Value),
        decision: Decision,
        check: impl FnOnce(&Approval),
    ) -> Result<String, String> {
        let paths = self.paths;
        thread::scope(|scope| {
            let calling = scope.spawn(|| call(paths, "project", tool, arguments));
            let [approval] = &*self.asked() else {
                panic!("expected one approval")
            };
            assert_eq!(approval.tool, tool);
            check(approval);
            assert_eq!(self.answer(approval, decision), ResponseBody::Accepted);
            assert_eq!(self.asked(), []);
            calling.join().unwrap()
        })
    }
}

fn no(reason: &str) -> Decision {
    Decision::Deny {
        reason: reason.into(),
    }
}

#[test]
fn manual_asks_before_changes_and_before_reading_outside() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    fs::write(paths.state().join("outside.txt"), "secret").unwrap();
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    let project = paths.state().join("project").canonicalize().unwrap();
    symlink("..", project.join("up")).unwrap();

    // The file would exist if the call had run before the answer.
    let write = json!({"path":"a.txt", "content":"red"});
    let file = project.join("a.txt");
    let result = agent.decide(("write", &write), Decision::Allow, |approval| {
        assert!(!file.exists());
        assert_eq!(approval.path, file.display().to_string());
        assert_eq!(approval.arguments, write);
        assert!(session(&paths, "project-1").asking);
    });
    assert_eq!(result.unwrap(), format!("Wrote {}.", file.display()));
    assert!(!session(&paths, "project-1").asking);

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
    let withdrawn = thread::scope(|scope| {
        let calling = scope.spawn(|| call(&paths, "project", "write", &write));
        let approval = agent.asked().remove(0);
        // One who opens the conversation now sees the call too.
        let mut late = Client::new(&paths);
        let session = agent.id;
        late.send(1, RequestBody::OpenConversation { session });
        while late.reply(1)
            != (ResponseBody::Approvals {
                approvals: vec![approval.clone()],
            })
        {}
        agent.accepted(RequestBody::Interrupt { session, work: 1 });
        assert_eq!(agent.asked(), []);
        let ended = calling.join().unwrap().unwrap_err();
        assert!(ended.starts_with("your turn ended"), "{ended}");
        approval
    });
    assert_eq!(agent.answer(&withdrawn, Decision::Allow), gone);
    let idle = agent.call("read", &json!({"path":"a.txt"})).unwrap_err();
    assert_eq!(idle, "tools only run during your turn");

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
    thread::scope(|scope| {
        let [a, b] = [&writes[0], &writes[1]].map(|write| {
            let calling = scope.spawn(|| call(&paths, "project", "write", write));
            let asked = agent.asked();
            (calling, asked.last().unwrap().clone())
        });
        agent.call("glob", &json!({"pattern":"*.txt"})).unwrap();
        agent.answer(&b.1, Decision::Allow);
        b.0.join().unwrap().unwrap();
        assert_eq!(agent.asked(), std::slice::from_ref(&a.1));
        agent.answer(&a.1, no(""));
        a.0.join().unwrap().unwrap_err();
    });
    assert!(paths.state().join("project/b.txt").exists());
}

#[test]
fn a_child_takes_its_parents_mode_and_manual_asks_to_start_one_outside() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let mut agent = Agent::working(&paths, ApprovalMode::Manual);
    fs::create_dir(paths.state().join("project/sub")).unwrap();
    fs::create_dir(paths.state().join("other")).unwrap();
    let child = |name, directory| json!({"name":name, "message":"one", "harness":"fixture", "directory":directory});
    agent
        .call("create_session", &child("inside", "sub"))
        .unwrap();
    assert_eq!(session(&paths, "inside").mode, ApprovalMode::Manual);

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
