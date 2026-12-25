//! Exercise what clients see of Git repositories through a real daemon and the tools it gives a
//! scripted agent.

mod common;

use std::fs;
use std::path::Path;
use std::process::Command;

use serde_json::json;
use ur_protocol::{ApprovalMode, Change, Comparison, GitRequest, RequestBody, ResponseBody};

use common::{Agent, Client, request, roots, scripted};

/// Runs Git in `directory` as its user does.
fn git(directory: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(["-c", "user.name=a", "-c", "user.email=a@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(directory)
        .output();
    let output = output.unwrap();
    assert!(output.status.success(), "{output:?}");
}

/// A client that watches repositories, as its request 1.
struct View(Client);

impl View {
    /// The path of each checkout of the next repository told of, whether it has changes, and
    /// how many of its commits are unmerged.
    fn next(&mut self) -> Vec<(String, bool, usize)> {
        let ResponseBody::Repository { repository, .. } = self.0.reply(1) else {
            panic!("expected a repository")
        };
        let checkouts = repository.checkouts.into_iter();
        checkouts
            .map(|checkout| (checkout.path, checkout.changed, checkout.unmerged))
            .collect()
    }

    /// Reads until the checkouts are as `expected`: a look can begin before the change that
    /// another then shows.
    fn until(&mut self, expected: &[(String, bool, usize)]) {
        while self.next() != expected {}
    }
}

#[test]
fn watchers_see_what_agents_change_in_every_checkout() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let agent = Agent::working(&paths, ApprovalMode::Yolo);
    // Not where the agent runs, as the scripted one leaves files there.
    let main = paths.state().join("main");
    fs::create_dir(&main).unwrap();
    let main = main.canonicalize().unwrap();
    git(&main, &["init", "--quiet", "--initial-branch=main"]);
    git(
        &main,
        &["commit", "--quiet", "--allow-empty", "--message=a"],
    );
    git(&main, &["worktree", "add", "--quiet", "../fix"]);
    let fix = main.parent().unwrap().join("fix");
    let state = |changed, unmerged| {
        [
            (main.display().to_string(), false, 0),
            (fix.display().to_string(), changed, unmerged),
        ]
    };

    let mut view = View(Client::new(&paths));
    view.0.send(1, RequestBody::Git(GitRequest::Watch));
    assert_eq!(view.0.reply(1), ResponseBody::SnapshotEnd);
    let directories = [&fix, &main, paths.state()].map(|path| path.display().to_string());
    let refresh = RequestBody::Git(GitRequest::Refresh {
        directories: directories.into(),
    });
    let mut asking = Client::new(&paths);
    asking.send(1, refresh);
    assert_eq!(asking.reply(1), ResponseBody::Accepted);
    assert_eq!(view.next(), state(false, 0));

    // One that comes later learns what is known.
    let mut late = View(Client::new(&paths));
    late.0.send(1, RequestBody::Git(GitRequest::Watch));
    assert_eq!(late.next(), state(false, 0));

    // The agent's own directory is in no repository.
    let write = json!({"path":fix.join("a.txt"), "content":"red\n"});
    agent.call("write", &write).unwrap();
    view.until(&state(true, 0));
    agent
        .call("set_directory", &json!({"directory":fix}))
        .unwrap();
    let commit = "git add a.txt && git -c user.name=a -c user.email=a@example.com \
        -c commit.gpgsign=false commit --quiet --message b";
    let commit = json!({"command":commit, "description":"Commit"});
    agent.call("shell", &commit).unwrap();
    view.until(&state(false, 1));
    // What nothing told of shows once the turn ends.
    fs::write(fix.join("b.txt"), "blue\n").unwrap();
    common::interrupt(&paths, agent.id);
    view.until(&state(true, 1));

    let changes = |comparison| {
        let list = GitRequest::ListChanges {
            directory: fix.display().to_string(),
            comparison,
        };
        let ResponseBody::Changes { files } = request(&paths, RequestBody::Git(list)) else {
            panic!("expected changes")
        };
        let files = files.into_iter().map(|file| (file.path, file.change));
        files.collect::<Vec<_>>()
    };
    let added = |path: &str| [(path.to_owned(), Change::Added)];
    assert_eq!(changes(Comparison::Branch), added("a.txt"));
    assert_eq!(changes(Comparison::Uncommitted), added("b.txt"));
    let read = GitRequest::ReadDiff {
        directory: fix.display().to_string(),
        comparison: Comparison::Uncommitted,
        path: "b.txt".into(),
        from: None,
    };
    let ResponseBody::Diff { diff } = request(&paths, RequestBody::Git(read)) else {
        panic!("expected a diff")
    };
    assert_eq!(diff.hunks[0].lines, ["+blue"]);
    let outside = GitRequest::ListChanges {
        directory: paths.state().display().to_string(),
        comparison: Comparison::Uncommitted,
    };
    let refused = request(&paths, RequestBody::Git(outside));
    assert!(matches!(refused, ResponseBody::Error { .. }));
}
