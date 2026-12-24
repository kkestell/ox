//! Exercise the skills users run through a real daemon and a scripted agent.

mod common;

use std::fs;

use serde_json::json;
use ur_protocol::{ApprovalMode, Attachments, Item, RequestBody, ResponseBody, SkillInfo};

use common::{
    Client, HARNESS, call, idle, install_skill, prompt, received, request, roots, scripted,
    sessions, started, starting,
};

fn refused(reply: ResponseBody) -> String {
    match reply {
        ResponseBody::Error { message } => message,
        reply => panic!("not refused: {reply:?}"),
    }
}

#[test]
fn a_command_gives_the_agent_the_skill_and_shows_what_the_user_typed() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let project = paths.state().join("project");
    install_skill(
        &paths.skills(),
        "plan",
        "---\ndescription: Plan work\nargument-hint: '[goal]'\n---\nPlan $ARGUMENTS.",
    );
    install_skill(&project.join(".ur/skills"), "ship", "Ship it.");
    let directory = project.display().to_string();
    let skill = |name: &str, description: &str, hint: &str| SkillInfo {
        name: name.into(),
        description: description.into(),
        hint: hint.into(),
    };
    assert_eq!(
        request(&paths, RequestBody::ListSkills { directory }),
        ResponseBody::Skills {
            skills: vec![skill("plan", "Plan work", "[goal]"), skill("ship", "", "")]
        }
    );

    let start = |text| starting(&paths, "project", HARNESS, &[], ApprovalMode::Yolo, text);
    let error = refused(request(&paths, start("/shp 2.0")));
    assert!(error.contains("there is no skill /shp"), "{error}");
    assert_eq!(sessions(&paths), []);
    let session = started(request(&paths, start("/ship 2.0")));
    let ran = &received(&paths, "project", 1)[0];
    assert!(ran.ends_with(r"\n\nShip it.\n\n2.0"), "{ran}");
    idle(&paths, session);
    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    let ResponseBody::Item {
        item: Item::Message(message),
        ..
    } = view.reply(1)
    else {
        panic!("no message first")
    };
    assert_eq!(message.text, "/ship 2.0");

    let send = |text| request(&paths, prompt(session, text));
    let error = refused(send("/clear"));
    assert!(error.contains("there is no skill /clear"), "{error}");
    assert_eq!(send("/etc/hosts is wrong"), ResponseBody::Accepted);
    assert_eq!(received(&paths, "project", 2)[1], "/etc/hosts is wrong");
}

#[test]
fn a_queued_command_runs_as_last_edited_with_the_skills_where_the_session_works() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let start = starting(&paths, "project", HARNESS, &[], ApprovalMode::Yolo, "wait");
    let session = started(request(&paths, start));
    received(&paths, "project", 1);
    let moved = paths.state().join("moved");
    install_skill(&moved.join(".ur/skills"), "ship", "Ship $ARGUMENTS.");
    assert!(matches!(
        request(&paths, prompt(session, "/ship one")),
        ResponseBody::Error { .. }
    ));
    call(
        &paths,
        "project",
        "set_directory",
        &json!({"directory":moved}),
    )
    .unwrap();

    let mut view = Client::new(&paths);
    view.send(1, RequestBody::OpenConversation { session });
    while view.reply(1) != ResponseBody::SnapshotEnd {}
    let queue = RequestBody::Send {
        session,
        text: "/ship one".into(),
        images: Attachments::default(),
        queued: true,
    };
    assert_eq!(request(&paths, queue), ResponseBody::Accepted);
    let queued = loop {
        if let ResponseBody::Waiting { prompts } = view.reply(1) {
            break prompts[0].id;
        }
    };
    let edit = |text: &str| {
        let edit = RequestBody::EditPrompt {
            session,
            prompt: queued,
            text: text.into(),
            images: Attachments::default(),
        };
        request(&paths, edit)
    };
    assert_eq!(edit("/ship two"), ResponseBody::Accepted);
    refused(edit("/shp three"));
    // It is the skill as it was then.
    fs::remove_dir_all(moved.join(".ur")).unwrap();
    // The agent answers this steer, which ends its turn.
    assert_eq!(
        request(&paths, prompt(session, "go")),
        ResponseBody::Accepted
    );
    let ran = &received(&paths, "project", 3)[2];
    assert!(ran.ends_with(r"\n\nShip two."), "{ran}");
}
