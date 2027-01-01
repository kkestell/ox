//! The agent and its adapter together, against providers and a tool server of the test's own.

mod provider;
mod session;

use std::fs;
use std::io::{Cursor, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use ox_harness::{Change, ImageData, ImageType, Item, Outcome, ToolStatus};
use serde_json::{Value, json};

use self::provider::{Fake, model};
use self::session::Session;
use crate::accounts::{Accounts, ChatGpt, Vault};
use crate::provider::{Provider, Providers};
use crate::responses;
use crate::{adapter, agent};

#[test]
fn only_chatgpt_requires_every_shell_argument() {
    let tools = [
        json!({"name":"shell", "strict":false, "parameters":{
        "properties":{"command":{"type":"string"}, "description":{"type":"string"},
            "background":{"type":"boolean"}, "stdin":{"type":"boolean"}},
        "required":["command", "description"]}}),
        json!({"name":"read", "strict":false}),
    ];
    let request = |provider| responses::body(provider, ("one", ""), "id", "", &tools, &[]);
    let chat = request(Provider::ChatGpt);
    let shell = &chat["tools"][0];
    assert_eq!(shell["strict"], true);
    let mut required = shell["parameters"]["required"].as_array().unwrap().clone();
    required.sort_by_key(Value::to_string);
    assert_eq!(required, ["background", "command", "description", "stdin"]);
    assert_eq!(chat["tools"][1], tools[1]);
    for provider in [Provider::OpenCodeGo, Provider::OpenRouter] {
        assert_eq!(request(provider)["tools"], json!(tools));
    }
}

/// Give the harness with its files in `home` an account with `OpenCode` Go.
fn subscribe(home: &Path) {
    let key = |accounts: &mut Accounts| {
        accounts.opencode_go = Some("key".into());
        Ok(())
    };
    Vault::new(home).update(key).unwrap();
}

fn said(text: &str) -> Value {
    json!({"type":"message", "id":"msg_1", "role":"assistant", "status":"completed",
        "content":[{"type":"output_text", "text":text, "annotations":[]}]})
}

fn thought() -> Value {
    json!({"type":"reasoning", "id":"rs_1", "summary":[], "encrypted_content":"secret"})
}

fn call(id: &str, name: &str, arguments: &str) -> Value {
    json!({"type":"function_call", "id":"fc_1", "call_id":id, "name":name, "arguments":arguments})
}

fn text(content: &str, complete: bool) -> Item {
    Item::Text {
        text: content.into(),
        thinking: false,
        complete,
    }
}

/// The input items of `request` with the type `kind`.
fn inputs<'a>(request: &'a Value, kind: &str) -> Vec<&'a Value> {
    let input = request["input"].as_array().unwrap();
    input.iter().filter(|item| item["type"] == kind).collect()
}

#[test]
fn a_turn_runs_the_models_calls_and_gives_it_their_results() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 100_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("Go");
    let request = fake.request();
    assert_eq!(request["model"], "one");
    assert_eq!(request["reasoning"]["effort"], "medium");
    assert_eq!(request["tools"][0]["name"], "look");
    let instructions = request["instructions"].as_str().unwrap();
    assert!(instructions.contains("Know this."), "{instructions}");
    fake.event(json!({"type":"response.reasoning_summary_text.delta", "delta":"Hm"}));
    fake.item(&thought());
    fake.event(json!({"type":"response.output_text.delta", "delta":"Look"}));
    fake.event(json!({"type":"response.output_text.delta", "delta":"ing."}));
    fake.item(&said("Looking."));
    // The tool server answers neither look before it has both.
    fake.item(&call("a", "look", "{\"at\":1}"));
    fake.item(&call("b", "look", ""));
    fake.item(&call("c", "change", "{"));
    fake.complete(10);

    let request = fake.request();
    let reasoning = json!({"type":"reasoning", "summary":[], "encrypted_content":"secret"});
    assert_eq!(inputs(&request, "reasoning"), [&reasoning]);
    let calls = inputs(&request, "function_call");
    assert!(calls.iter().all(|call| call.get("id").is_none()));
    let outputs = inputs(&request, "function_call_output");
    let mut ids: Vec<_> = outputs.iter().map(|output| &output["call_id"]).collect();
    // The looks end in either order.
    ids[..2].sort_by_key(|id| id.as_str());
    assert_eq!(ids, ["a", "b", "c"]);
    fake.answer("Done.");
    assert_eq!(session.finish(), Outcome::Completed);

    let [_, thinking, looking, tools @ .., done] = &*session.items else {
        panic!("{:?}", session.items)
    };
    assert!(matches!(
        thinking,
        Item::Text {
            thinking: true,
            complete: true,
            ..
        }
    ));
    assert_eq!(*looking, text("Looking.", true));
    assert_eq!(*done, text("Done.", true));
    let statuses = tools.iter().map(|tool| match tool {
        Item::Tool {
            id, status, result, ..
        } => {
            // The tool server returns the ID it got with the call.
            let own = result[0]["text"] == *id;
            assert_eq!(own, *status == ToolStatus::Succeeded);
            *status
        }
        _ => panic!("{tool:?}"),
    });
    let expected = [
        ToolStatus::Succeeded,
        ToolStatus::Succeeded,
        ToolStatus::Failed,
    ];
    assert!(statuses.eq(expected));
}

