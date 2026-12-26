//! The folders the user starts sessions in, which every client shares.

mod common;

use std::fs;

use common::{Client, HARNESS, request, roots, scripted};
use ox_protocol::{ApprovalMode, RequestBody, ResponseBody, Workspace, WorkspaceRequest};

#[test]
fn clients_share_the_workspaces_the_user_added_or_started_sessions_in() {
    let (dir, paths) = roots();
    let server = scripted(&paths, &[]);
    let mut list = Client::new(&paths);
    list.send(1, RequestBody::WatchSessions);
    let mut heard = || {
        loop {
            if let ResponseBody::Workspaces { workspaces } = list.reply(1) {
                return workspaces;
            }
        }
    };
    assert_eq!(heard(), []);

    let folder = dir.path().join("notes");
    fs::create_dir(&folder).unwrap();
    let path = folder.canonicalize().unwrap().display().to_string();
    let workspace = |name: Option<&str>| Workspace {
        path: path.clone(),
        name: name.map(Into::into),
    };
    let mut client = Client::new(&paths);
    let mut ask = |request| {
        client.send(2, RequestBody::Workspace(request));
        client.reply(2)
    };
    let add = || WorkspaceRequest::Add {
        path: folder.display().to_string(),
    };
    let named = |name: &str| WorkspaceRequest::Rename {
        path: path.clone(),
        name: Some(name.into()),
    };
    let remove = |path: &str| WorkspaceRequest::Remove { path: path.into() };
    assert_eq!(ask(add()), ResponseBody::Workspace { path: path.clone() });
    assert_eq!(heard(), [workspace(None)]);
    assert_eq!(ask(named("Notes")), ResponseBody::Accepted);
    assert_eq!(heard(), [workspace(Some("Notes"))]);
    // It is one already, and keeps its name.
    assert_eq!(ask(add()), ResponseBody::Workspace { path: path.clone() });
    assert_eq!(heard(), [workspace(Some("Notes"))]);
    let missing = dir.path().join("missing").display().to_string();
    let refused = ask(WorkspaceRequest::Add { path: missing });
    assert!(matches!(refused, ResponseBody::Error { .. }), "{refused:?}");

    let start = common::starting(&paths, "work", HARNESS, &[], ApprovalMode::Yolo, "begin");
    common::started(request(&paths, start));
    let origin = common::sessions(&paths).remove(0).origin;
    let both = heard();
    assert_eq!(both.len(), 2);
    assert!(both.iter().any(|workspace| workspace.path == origin));
    let refused = ask(remove(&origin));
    assert!(matches!(refused, ResponseBody::Error { .. }), "{refused:?}");

    drop(server);
    let _server = scripted(&paths, &[]);
    let removed = request(&paths, RequestBody::Workspace(remove(&path)));
    assert_eq!(removed, ResponseBody::Accepted);
    let mut late = Client::new(&paths);
    late.send(1, RequestBody::WatchSessions);
    let left = loop {
        if let ResponseBody::Workspaces { workspaces } = late.reply(1) {
            break workspaces;
        }
    };
    let left: Vec<_> = left.into_iter().map(|workspace| workspace.path).collect();
    assert_eq!(left, [origin]);
}
