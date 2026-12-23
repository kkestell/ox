//! Ask scripted agent programs for their models through a real daemon.

mod common;

use std::fs;
use std::path::PathBuf;

use rustix::process::{Signal, test_kill_process};
use ur_protocol::{Choice, Model, Paths, RequestBody, ResponseBody};

use common::{Client, pid, request, roots, scripted, sessions, until};

fn ask(harness: &str) -> RequestBody {
    RequestBody::ListModels {
        harness: harness.into(),
    }
}

/// The directory of the scripted ACP agent, where it runs to list its models.
fn home(paths: &Paths) -> PathBuf {
    let home = paths.data().join("fixture");
    fs::create_dir_all(&home).unwrap();
    home
}

/// Has a client ask an agent that doesn't answer, and returns both once the agent runs.
fn unanswered(paths: &Paths) -> (Client, u32) {
    let home = home(paths);
    fs::write(home.join("hang"), []).unwrap();
    let client = Client::new(paths);
    client.send(1, ask("fixture"));
    let agent = until("the agent hanging", || {
        fs::read_to_string(home.join("hanging"))
            .ok()?
            .trim()
            .parse()
            .ok()
    });
    (client, agent)
}

fn gone(agent: u32) {
    until("the agent ending", || {
        test_kill_process(pid(agent)).is_err().then_some(())
    });
}

#[test]
fn an_agent_lists_its_models_with_the_efforts_of_each() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let model = |id: &str, name: &str, efforts: &[&str]| Model {
        id: id.into(),
        name: name.into(),
        efforts: (efforts.iter())
            .map(|&effort| Choice {
                value: effort.into(),
                name: effort.into(),
            })
            .collect(),
    };
    let models = vec![
        model("fixture", "fixture", &["off"]),
        model(
            "reflect",
            "Reflect",
            &["off", "minimal", "low", "medium", "high"],
        ),
    ];
    assert_eq!(
        request(&paths, ask("fixture")),
        ResponseBody::Models { models }
    );
    // It leaves neither a session nor a conversation.
    assert_eq!(sessions(&paths), []);
    let deleted = fs::read_to_string(home(&paths).join("deleted")).unwrap();
    assert_eq!(deleted.lines().count(), 1);
}

#[test]
fn an_agent_that_cannot_list_its_models_says_why() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let refused = |harness| match request(&paths, ask(harness)) {
        ResponseBody::Error { message } => message,
        reply => panic!("unexpected reply: {reply:?}"),
    };
    assert!(refused("missing").starts_with("no agent missing"));
    fs::write(home(&paths).join("fail"), []).unwrap();
    let failure = refused("fixture");
    assert!(failure.contains("Code(1) fixture failed"), "{failure}");
    fs::remove_file(paths.state().join("agent")).unwrap();
    assert_eq!(refused("fixture"), "agent not found on PATH");
}

#[test]
fn an_unanswered_list_delays_no_other_request_and_ends_with_its_client() {
    let (_dir, paths) = roots();
    let _daemon = scripted(&paths, &[]);
    let (mut client, agent) = unanswered(&paths);
    client.send(2, RequestBody::ListHarnesses);
    assert!(matches!(client.reply(2), ResponseBody::Harnesses { .. }));
    test_kill_process(pid(agent)).unwrap();
    drop(client);
    gone(agent);
}

#[test]
fn an_unanswered_list_ends_with_urd() {
    let (_dir, paths) = roots();
    let mut daemon = scripted(&paths, &[]);
    let (_client, agent) = unanswered(&paths);
    daemon.signal(Signal::TERM);
    daemon.wait();
    test_kill_process(pid(agent)).unwrap_err();
}