#[test]
fn a_steer_reaches_the_model_before_the_turn_ends() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 100_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("Go");
    fake.request();
    session.steer(7, "Wait");
    fake.answer("Done.");
    let request = fake.request();
    let messages = inputs(&request, "message");
    assert_eq!(messages.last().unwrap()["content"][0]["text"], "Wait");
    fake.answer("Waiting.");
    assert_eq!(session.finish(), Outcome::Completed);
    assert_eq!(session.taken, [7]);
}

/// Waits for the tool server with its files in `home` to make the file `name`.
fn made(home: &Path, name: &str) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !home.join(name).exists() {
        assert!(Instant::now() < deadline, "{name} never came");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn an_interrupted_turn_stays_in_the_conversation() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 100_000), model("two", 100_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("Go");
    fake.request();
    fake.item(&thought());
    // This tool never answers.
    fake.item(&call("a", "hang", "{}"));
    fake.complete(10);
    made(home.path(), "hanging");
    session.interrupt();
    assert_eq!(session.finish(), Outcome::Interrupted);
    made(home.path(), "cancelled");

    session.prompt("Again");
    let request = fake.request();
    let outputs = inputs(&request, "function_call_output");
    assert_eq!(outputs.len(), 1);
    fake.event(json!({"type":"response.output_text.delta", "delta":"I was"}));
    session.until(|change| matches!(change, Change::Add(Item::Text { .. })));
    session.interrupt();
    assert_eq!(session.finish(), Outcome::Interrupted);
    fake.close();

    // Another process, on another model, which can't read the thoughts of the first.
    drop(session);
    let mut session = Session::start(home.path(), &fake, 1);
    session.configure("model", "opencode-go/two");
    session.prompt("Go on");
    let request = fake.request();
    assert_eq!(request["model"], "two");
    assert_eq!(inputs(&request, "reasoning"), [] as [&serde_json::Value; 0]);
    let messages = inputs(&request, "message");
    let texts: Vec<_> = messages
        .iter()
        .map(|message| &message["content"][0]["text"])
        .collect();
    assert_eq!(texts, ["Go", "Again", "I was", "Go on"]);
    fake.answer("Done.");
    assert_eq!(session.finish(), Outcome::Completed);
}

#[test]
fn an_answer_that_breaks_off_is_asked_for_again() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 100_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("Go");
    let first = fake.request();
    fake.event(json!({"type":"response.output_text.delta", "delta":"Do"}));
    fake.close();
    assert_eq!(fake.request(), first);
    fake.answer("Done.");
    assert_eq!(session.finish(), Outcome::Completed);
    assert_eq!(session.items[1..], [text("Do", false), text("Done.", true)]);

    session.prompt("More");
    fake.request();
    let error = json!({"code":"usage_limit_reached", "message":"No more today."});
    fake.event(json!({"type":"response.failed", "response":{"error":error}}));
    fake.close();
    assert_eq!(session.finish(), Outcome::Failed("No more today.".into()));
}

#[test]
fn a_long_conversation_goes_on_from_a_summary() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 1_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("First");
    fake.request();
    fake.item(&said("Yes?"));
    fake.complete(896);
    assert_eq!(session.finish(), Outcome::Completed);
    assert_eq!(session.context, Some(90));

    session.prompt("Second");
    let request = fake.request();
    assert_eq!(inputs(&request, "message").len(), 4);
    fake.item(&said("They said First."));
    fake.complete(990);
    let request = fake.request();
    let messages = inputs(&request, "message");
    let [prompt, summary] = &*messages else {
        panic!("{messages:?}")
    };
    let summary = summary["content"][0]["text"].as_str().unwrap();
    assert!(summary.contains("They said First."), "{summary}");
    assert_eq!(prompt["content"][0]["text"], "Second");
    // The request for the summary doesn't count.
    assert_eq!(session.context, Some(90));
    fake.answer("Done.");
    assert_eq!(session.finish(), Outcome::Completed);
    assert_eq!(session.context, Some(1));
    // Nobody asked for the summary.
    assert_eq!(session.items.last(), Some(&text("Done.", true)));
    assert_eq!(session.items.len(), 3);
}

/// The event that answers a question for a conversation on `model`, whose provider `fake` is.
fn ask(home: &Path, fake: &Fake, model: &str) -> thread::JoinHandle<String> {
    let launch = adapter::ask(home, model, "Be brief.", "Why?");
    let addresses = fake.addresses();
    thread::spawn(move || {
        let mut output = Vec::new();
        let input = Cursor::new(launch.first);
        agent::serve(input, &mut output, &addresses, &[Duration::ZERO]).unwrap();
        String::from_utf8(output).unwrap()
    })
}

#[test]
fn a_question_goes_to_a_small_model_of_the_same_provider_once() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 1_000), model("gpt-luna", 1_000)]));
    let answer = ask(home.path(), &fake, "opencode-go/one");
    let request = fake.request();
    assert_eq!(request["model"], "gpt-luna");
    assert_eq!(request["reasoning"]["effort"], "low");
    assert_eq!(request["instructions"], "Be brief.");
    assert_eq!(request["tools"], json!([]));
    assert_eq!(inputs(&request, "message")[0]["content"][0]["text"], "Why?");
    fake.answer("So.");
    let answer = adapter::answered(&answer.join().unwrap()).unwrap();
    assert_eq!(answer.as_deref(), Some("So."));

    // Without a small one it goes to the conversation's own. One that breaks off isn't repeated.
    let fake = Fake::start(json!([model("one", 1_000), model("two", 1_000)]));
    let answer = ask(home.path(), &fake, "opencode-go/two");
    assert_eq!(fake.request()["model"], "two");
    fake.close();
    adapter::answered(&answer.join().unwrap()).unwrap_err();
    assert!(!home.path().join("sessions").exists());
}

#[test]
fn only_a_model_that_sees_gets_images() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let mut blind = model("blind", 100_000);
    blind["modalities"]["input"] = json!(["text"]);
    let fake = Fake::start(json!([model("one", 100_000), blind]));
    let mut session = Session::start(home.path(), &fake, 1);
    let image = ImageData {
        media_type: ImageType::Png,
        base64: "AAAA".into(),
    };
    session.prompt_with("", &[image]);
    let content = fake.request()["input"][0]["content"].take();
    let url = "data:image/png;base64,AAAA";
    assert_eq!(
        content,
        json!([{"type":"input_image", "detail":"auto", "image_url":url}])
    );
    fake.answer("A cat.");
    session.finish();
    session.configure("model", "opencode-go/blind");
    session.prompt("Sure?");
    assert_eq!(
        fake.request()["input"][0]["content"][0]["type"],
        "input_text"
    );
    fake.answer("No.");
    session.finish();
}

/// Have the model call `see` twice, and give the request that follows.
fn see_twice(fake: &Fake) -> Value {
    fake.item(&call("a", "see", "{}"));
    fake.item(&call("b", "see", "{}"));
    fake.complete(10);
    fake.request()
}

#[test]
fn each_image_a_tool_returns_comes_with_what_its_call_said() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 100_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("Go");
    fake.request();
    let request = see_twice(&fake);
    let input = request["input"].as_array().unwrap();
    let [.., first, second, one, two] = &**input else {
        panic!("{input:?}")
    };
    // The calls end in either order.
    let mut ids = [first, second].map(|output| output["call_id"].as_str().unwrap());
    ids.sort_unstable();
    assert_eq!(ids, ["a", "b"]);
    for (output, message) in [(first, one), (second, two)] {
        let said = output["output"].as_str().unwrap();
        let url = format!("data:image/png;base64,{said}");
        assert_eq!(message["content"][0]["image_url"], url);
        let text = message["content"][1]["text"].as_str().unwrap();
        assert!(text.ends_with(said), "{text}");
    }
    fake.answer("Two cats.");
    assert_eq!(session.finish(), Outcome::Completed);
    // The page would get the images with every opening of the session.
    let results = session.items.iter().filter_map(|item| match item {
        Item::Tool { result, .. } => Some(result.len()),
        _ => None,
    });
    assert!(results.eq([1, 1]));
}

#[test]
fn an_image_the_provider_refuses_leaves_the_session_usable() {
    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let fake = Fake::start(json!([model("one", 100_000)]));
    let mut session = Session::start(home.path(), &fake, 1);
    let images = |request: &Value| request.to_string().matches("input_image").count();
    session.prompt("Go");
    fake.request();
    see_twice(&fake);
    fake.answer("Two cats.");
    session.finish();

    session.prompt("Again");
    fake.request();
    assert_eq!(images(&see_twice(&fake)), 4);
    let error = json!({"code":"invalid_image", "message":"Not an image."});
    fake.event(json!({"type":"response.failed", "response":{"error":error}}));
    fake.close();
    assert_eq!(session.finish(), Outcome::Failed("Not an image.".into()));

    // Those it answered stay, in this process and the next.
    session.prompt("Go on");
    let request = fake.request();
    assert_eq!(images(&request), 2);
    assert_eq!(request.to_string().matches("Left out").count(), 2);
    fake.answer("Done.");
    session.finish();
    drop(session);
    let mut session = Session::start(home.path(), &fake, 1);
    session.prompt("And on");
    assert_eq!(images(&fake.request()), 2);
    fake.answer("Done.");
    session.finish();
}

#[test]
fn an_expired_sign_in_is_renewed_and_its_models_outlast_an_outage() {
    let home = tempfile::tempdir().unwrap();
    let vault = Vault::new(home.path());
    let old = ChatGpt {
        access: "old".into(),
        refresh: "kept".into(),
        expires: 0,
        account: "me".into(),
    };
    let sign_in = |accounts: &mut Accounts| {
        accounts.chatgpt = Some(old);
        Ok(())
    };
    vault.update(sign_in).unwrap();
    let fake = Fake::start(json!([]));
    let providers = Providers::new(home.path(), fake.addresses());
    let models = providers.models().unwrap();
    let ids: Vec<_> = models.iter().map(|model| &*model.id).collect();
    assert_eq!(ids, ["chatgpt/gpt"]);
    let new = vault.read().unwrap().chatgpt.unwrap();
    assert_eq!((&*new.refresh, &*new.account), ("kept", "you"));
    assert_ne!(new.access, "old");

    let mut nowhere = fake.addresses();
    nowhere.chatgpt = "http://127.0.0.1:1".into();
    let providers = Providers::new(home.path(), nowhere);
    assert_eq!(providers.models().unwrap(), models);
}

#[test]
fn without_an_account_the_agent_says_how_to_add_one() {
    let home = tempfile::tempdir().unwrap();
    let fake = Fake::start(json!([]));
    let error = Session::try_start(home.path(), &fake, 1).err().unwrap();
    assert!(error.to_string().contains("oxd login chatgpt"), "{error}");
}

#[test]
fn only_the_browser_that_signed_in_brings_the_code() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let visit = |path: &str| {
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        write!(browser, "GET {path} HTTP/1.1\r\n\r\n").unwrap();
        crate::chatgpt::callback(&listener.accept().unwrap().0, "mine")
    };
    assert_eq!(visit("/favicon.ico").unwrap(), None);
    assert_eq!(visit("/auth/callback?code=x&state=other").unwrap(), None);
    let code = visit("/auth/callback?code=a%2Fb&state=mine").unwrap();
    assert_eq!(code.as_deref(), Some("a/b"));
    visit("/auth/callback?error=access_denied&state=mine").unwrap_err();
}

#[test]
fn accounts_are_for_the_user_alone() {
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    subscribe(home.path());
    let file = fs::metadata(home.path().join("accounts.json")).unwrap();
    assert_eq!(file.permissions().mode() & 0o777, 0o600);
}
